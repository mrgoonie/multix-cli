/**
 * Sends the queued files, a few at a time. For every request the ledger holds
 * its highest price first, checked against the budget of the month, the limit
 * of the job and the account's own budgets in one step; only then does it
 * leave. The hold is settled when the answer is in, and stays when there is
 * none, because the provider may have charged it.
 *
 * It can stop at any point: a request that was reserved but never sent gives
 * its hold back, and one that was sent without an answer becomes `uncertain`.
 */

import type { FetchLike } from "../../../src/core/fetch-json.js";
import type { ProviderSecretName } from "../provider-secret-names.js";
import { logEvent } from "../redaction.js";
import { R2RequestError } from "../storage/r2-client.js";
import type { AccountUsageStub } from "../usage/account-usage.js";
import type { RunCost, RunPrice } from "../usage/run-cost.js";
import type { SettleInput, SpendLimit } from "../usage/usage-types.js";
import { A_SEARCH } from "./ai-charges.js";
import type { AiParcel, AiPlanner } from "./ai-planner.js";
import { type AiOutcome, askToDescribe, askToEmbed } from "./ai-provider.js";
import { MAX_IMAGE_BYTES, readAnswer } from "./ai-request.js";
import type { AiResults } from "./ai-results.js";
import { type AiStore, type QueuedItem, allows } from "./ai-store.js";
import {
  AI_PROVIDERS,
  type AiJob,
  type AiJobReason,
  type AiSettings,
  LIBRARY_AI_COMMANDS,
  LIBRARY_SEARCH_COMMAND,
} from "./ai-types.js";
import { retryDelay } from "./capture-queue.js";
import type { EmbeddingStore } from "./embedding-store.js";
import { dimensionsOf, identityOf, packVector } from "./embedding.js";
import type { LibraryIndex } from "./library-index.js";
import type { ConnectedStorage } from "./library-reconciler.js";

/** Files sent in one go; the next ones follow right after. */
const FILES_PER_RUN = 8;
const AT_ONCE = 4;
/** Busy answers and unreachable parts in a row before a job waits for its owner. */
const MAX_WAITS = 6;
const HOUR = 60 * 60_000;
const NO_ANSWER = "No answer came, so it may have been charged. Retry sends it again.";
const BAD_ANSWER = "The model did not answer in the expected form. The request was charged.";

export type AiLedger = Pick<AccountUsageStub, "begin" | "release" | "settle" | "committed">;

/** What the queue needs of the account and the server it runs on. */
export interface AiHost {
  /** Undefined on a server without a ledger: then nothing is sent. */
  ledger(): AiLedger | undefined;
  /** The account's saved key; `blocked` when it may not use this server any more. */
  key(name: ProviderSecretName): Promise<{ key: string | null } | "blocked">;
  fetch?: FetchLike;
}

export interface AiRunnerDeps {
  index: LibraryIndex;
  store: AiStore;
  planner: AiPlanner;
  results: AiResults;
  embeddings: EmbeddingStore;
  host: AiHost;
  storage(): Promise<ConnectedStorage | null>;
}

const monthStart = (at: number): number => {
  const day = new Date(at);
  return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1);
};

export const monthlyLimit = (settings: AiSettings, at: number): SpendLimit => ({
  name: "monthly AI budget of the library",
  limitUsd: settings.monthlyBudgetUsd,
  covers: {
    commands: [...Object.values(LIBRARY_AI_COMMANDS), LIBRARY_SEARCH_COMMAND],
    from: monthStart(at),
  },
});

const jobLimit = (job: AiJob): SpendLimit => ({
  name: "limit of this job",
  limitUsd: job.maxUsd,
  covers: { traceId: job.id, from: job.createdAt },
});

/** What the ledger holds for a request; null when it has no known price. */
export function runPrice({ price }: Pick<AiParcel, "price">): RunPrice | null {
  if (!price.ok) return null;
  return {
    free: false,
    expectedUsd: price.expectedUsd,
    holdUsd: price.highestUsd,
    upperBound: "proven",
    rateId: price.rate.id,
    rateSource: price.rate.source,
    rateDate: price.rate.last_checked,
  };
}

/**
 * What the ledger is told about a request that left. An answer without token
 * counts settles at the most it can have cost, so that no limit is passed.
 */
export function settlement<T>(
  run: { runId: string; command: string; provider: string; model: string; startedAt: number },
  outcome: AiOutcome<T> | null,
  finishedAt: number,
  price?: RunPrice | null,
): SettleInput {
  const ok = outcome?.ok === true;
  const uncertain = !outcome || (!outcome.ok && outcome.why === "uncertain");
  const counted = outcome?.ok ? outcome.costUsd : null;
  const usd = counted ?? price?.holdUsd ?? null;
  const cost: RunCost = {
    operation_id: run.runId,
    role: "charge",
    ...(uncertain
      ? { status: "uncertain" }
      : !ok
        ? { status: "settled", actual_usd: 0, actual_source: "refused" }
        : usd === null
          ? { status: "unknown" }
          : {
              status: "computed",
              actual_usd: usd,
              actual_source: counted === null ? "highest_price" : "computed_from_usage",
            }),
    ...(price?.rateId ? { rate_id: price.rateId, rate_source: price.rateSource } : {}),
    ...(price?.rateDate ? { rate_checked: price.rateDate } : {}),
  };
  const usage = outcome?.ok ? outcome.usage : {};
  const errorCode = ok ? undefined : uncertain ? "NO_ANSWER" : "PROVIDER_REFUSED";
  return {
    jobId: run.runId,
    status: ok ? "succeeded" : "failed",
    createdAt: run.startedAt,
    runningAt: run.startedAt,
    finishedAt,
    exitCode: ok ? 0 : 1,
    outputs: [],
    run: {
      command: run.command,
      provider: run.provider,
      model: run.model,
      ok,
      exitCode: ok ? 0 : 1,
      durationMs: outcome?.ms ?? 0,
      ...(errorCode ? { errorCode } : {}),
      usage: { tokens: usage },
      http: { requests: 1, errors: ok ? 0 : 1, ms: outcome?.ms ?? 0 },
      cost,
    },
  };
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export class AiRunner {
  constructor(private readonly deps: AiRunnerDeps) {}

  nextDue(): number | null {
    return this.deps.store.nextDue();
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.sendDue();
    } finally {
      this.running = false;
    }
  }
  private running = false;

  private async sendDue(): Promise<void> {
    const { store } = this.deps;
    await this.closeCharges();
    const items = store.due(FILES_PER_RUN);
    for (let i = 0; i < items.length; i += AT_ONCE) {
      await Promise.all(items.slice(i, i + AT_ONCE).map((item) => this.guarded(item)));
    }
    if (items.length > 0) await this.closeCharges();
    for (const jobId of new Set(items.map((item) => item.jobId))) store.finishJob(jobId);
  }

  /** Tell the ledger how requests went, and close the ones that were cut off. */
  private async closeCharges(): Promise<void> {
    const { store, host } = this.deps;
    for (const charge of store.charges.unsettled()) {
      if (this.deps.store.charges.inFlight.has(charge.runId)) continue;
      const { runId } = charge;
      const ledger = host.ledger();
      try {
        if (!ledger) throw new Error("no ledger");
        if (charge.state === "reserving") {
          await ledger.release(runId, "NOT_SENT", "The request was not sent.");
          store.charges.drop(runId);
          continue;
        }
        // A search wrote down beforehand how it ends when nobody hears of it.
        if (charge.state === "sent" && !charge.settle) {
          const job = store.job(charge.jobId);
          if (!job) continue;
          const run = {
            runId,
            command: LIBRARY_AI_COMMANDS[job.work],
            provider: job.provider,
            model: job.model,
            startedAt: charge.createdAt,
          };
          const settle = settlement(run, null, this.deps.index.now());
          store.sql.transaction(() => {
            store.charges.set(runId, "settling", settle);
            if (store.itemState(job.id, charge.assetId) === "sending") {
              store.setItem(charge, "uncertain", { error: NO_ANSWER });
            }
            store.finishJob(job.id);
          });
          charge.settle = settle;
        }
        if (charge.settle) await ledger.settle(charge.settle);
        // A search has no file whose cost it is part of.
        if (charge.jobId === A_SEARCH.jobId) store.charges.drop(runId);
        else store.charges.set(runId, "settled", charge.settle);
      } catch {
        store.charges.delay(runId);
      }
    }
  }

  private pause(item: QueuedItem, reason: AiJobReason, detail: string | null = null): void {
    const { store } = this.deps;
    if (store.job(item.jobId)?.state === "running") {
      store.setJob(item.jobId, "paused", reason, detail);
    }
  }

  /** A problem that may pass: later again, and after some time the owner decides. */
  private later(item: QueuedItem, reason: AiJobReason, wait?: number): void {
    const { store, index } = this.deps;
    store.putBack(item, {
      dueAt: index.now() + (wait ?? retryDelay(item.attempts)),
      tried: true,
    });
    if (item.attempts + 1 >= MAX_WAITS) this.pause(item, reason);
  }

  private async guarded(item: QueuedItem): Promise<void> {
    try {
      await this.send(item);
    } catch (error) {
      logEvent("warn", "library_ai_failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      if (this.deps.store.itemState(item.jobId, item.assetId) === "queued") {
        this.later(item, "unreachable");
      }
    }
  }

  private async send(item: QueuedItem): Promise<void> {
    const { store, index, planner, host } = this.deps;
    const job = store.job(item.jobId);
    if (job?.state !== "running") return;
    const settings = store.settings();
    if (!allows(settings, job)) return store.end(job.id, "canceled", "settings_changed");
    const asset = index.getVersion(item.assetId, item.version);
    if (!asset) return store.setItem(item, "skipped", { error: "not_found" });
    if (index.get(item.assetId)?.version !== item.version) {
      return store.setItem(item, "skipped", { error: "changed" });
    }
    const allowed = { ...job, excludedProjects: settings.excludedProjects };
    const parcel = planner.parcel(job.work, asset, allowed, new Date(index.now()));
    if (typeof parcel === "string") return store.setItem(item, "skipped", { error: parcel });
    const price = runPrice(parcel);
    if (!price) {
      return this.pause(item, "unknown_price", parcel.price.ok ? null : parcel.price.detail);
    }
    const ledger = host.ledger();
    if (!ledger) return this.pause(item, "no_ledger");
    const access = await host.key(AI_PROVIDERS[job.provider].key);
    if (access === "blocked") return this.pause(item, "account_blocked");
    if (!access.key) return this.pause(item, "no_key");
    const image = parcel.image ? await this.picture(parcel) : null;
    if (parcel.image && !image) return store.setItem(item, "skipped", { error: "not_readable" });

    const runId = `ai-${crypto.randomUUID()}`;
    this.deps.store.charges.inFlight.add(runId);
    try {
      const run = {
        runId,
        command: LIBRARY_AI_COMMANDS[job.work],
        provider: job.provider,
        model: job.model,
        startedAt: index.now(),
      };
      store.charges.open(runId, item, job.work);
      const held = await ledger.begin({
        jobId: runId,
        source: job.source,
        ...(asset.projectName ? { project: asset.projectName } : {}),
        command: run.command,
        provider: job.provider,
        modelRequested: job.model,
        traceId: job.id,
        price,
        startedAt: run.startedAt,
        limits: [monthlyLimit(settings, run.startedAt), jobLimit(job)],
      });
      if (!held.ok) {
        store.charges.drop(runId);
        const reason = held.reason === "unknown_price" ? "unknown_price" : "budget";
        return this.pause(item, reason, held.message);
      }
      // Waiting for the ledger took time: the owner may have stopped the job or turned this off.
      const leaves = store.sql.transaction(() => {
        const current = store.job(job.id);
        const still = current?.state === "running" && allows(store.settings(), current);
        if (!still || store.itemState(job.id, item.assetId) !== "queued") return false;
        store.setItem(item, "sending", { runId });
        store.charges.set(runId, "sent");
        return true;
      });
      if (!leaves) return;
      const { provider, model } = job;
      const call = { provider, model, text: parcel.text, apiKey: access.key, fetch: host.fetch };
      const done = (outcome: AiOutcome<unknown>, keep: () => boolean) => {
        const settle = settlement(run, outcome, index.now(), price);
        store.sql.transaction(() => {
          store.charges.set(runId, "settling", settle);
          if (!outcome.ok) this.noteProblem(item, outcome);
          else if (keep()) store.setItem(item, "done");
          else store.setItem(item, "failed", { error: BAD_ANSWER });
        });
      };
      if (job.work === "embed") {
        const dimensions = dimensionsOf(provider, model) as number;
        const outcome = await askToEmbed({ ...call, dimensions });
        done(
          outcome,
          () => outcome.ok && this.keepVector(item, job, runId, parcel.text, outcome.value),
        );
      } else {
        const outcome = await askToDescribe({ ...call, image });
        done(outcome, () => outcome.ok && this.keepAnswer(item, job, runId, outcome.value));
      }
    } finally {
      this.deps.store.charges.inFlight.delete(runId);
    }
  }

  /** False when the model did not answer in the expected form. */
  private keepAnswer(item: QueuedItem, job: AiJob, runId: string, text: string): boolean {
    const answer = readAnswer(text);
    if (!answer) return false;
    const { provider, model } = job;
    const by = { provider, model, version: item.version, runId };
    this.deps.results.save(item.assetId, answer, by);
    return true;
  }

  private keepVector(
    item: QueuedItem,
    job: AiJob,
    runId: string,
    text: string,
    values: number[],
  ): boolean {
    if (!values.some(Boolean)) return false;
    const { store, embeddings } = this.deps;
    // The owner may have turned it off or changed the model while the answer was on its way.
    if (allows(store.settings(), job)) {
      const identity = identityOf(job.provider, job.model);
      embeddings.save(item, { identity, text, vector: packVector(values), runId });
    }
    return true;
  }

  /** What becomes of a file whose request was not carried out. */
  private noteProblem(item: QueuedItem, outcome: Extract<AiOutcome<unknown>, { ok: false }>): void {
    const { store } = this.deps;
    const { why, status } = outcome;
    if (why === "rate_limited") {
      const wait = outcome.retryAfterMs && Math.min(outcome.retryAfterMs, HOUR);
      this.later(item, "rate_limited", wait);
    } else if (why === "key_refused") {
      store.putBack(item, { dueAt: this.deps.index.now() });
      this.pause(item, "key_refused", `The provider answered ${status}.`);
    } else if (why === "refused") {
      const error = `The provider refused the request (${status || "not sent"}).`;
      store.setItem(item, "failed", { error });
    } else {
      store.setItem(item, "uncertain", { error: NO_ANSWER });
    }
  }

  /** The picture of a file; null when the bucket does not have it as it is known here. */
  private async picture({ asset }: AiParcel): Promise<{ mime: string; base64: string } | null> {
    const storage = await this.deps.storage();
    if (!storage || storage.binding.id !== asset.bindingId || asset.missingAt !== null) return null;
    let response: Response;
    try {
      response = await storage.client.getObject(storage.binding.bucket, asset.key);
    } catch (error) {
      if (error instanceof R2RequestError && error.status === 404) return null;
      throw error;
    }
    const size = Number(response.headers.get("content-length") ?? asset.bytes);
    if (size > MAX_IMAGE_BYTES || size !== asset.bytes) {
      await response.body?.cancel();
      return null;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== asset.bytes) return null;
    return { mime: asset.mime as string, base64: base64(bytes) };
  }
}
