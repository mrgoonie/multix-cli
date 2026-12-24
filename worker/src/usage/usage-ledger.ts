/**
 * One account's usage ledger: the write side. Every method runs its writes
 * in one synchronous transaction, so a Durable Object request cannot
 * interleave with another halfway through.
 *
 * - Remote jobs: `begin` records the run and checks budgets before the job
 *   starts; `release` marks a job that never started; `hold` one whose start
 *   had no clear answer; `settle` records its final facts once. Replays are
 *   no-ops (the job id is the key), and a settle always wins over a release
 *   or hold: only the job itself knows how it ended.
 * - CLI history imports: usage-import.ts. Corrections: usage-adjustments.ts.
 *
 * The ledger never stores prompts, argv, stdout, keys or URLs: callers pass
 * counts, ids, fixed wording and redacted text only.
 */

import { sanitizeText } from "../redaction.js";
import { ActivityLog } from "./activity-log.js";
import { BudgetEngine } from "./budget-engine.js";
import { LedgerStore } from "./ledger-store.js";
import { type RunPrice, costOutcome, parseRunCost } from "./run-cost.js";
import type { SqlPort } from "./sql-port.js";
import { Adjustments } from "./usage-adjustments.js";
import { importCliEntries } from "./usage-import.js";
import { UsagePlans } from "./usage-plans.js";
import { type EventRow, toEvent } from "./usage-rows.js";
import { settledRun } from "./usage-runs.js";
import { migrate } from "./usage-schema.js";
import type {
  BeginInput,
  BeginResult,
  ImportResult,
  SettleInput,
  UsageEvent,
  UsageOutput,
  UsageStatus,
} from "./usage-types.js";
import {
  ERROR_CODE_RE,
  clip,
  costValues,
  debugText,
  nonNegative,
  outputsValues,
  providerIds,
  safeName,
  spans,
  taskOf,
  usageValues,
} from "./usage-values.js";

const DAY = 86_400_000;
/** How long usage events, activities and alerts are kept. */
export const RETENTION_DAYS = 400;
/** A job that never settled (its Durable Object was lost) is marked uncertain after this. */
const STALE_HOLD_MS = 8 * DAY;
export const DEBUG_CAPTURE_MS = 7 * DAY;
const NOT_STARTED_RE = /could not be started|refused|invalid job/i;

/** Whether a finished job can have sent a provider request; undefined when nobody can tell. */
export function reachedProvider(
  input: Pick<SettleInput, "run" | "timings" | "exitCode" | "error">,
): boolean | undefined {
  if (input.run?.http) return input.run.http.requests > 0;
  if (input.run) return undefined;
  if (input.timings) return input.timings.cliMs > 0;
  // A container without timings: only its start failures are known not to reach the CLI.
  return input.exitCode === null && NOT_STARTED_RE.test(input.error ?? "") ? false : undefined;
}

function errorCode(input: SettleInput): string | null {
  if (input.status === "succeeded") return null;
  const code = input.run?.errorCode;
  if (code && ERROR_CODE_RE.test(code)) return code;
  if (input.status === "timed_out") return "TIMEOUT";
  return input.status === "canceled" ? "CANCELED" : "JOB_FAILED";
}

function settledOutputs(input: SettleInput): UsageOutput[] {
  const stored = new Map(input.outputs.map((o) => [o.name, o.stored]));
  if (!input.run?.outputs?.length) {
    return input.outputs.map((o) => ({
      name: clip(o.name, 200),
      bytes: o.bytes,
      stored: o.stored,
    }));
  }
  return input.run.outputs.map((o) => ({
    name: clip(o.name, 200),
    bytes: nonNegative(o.bytes) ?? 0,
    mime: o.mime,
    sha256: o.sha256,
    durationS: nonNegative(o.durationS) ?? undefined,
    stored: stored.get(o.name) ?? false,
  }));
}

function parsePrice(json: string | null): RunPrice | undefined {
  return json ? (JSON.parse(json) as RunPrice) : undefined;
}

export class UsageLedger {
  readonly store: LedgerStore;
  readonly activities: ActivityLog;
  readonly budgets: BudgetEngine;
  readonly adjustments: Adjustments;
  readonly plans: UsagePlans;

  constructor(
    readonly sql: SqlPort,
    readonly now: () => number = Date.now,
  ) {
    migrate(sql);
    this.store = new LedgerStore(sql, now);
    this.activities = new ActivityLog(sql, now);
    this.budgets = new BudgetEngine(sql, now, this.activities);
    this.adjustments = new Adjustments(this.store, this.activities, this.budgets);
    this.plans = new UsagePlans(sql, now, this.budgets, this.activities);
  }

  /** Record a remote job about to start and apply blocking budgets to it. */
  begin(input: BeginInput): BeginResult {
    return this.sql.transaction(() => {
      this.plans.take(input.jobId);
      const existing = this.store.row(input.jobId);
      const refused = existing?.status === "rejected";
      if (existing && !refused) return this.replayBegin(existing);
      const { store } = this;
      const model = safeName(input.modelRequested);
      const project = input.project ?? null;
      const clientId = input.clientId ?? null;
      const task = taskOf(input.command);
      // A job that never started is tried again under its id: it is checked and held like a new one.
      if (refused) {
        store.update(input.jobId, {
          status: "submitted",
          started_at: input.startedAt,
          price_json: JSON.stringify(input.price),
          error_code: null,
          error_reason: null,
          finished_at: null,
          duration_ms: null,
          op_role: "charge",
          charge_state: "pending",
          settled: 0,
        });
      } else
        store.insert({
          id: input.jobId,
          source: input.source,
          client_id: clientId,
          project,
          trace_id: input.traceId ?? input.jobId,
          job_id: input.jobId,
          command: input.command,
          task,
          provider: input.provider,
          model_requested: model,
          status: "submitted",
          started_at: input.startedAt,
          price_json: JSON.stringify(input.price),
          provenance: "unknown",
          charge_state: "pending",
        });
      // A run that cannot bill (a status read, a local media command) needs no budget.
      const result: BeginResult = input.price.free
        ? { ok: true, reservedUsd: null }
        : this.budgets.preflight(
            input.jobId,
            { provider: input.provider, model, project, clientId, command: input.command, task },
            input.price.holdUsd,
            input.startedAt,
            input.limits,
          );
      if (result.ok) {
        this.activities.record({
          actor: input.clientId ?? input.source,
          kind: "job.submitted",
          target: input.jobId,
          meta: { command: input.command, provider: input.provider, project },
        });
      } else {
        store.update(input.jobId, {
          status: "rejected",
          error_code:
            result.reason === "unknown_price" ? "BUDGET_UNKNOWN_PRICE" : "BUDGET_EXCEEDED",
          error_reason: clip(result.message, 200),
          finished_at: input.startedAt,
          duration_ms: 0,
          op_role: "none",
          charge_state: "no_charge",
          settled: 1,
        });
        this.activities.record({
          actor: input.clientId ?? input.source,
          kind: "budget.blocked",
          target: result.budgetId,
          meta: { jobId: input.jobId, command: input.command, reason: result.reason },
        });
      }
      return result;
    });
  }

  /** The answer the first `begin` of this job gave. */
  private replayBegin(row: EventRow): BeginResult {
    const held = this.sql.exec<{ amount_usd: number }>(
      "SELECT amount_usd FROM reservations WHERE job_id = ?",
      row.id,
    )[0];
    return { ok: true, reservedUsd: held?.amount_usd ?? null };
  }

  /**
   * A planned job that found no free slot: it is released, and what it held
   * waits under `nextId` for its next try, with no moment in between.
   */
  postpone(jobId: string, nextId: string, code: string, reason: string): void {
    this.sql.transaction(() => {
      this.plans.again(jobId, nextId);
      this.release(jobId, code, reason);
    });
  }

  /** A job that definitely never ran: no free slot, or the server refused it. Its hold is given back. */
  release(jobId: string, code: string, reason: string): void {
    this.sql.transaction(() => {
      const row = this.store.row(jobId);
      if (!row || row.settled) return;
      const at = this.now();
      this.store.update(jobId, {
        status: "rejected",
        error_code: ERROR_CODE_RE.test(code) ? code : "NOT_STARTED",
        error_reason: clip(reason, 200),
        finished_at: at,
        duration_ms: Math.max(0, at - row.started_at),
        op_role: "none",
        charge_state: "no_charge",
      });
      this.store.setReservation(jobId, "released");
      this.recordFinish(row, "rejected", ERROR_CODE_RE.test(code) ? code : "NOT_STARTED", []);
    });
  }

  /** The end of a job, and the files it stored, in the activity log: names and counts only. */
  private recordFinish(
    row: EventRow,
    status: UsageStatus,
    code: string | null,
    outputs: UsageOutput[],
  ): void {
    const actor = "system";
    this.activities.record({
      actor,
      kind: "job.finished",
      target: row.id,
      meta: { command: row.command, status, ...(code ? { errorCode: code } : {}) },
    });
    const stored = outputs.filter((o) => o.stored);
    if (stored.length === 0) return;
    this.activities.record({
      actor,
      kind: "upload.stored",
      target: row.id,
      meta: { files: stored.length, bytes: stored.reduce((sum, o) => sum + o.bytes, 0) },
    });
  }

  /**
   * The start of the job had no clear answer, so it may be running: keep its
   * hold until the job reports or someone records the billed amount.
   */
  hold(jobId: string, code: string, reason: string): void {
    this.sql.transaction(() => {
      const row = this.store.row(jobId);
      if (!row || row.settled || row.status !== "submitted") return;
      this.store.update(jobId, {
        error_code: ERROR_CODE_RE.test(code) ? code : "START_UNCERTAIN",
        error_reason: clip(reason, 200),
        charge_state: "uncertain",
      });
      this.store.setReservation(jobId, "uncertain");
    });
  }

  /** Record a remote job's final facts once; later calls return the stored event. */
  settle(input: SettleInput): UsageEvent | null {
    return this.sql.transaction(() => {
      const { store } = this;
      let row = store.row(input.jobId);
      if (row?.settled) return toEvent(row, store.adjustmentSum(row.id));
      const run = input.run;
      if (!row) {
        // The begin record is missing (it ran before the ledger existed); keep what the job says.
        const command = safeName(run?.command) ?? "unknown";
        store.insert({
          id: input.jobId,
          source: "unknown",
          trace_id: input.jobId,
          job_id: input.jobId,
          command,
          task: taskOf(command),
          provider: safeName(run?.provider) ?? "unknown",
          status: "submitted",
          started_at: input.createdAt,
          provenance: "unknown",
          charge_state: "pending",
        });
        row = store.row(input.jobId) as EventRow;
      }
      const succeeded = input.status === "succeeded";
      const outcome = costOutcome({
        succeeded: succeeded || run?.ok === true,
        reachedProvider: reachedProvider(input),
        usageUsd: nonNegative(run?.usage?.cost_usd),
        usageCredits: nonNegative(run?.usage?.credits),
        cost: parseRunCost(run?.cost),
        price: parsePrice(row.price_json),
      });
      const billed = row.provenance === "billed";
      const cost = costValues(row.provider, outcome);
      if (billed) {
        // Someone recorded the billed amount before the job reported: it stands.
        for (const key of ["actual_cost_usd", "provenance", "charge_state"] as const) {
          delete cost[key];
        }
      }
      const runningAt = input.runningAt ?? null;
      const outputs = settledOutputs(input);
      store.update(input.jobId, {
        status: input.status,
        model_resolved: safeName(run?.model),
        scene: safeName(run?.scene),
        error_code: errorCode(input),
        error_reason: succeeded || !input.error ? null : clip(sanitizeText(input.error, []), 200),
        running_at: runningAt,
        finished_at: input.finishedAt,
        duration_ms: Math.max(0, input.finishedAt - row.started_at),
        ...outputsValues(outputs),
        provider_ids_json: providerIds(run?.providerIds),
        ...usageValues(run?.usage),
        ...cost,
        spans_json: JSON.stringify(spans(row.started_at, runningAt, input)),
        http_requests: nonNegative(run?.http?.requests),
        http_errors: nonNegative(run?.http?.errors),
        http_ms: nonNegative(run?.http?.ms),
        run_json: settledRun(input, row.started_at, row, outcome.charge, errorCode(input)),
        settled: 1,
        recorded_at: this.now(),
      });
      const known = outcome.reportedUsd !== null || outcome.estimatedUsd !== null || billed;
      store.setReservation(
        input.jobId,
        known ? "settled" : outcome.charge === "no_charge" ? "released" : "uncertain",
      );
      store.reconcile(outcome.operationId);
      this.recordFinish(row, input.status, errorCode(input), outputs);
      if (input.stderrTail && this.debugCaptureUntil() > this.now()) {
        this.sql.exec(
          "INSERT OR REPLACE INTO debug_logs (event_id, text, created_at, expires_at) VALUES (?, ?, ?, ?)",
          input.jobId,
          debugText(input.stderrTail),
          this.now(),
          this.now() + DEBUG_CAPTURE_MS,
        );
      }
      this.budgets.checkAlerts();
      return toEvent(store.row(input.jobId) as EventRow, store.adjustmentSum(input.jobId));
    });
  }

  /** Import runs from `multix history sync`; duplicates (same history id) are counted, not rewritten. */
  importCli(entries: unknown, opts: { project?: string; actor: string }): ImportResult {
    return importCliEntries(this, entries, {
      ...opts,
      oldestMs: this.now() - RETENTION_DAYS * DAY,
    });
  }

  debugCaptureUntil(): number {
    const row = this.sql.exec<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'debug_capture_until'",
    )[0];
    return row ? Number(row.value) || 0 : 0;
  }

  /** Turn stderr capture for failed-job debugging on (for 7 days) or off. */
  setDebugCapture(enabled: boolean, actor: string): number {
    return this.sql.transaction(() => {
      const until = enabled ? this.now() + DEBUG_CAPTURE_MS : 0;
      this.sql.exec(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('debug_capture_until', ?)",
        String(until),
      );
      if (!enabled) this.sql.exec("DELETE FROM debug_logs");
      this.activities.record({
        actor,
        kind: enabled ? "debug_capture.enabled" : "debug_capture.disabled",
        meta: enabled ? { until: new Date(until).toISOString() } : {},
      });
      return until;
    });
  }

  /** A captured stderr tail; reading one is itself recorded. */
  readDebugLog(eventId: string, actor: string): string | null {
    return this.sql.transaction(() => {
      const row = this.sql.exec<{ text: string }>(
        "SELECT text FROM debug_logs WHERE event_id = ? AND expires_at > ?",
        eventId,
        this.now(),
      )[0];
      if (!row) return null;
      this.activities.record({ actor, kind: "debug_log.viewed", target: eventId });
      return row.text;
    });
  }

  /** Daily housekeeping: retention, expired debug logs, stale holds. */
  prune(at = this.now()): void {
    this.sql.transaction(() => {
      const cutoff = at - RETENTION_DAYS * DAY;
      this.sql.exec(
        "DELETE FROM adjustments WHERE event_id IN (SELECT id FROM usage_events WHERE started_at < ?)",
        cutoff,
      );
      this.sql.exec(
        "DELETE FROM reservations WHERE job_id IN (SELECT id FROM usage_events WHERE started_at < ?)",
        cutoff,
      );
      this.sql.exec("DELETE FROM usage_events WHERE started_at < ?", cutoff);
      this.sql.exec("DELETE FROM budget_alerts WHERE fired_at < ?", cutoff);
      this.sql.exec("DELETE FROM balance_snapshots WHERE observed_at < ?", cutoff);
      this.activities.prune(cutoff);
      this.sql.exec("DELETE FROM debug_logs WHERE expires_at <= ?", at);
      this.plans.prune(at - STALE_HOLD_MS);
      this.sql.exec(
        "UPDATE reservations SET state = 'uncertain', updated_at = ? WHERE state = 'held' AND created_at < ?",
        at,
        at - STALE_HOLD_MS,
      );
      this.sql.exec(
        "UPDATE usage_events SET charge_state = 'uncertain', updated_at = ? WHERE settled = 0 AND status = 'submitted' AND started_at < ?",
        at,
        at - STALE_HOLD_MS,
      );
    });
  }

  /** Delete every usage record of the account; budgets and the activity log stay. */
  deleteUsage(actor: string): number {
    return this.sql.transaction(() => {
      const n = Number(
        this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM usage_events")[0]?.n ?? 0,
      );
      for (const table of [
        "usage_events",
        "adjustments",
        "reservations",
        "planned_jobs",
        "debug_logs",
        "budget_alerts",
        "balances",
        "balance_snapshots",
      ]) {
        this.sql.exec(`DELETE FROM ${table}`);
      }
      this.activities.record({ actor, kind: "usage.deleted", meta: { events: n } });
      return n;
    });
  }
}
