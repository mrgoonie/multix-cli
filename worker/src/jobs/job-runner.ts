/**
 * `multix_run` / `multix_job_status` / `multix_job_cancel` behind the MCP
 * tools: record ownership, hand the job to its Durable Object, wait up to
 * `wait_seconds` for it, and shape the result for the caller with every
 * credential value scrubbed from the CLI's output.
 */

import type { DiscoveryDeps } from "../../../src/catalog/discovery/discovery-service.js";
import { ValidationError } from "../../../src/core/errors.js";
import { DEFAULT_R2_PREFIX, type R2Settings, r2Prefix } from "../accounts/r2-settings.js";
import type { AccountLibraryStub } from "../library/account-library.js";
import { LibraryError, lineageError } from "../library/library-errors.js";
import type { ReuseMiss, RunRegistration } from "../library/lineage-types.js";
import type { MediaResolver } from "../library/media-resolver.js";
import { storageBindingOf } from "../library/storage-binding.js";
import type { ProviderKeys } from "../provider-secret-names.js";
import { NON_SECRET_NAMES } from "../provider-secret-names.js";
import { logEvent } from "../redaction.js";
import type { AccountUsageStub } from "../usage/account-usage.js";
import type { BeginInput, UsageSource } from "../usage/usage-types.js";
import {
  type AcquireResult,
  type JobCaps,
  type JobQuota,
  quotaError,
} from "./account-job-quota.js";
import { GROUP_KEYS } from "./cli-command-policy.js";
import {
  JOB_TIMEOUT_MS,
  type JobSpec,
  type JobView,
  SERVER_AT_CAPACITY_ERROR,
  isTerminal,
} from "./job-protocol.js";
import type { JobBackend, JobStore } from "./job-store.js";
import type { PreparedRun } from "./run-argv-builder.js";
import { lineageInputs, recordedRequest, runFingerprint } from "./run-lineage.js";
import { mediaView, withSignedMedia } from "./run-media.js";

/**
 * `wait_seconds` bounds the whole multix_run call, container start included,
 * so a call returns within about MAX_WAIT_SECONDS + one status read (under
 * the ~60 s many MCP clients allow).
 */
export const MAX_WAIT_SECONDS = 40;
export const DEFAULT_WAIT_SECONDS = 25;
const POLL_INTERVAL_MS = 2_000;
/** A slow library delays the start of a job by at most this long. */
const LIBRARY_REGISTER_TIMEOUT_MS = 2_000;

export const NO_STORAGE_NOTE =
  "Output storage is not configured: configure an R2 or S3-compatible bucket in /dashboard to receive output files. Provider URLs printed by the CLI are returned unchanged.";

export interface JobToolsContext {
  mayWriteQa?: boolean;
  userId: string;
  /** The caller's decrypted provider keys. */
  keys: ProviderKeys;
  store: JobStore;
  backend: JobBackend;
  /** Per-account and server-wide active job slots. */
  quota: JobQuota;
  /** The caps `quota` enforces, for messages and tool descriptions. */
  caps: JobCaps;
  r2Settings(): Promise<R2Settings | null>;
  /**
   * The account's usage ledger; when set, every job is recorded and checked
   * against blocking budgets before it starts.
   */
  usage?: AccountUsageStub;
  /** The account's media library; when set, it is told where each job will store its outputs. */
  library?: AccountLibraryStub;
  /** Turns references to library files in media inputs into files the job can read. */
  media?: MediaResolver;
  /** What providers list now, to tell whether the model of an earlier run is still served. */
  discovery?: DiscoveryDeps;
  /** Where jobs come from (`mcp`, `rest`) and which client sent them, for the ledger. */
  source?: UsageSource;
  clientId?: string;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Thrown when the account or the server already runs as many jobs as allowed. */
export class JobCapacityError extends ValidationError {
  constructor(
    message: string,
    /** The job id stands for a job that was refused, so another try needs another id. */
    readonly idUsed = false,
  ) {
    super(message);
  }
}

/** Thrown when a blocking budget refuses the job; nothing was started. */
export class BudgetBlockedError extends ValidationError {}

/** Thrown when the ledger cannot check budgets right now; nothing was started, retry later. */
export class LedgerUnavailableError extends ValidationError {}

export const PROJECT_RE = /^[A-Za-z0-9._-]{1,64}$/;

export interface RunMeta {
  /** Free label grouping runs in the ledger and in budgets (`project` scope). */
  project?: string;
  /** Groups the jobs of one workflow run into one trace; the job id by default. */
  traceId?: string;
  /** Name of the step in that workflow. */
  step?: string;
  /** The run is a repetition: it starts only once the library has recorded what it repeats. */
  rerun?: RunRegistration["rerun"];
  /** Why a run that could have used an earlier result does not. */
  reuse?: ReuseMiss;
  /**
   * The price of the job was held before (`plan`). When it finds no free slot,
   * the hold waits for its next try, under this id if the server used up the first.
   */
  planned?: { retryId: string };
  /** Outputs of other runs the job reads where the library cannot see them, such as in a JSON body. */
  madeFrom?: { input: string; runId: string; name: string }[];
}

/** A job a workflow run will start later, as budgets need it. */
export interface PlannedJob {
  jobId: string;
  prepared: PreparedRun;
}

/** What the budgets of the account say about a list of planned jobs. */
export type PlanAnswer =
  | { state: "held"; reservedUsd: number | null }
  | { state: "refused"; message: string }
  /** No ledger, or it did not answer and no budget of the account can block. */
  | { state: "unchecked" };

/** The `--model` value of a prepared argv, if any. */
export function requestedModel(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--model") return argv[i + 1];
    if (arg.startsWith("--model=")) return arg.slice("--model=".length);
  }
  return undefined;
}

/** Thrown for a job that does not exist or belongs to another account. */
export class JobNotFoundError extends ValidationError {
  constructor() {
    super("Job not found");
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** R2 key prefix for a job's outputs: `<directory>/<sha256(userId)[0:16]>/<jobId>`, directory `multix` by default. */
export async function outputKeyPrefix(
  userId: string,
  jobId: string,
  directory: string = DEFAULT_R2_PREFIX,
): Promise<string> {
  return `${directory}/${(await sha256Hex(userId)).slice(0, 16)}/${jobId}`;
}

/** Only the keys the command's providers read. */
export function jobEnv(groups: readonly string[], keys: ProviderKeys): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of groups.flatMap((group) => GROUP_KEYS[group] ?? [])) {
    const value = keys[name]?.trim();
    if (value) env[name] = value;
  }
  return env;
}

/** Values to scrub from anything returned: provider keys and R2 credentials. */
export function scrubList(keys: ProviderKeys, r2: R2Settings | null): string[] {
  const values = Object.entries(keys)
    .filter(([name]) => !NON_SECRET_NAMES.has(name as keyof ProviderKeys))
    .map(([, value]) => value?.trim() ?? "");
  if (r2) values.push(r2.secretAccessKey, r2.accessKeyId);
  return values.filter((v) => v.length >= 8).sort((a, b) => b.length - a.length);
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) out = out.split(secret).join("[redacted]");
  return out;
}

export function jobPayload(
  jobId: string,
  view: JobView,
  secrets: readonly string[],
): Record<string, unknown> {
  const result = view.result;
  const payload: Record<string, unknown> = {
    job_id: jobId,
    status: view.status,
    outputs: result?.outputs ?? [],
    stdout: redactSecrets(result?.stdout ?? "", secrets),
    stderr_tail: redactSecrets(result?.stderrTail ?? "", secrets),
    exit_code: result?.exitCode ?? null,
  };
  const error = view.error ?? result?.error;
  if (error) payload.error = redactSecrets(error, secrets);
  const run = result?.run;
  if (run) {
    // What the provider reported; the ledger adds estimates and adjustments later.
    payload.usage = {
      provider: run.provider,
      model: run.model ?? null,
      cost_usd: run.usage?.cost_usd ?? null,
      credits: run.usage?.credits ?? null,
      tokens: run.usage?.tokens ?? null,
    };
  }
  if (result?.note) payload.note = result.note;
  if (!isTerminal(view.status)) {
    payload.next = { tool: "multix_job_status", arguments: { job_id: jobId } };
  }
  return payload;
}

export class JobRunner {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly ctx: JobToolsContext) {
    this.sleep = ctx.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = ctx.now ?? Date.now;
  }

  /**
   * `jobId` lets a caller record the id before the job starts (workflow
   * steps); `meta.project` labels the run in the usage ledger.
   */
  async run(
    prepared: PreparedRun,
    waitSeconds: number,
    jobId: string = crypto.randomUUID(),
    meta: RunMeta = {},
  ): Promise<Record<string, unknown>> {
    if (prepared.command === "video judge" || prepared.command === "video defects") {
      if (this.ctx.mayWriteQa === false)
        throw new LibraryError("insufficient_scope", "Film QA requires library:write");
      if (!prepared.media?.some((m) => m.input === "video"))
        throw new ValidationError("Film QA requires a library video in inputs.video");
    }
    const r2 = await this.ctx.r2Settings();
    // Files may have been deleted since they were pinned, so nothing is recorded or started yet.
    const { argv, inputs } = await withSignedMedia(prepared, this.ctx.media);
    const spec: JobSpec = {
      jobId,
      argv,
      env: jobEnv(prepared.keyGroups, this.ctx.keys),
      inputs,
      timeoutMs: JOB_TIMEOUT_MS,
    };
    if (r2)
      spec.upload = { r2, keyPrefix: await outputKeyPrefix(this.ctx.userId, jobId, r2Prefix(r2)) };
    const { userId } = this.ctx;
    const deadline = this.now() + waitSeconds * 1000;
    await this.beginUsage(jobId, prepared, meta);
    let acquired: AcquireResult;
    try {
      acquired = await this.ctx.quota.acquire(userId, jobId);
    } catch (error) {
      await this.releaseUsage(jobId, "NOT_STARTED", "No job slot could be taken");
      throw error;
    }
    if (acquired !== "ok") {
      const message = quotaError(acquired, this.ctx.caps);
      if (meta.planned) await this.postponeUsage(jobId, jobId, "NO_CAPACITY", message);
      else await this.releaseUsage(jobId, "NO_CAPACITY", message);
      throw new JobCapacityError(message);
    }
    try {
      await this.registerOutputs(spec, prepared, meta);
    } catch (error) {
      await this.ctx.quota.release(userId, jobId).catch(() => undefined);
      await this.releaseUsage(jobId, "NOT_STARTED", "The run could not be recorded");
      throw error;
    }
    let view: JobView;
    let handedOver = false;
    try {
      await this.ctx.store.create(jobId, {
        userId,
        command: prepared.command,
        createdAt: this.now(),
        ...(prepared.target ?? {}),
      });
      handedOver = true;
      view = await this.ctx.backend.start(jobId, spec, userId, prepared.command);
    } catch (error) {
      // The job Durable Object normally gives the slot back; here it may never have run.
      await this.ctx.quota.release(userId, jobId).catch(() => undefined);
      if (handedOver) {
        // The hand-over may have succeeded without an answer, so the budget hold stays.
        await this.ctx.usage
          ?.hold(jobId, "START_UNCERTAIN", "The job start had no clear answer")
          .catch(() => undefined);
      } else {
        await this.releaseUsage(jobId, "NOT_STARTED", "The job could not be recorded");
      }
      throw error;
    }
    if (view.status === "failed" && view.error === SERVER_AT_CAPACITY_ERROR) {
      const { planned } = meta;
      if (planned) {
        await this.postponeUsage(jobId, planned.retryId, "SERVER_BUSY", SERVER_AT_CAPACITY_ERROR);
      } else await this.releaseUsage(jobId, "SERVER_BUSY", SERVER_AT_CAPACITY_ERROR);
      throw new JobCapacityError(SERVER_AT_CAPACITY_ERROR, true);
    }
    while (!isTerminal(view.status) && this.now() < deadline) {
      await this.sleep(Math.min(POLL_INTERVAL_MS, deadline - this.now()));
      view = (await this.ctx.backend.status(jobId)) ?? view;
    }
    const payload = jobPayload(jobId, view, scrubList(this.ctx.keys, r2));
    if (!r2 && payload.note === undefined) payload.note = NO_STORAGE_NOTE;
    if (prepared.media) payload.media_inputs = mediaView(prepared.media);
    return payload;
  }

  async status(jobId: string): Promise<Record<string, unknown>> {
    return (await this.inspect(jobId)).payload;
  }

  /** The state of a job, as callers see it and as the job reported it. */
  async inspect(jobId: string): Promise<{ payload: Record<string, unknown>; view: JobView }> {
    await this.assertOwned(jobId);
    const view = await this.ctx.backend.status(jobId);
    if (!view) throw new JobNotFoundError();
    const secrets = scrubList(this.ctx.keys, await this.ctx.r2Settings());
    return { payload: jobPayload(jobId, view, secrets), view };
  }

  /**
   * Hold the price of every job of a workflow run, or of none of them, before
   * the first one starts; `preview` only asks. When the ledger cannot answer
   * and a budget of the account blocks, nothing may start.
   */
  async plan(traceId: string, jobs: readonly PlannedJob[], preview = false): Promise<PlanAnswer> {
    const { usage } = this.ctx;
    if (!usage) return { state: "unchecked" };
    try {
      const result = await usage.holdPlan(
        jobs.map(({ jobId, prepared }) => this.beginInput(jobId, prepared, { traceId })),
        preview,
      );
      return result.ok
        ? { state: "held", reservedUsd: result.reservedUsd }
        : { state: "refused", message: result.message };
    } catch (error) {
      await this.assertUnblocked(traceId, error);
      return { state: "unchecked" };
    }
  }

  /** Give back what is still held for jobs of a workflow run; all of them by default. */
  async unplan(traceId: string, jobIds?: string[]): Promise<void> {
    await this.ctx.usage?.dropPlan(traceId, jobIds);
  }

  /**
   * The job a client named earlier with the same idempotency key. Undefined when nothing was
   * started under this id, `refused` when the server had no room for it: then it never ran.
   */
  async resume(jobId: string): Promise<Record<string, unknown> | "refused" | undefined> {
    const view = await this.ctx.backend.status(jobId);
    if (!view) return undefined;
    if (view.status === "failed" && view.error === SERVER_AT_CAPACITY_ERROR) return "refused";
    return jobPayload(jobId, view, scrubList(this.ctx.keys, await this.ctx.r2Settings()));
  }

  async cancel(jobId: string): Promise<Record<string, unknown>> {
    await this.assertOwned(jobId);
    const view = await this.ctx.backend.cancel(jobId);
    if (!view) throw new JobNotFoundError();
    return jobPayload(jobId, view, scrubList(this.ctx.keys, await this.ctx.r2Settings()));
  }

  /**
   * Record the job and apply blocking budgets before anything starts. When
   * the ledger cannot answer, a job of an account with a blocking budget does
   * not run; any other job runs, and the ledger records it when it ends.
   */
  private async beginUsage(jobId: string, prepared: PreparedRun, meta: RunMeta): Promise<void> {
    if (meta.project !== undefined && !PROJECT_RE.test(meta.project)) {
      throw new ValidationError("project must be 1 to 64 letters, digits, '.', '_' or '-'");
    }
    const usage = this.ctx.usage;
    if (!usage) return;
    let result: Awaited<ReturnType<AccountUsageStub["begin"]>>;
    try {
      result = await usage.begin(this.beginInput(jobId, prepared, meta));
    } catch (error) {
      try {
        await this.assertUnblocked(jobId, error);
      } catch (unavailable) {
        // The ledger may have recorded the job before its answer was lost.
        const reason = "Budgets could not be checked";
        if (meta.planned) await this.postponeUsage(jobId, jobId, "NOT_STARTED", reason);
        else await this.releaseUsage(jobId, "NOT_STARTED", reason);
        throw unavailable;
      }
      return;
    }
    if (!result.ok) throw new BudgetBlockedError(result.message);
  }

  private beginInput(jobId: string, prepared: PreparedRun, meta: RunMeta): BeginInput {
    return {
      jobId,
      source: this.ctx.source ?? "unknown",
      clientId: this.ctx.clientId,
      project: meta.project,
      command: prepared.command,
      provider: prepared.target?.provider ?? prepared.group,
      modelRequested: prepared.target?.model ?? requestedModel(prepared.argv),
      traceId: meta.traceId,
      price: prepared.price,
      startedAt: this.now(),
    };
  }

  /** The ledger did not answer: go on only when no budget of the account can block a run. */
  private async assertUnblocked(jobId: string, error: unknown): Promise<void> {
    logEvent("warn", "usage_begin_failed", {
      job: jobId,
      error: error instanceof Error ? error.name : "unknown",
    });
    if (!(await this.ctx.quota.blockingBudget(this.ctx.userId).catch(() => true))) return;
    throw new LedgerUnavailableError(
      "The usage ledger is unavailable, so budgets cannot be checked; retry shortly",
    );
  }

  /**
   * Tell the library where the outputs will be, so it looks for them even if
   * the job crashes, and what the job reads and was asked for. The library never
   * holds up or fails a job: without this record it still finds the files from the
   * job's final report. Only a rerun waits for it, because its output has to become
   * a new version of the file it repeats.
   */
  private async registerOutputs(
    { jobId, upload }: JobSpec,
    prepared: PreparedRun,
    meta: RunMeta,
  ): Promise<void> {
    const library = this.ctx.library;
    const filmQa = prepared.command === "video judge" || prepared.command === "video defects";
    if (!library || !upload) {
      if (meta.rerun || filmQa) throw new LibraryError("storage_not_configured", NO_STORAGE_NOTE);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const { userId, keys } = this.ctx;
      const [{ inputs, redacted }, found] = await Promise.all([
        lineageInputs(prepared.request, upload.r2, userId),
        runFingerprint(userId, prepared),
      ]);
      for (const { input, runId, name } of meta.madeFrom ?? []) {
        const known = inputs.some(
          (i) =>
            (i.input === input && i.file) || (i.output?.runId === runId && i.output.name === name),
        );
        if (!known) inputs.push({ input, output: { runId, name } });
      }
      const registered = library.registerJob({
        jobId,
        binding: await storageBindingOf(upload.r2),
        keyPrefix: upload.keyPrefix,
        command: prepared.command,
        provider: prepared.target?.provider ?? prepared.group,
        model: prepared.target?.model ?? requestedModel(prepared.argv) ?? null,
        project: meta.project ?? null,
        traceId: meta.traceId ?? null,
        run: {
          step: meta.step ?? null,
          request: recordedRequest(prepared, scrubList(keys, upload.r2), redacted),
          fingerprint: "fingerprint" in found ? found.fingerprint : null,
          inputs,
          rerun: meta.rerun,
          reuse: meta.reuse,
        },
      });
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), LIBRARY_REGISTER_TIMEOUT_MS);
      });
      const problem = await Promise.race([registered, late]);
      if (problem) throw lineageError(problem);
    } catch (error) {
      if (meta.rerun || filmQa) {
        if (error instanceof LibraryError) throw error;
        throw new LibraryError("unavailable", "The library did not answer, so nothing was started");
      }
      logEvent("warn", "library_register_failed", {
        job: jobId,
        error:
          error instanceof LibraryError
            ? error.code
            : error instanceof Error
              ? error.name
              : "unknown",
      });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async releaseUsage(jobId: string, code: string, reason: string): Promise<void> {
    await this.ctx.usage?.release(jobId, code, reason).catch(() => undefined);
  }

  private async postponeUsage(jobId: string, next: string, code: string, reason: string) {
    await this.ctx.usage?.postpone(jobId, next, code, reason).catch(() => undefined);
  }

  private async assertOwned(jobId: string): Promise<void> {
    if (!(await this.ctx.store.ownedBy(jobId, this.ctx.userId))) throw new JobNotFoundError();
  }
}
