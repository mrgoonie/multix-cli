/** Import of `multix history sync` entries, keyed by history id so a repeated sync changes nothing. */

import type { ActivityLog } from "./activity-log.js";
import type { BudgetEngine } from "./budget-engine.js";
import type { LedgerStore } from "./ledger-store.js";
import { costOutcome, parseRunCost } from "./run-cost.js";
import { importedRun } from "./usage-runs.js";
import type { CliImportEntry, ImportResult, UsageOutput } from "./usage-types.js";
import {
  ERROR_CODE_RE,
  UsageInputError,
  clip,
  costValues,
  isDateMs,
  nonNegative,
  outputsValues,
  phaseSpans,
  providerIds,
  safeName,
  taskOf,
  usageValues,
} from "./usage-values.js";

export const MAX_IMPORT_ENTRIES = 500;
const HISTORY_ID_RE = /^h_[A-Za-z0-9_-]{1,64}$/;
const EXT_RE = /^[a-z0-9]{1,10}$/;

/** Far above any single run; a larger figure would only shut a blocking budget by mistake. */
const MAX_RUN_USD = 10_000;
const MAX_RUN_CREDITS = 1e9;

/** How far ahead of this server a client's clock may run. */
const MAX_CLOCK_SKEW_MS = 3_600_000;

function importProblem(e: Partial<CliImportEntry>, now: number): string | null {
  if (typeof e.id !== "string" || !HISTORY_ID_RE.test(e.id)) return "invalid id";
  const startedAt = typeof e.ts === "string" ? Date.parse(e.ts) : Number.NaN;
  if (!isDateMs(startedAt)) return "invalid ts";
  if (safeName(e.command) === null) return "invalid command";
  if (typeof e.provider !== "string" || !/^[a-z0-9-]{1,64}$/.test(e.provider)) {
    return "invalid provider";
  }
  if (typeof e.ok !== "boolean") return "invalid ok";
  if (!Number.isInteger(e.exit_code)) return "invalid exit_code";
  const durationMs = nonNegative(e.duration_ms);
  if (durationMs === null) return "invalid duration_ms";
  if (startedAt + durationMs > now + MAX_CLOCK_SKEW_MS) return "starts or ends in the future";
  const amounts = [e.usage?.cost_usd, e.cost?.actual_usd, e.cost?.estimate_usd];
  if (amounts.some((usd) => typeof usd === "number" && usd > MAX_RUN_USD)) return "cost too large";
  const credits = [e.usage?.credits, e.cost?.credits];
  if (credits.some((n) => typeof n === "number" && n > MAX_RUN_CREDITS)) return "credits too large";
  if (e.outputs !== undefined && (!Array.isArray(e.outputs) || e.outputs.length > 100)) {
    return "invalid outputs";
  }
  return null;
}

function insertCli(store: LedgerStore, e: CliImportEntry, project: string | undefined): void {
  const startedAt = Date.parse(e.ts);
  const outputs: UsageOutput[] = (e.outputs ?? []).map((o) => ({
    name: typeof o?.ext === "string" && EXT_RE.test(o.ext) ? `.${o.ext}` : "",
    bytes: nonNegative(o?.bytes) ?? 0,
    mime: typeof o?.mime === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(o.mime) ? o.mime : undefined,
    sha256: typeof o?.sha256 === "string" && /^[0-9a-f]{64}$/.test(o.sha256) ? o.sha256 : undefined,
    durationS: nonNegative(o?.duration_s) ?? undefined,
  }));
  const http = e.http && typeof e.http === "object" ? e.http : undefined;
  const requests = nonNegative(http?.requests);
  const outcome = costOutcome({
    succeeded: e.ok,
    reachedProvider: requests === null ? (e.ok ? undefined : false) : requests > 0,
    usageUsd: nonNegative(e.usage?.cost_usd),
    usageCredits: nonNegative(e.usage?.credits),
    cost: parseRunCost(e.cost),
  });
  const durationMs = Math.round(nonNegative(e.duration_ms) ?? 0);
  const model = safeName(e.model);
  const id = `cli_${e.id}`;
  store.insert({
    id,
    source: "cli",
    client_id: "cli",
    project: project ?? null,
    trace_id: id,
    history_id: e.id,
    command: e.command,
    task: taskOf(e.command),
    scene: safeName(e.scene),
    provider: e.provider,
    model_requested: model,
    model_resolved: model,
    status: e.ok ? "succeeded" : "failed",
    error_code: e.ok
      ? null
      : e.error_code && ERROR_CODE_RE.test(e.error_code)
        ? e.error_code
        : "CLI_FAILED",
    started_at: startedAt,
    finished_at: startedAt + durationMs,
    duration_ms: durationMs,
    ...outputsValues(outputs),
    provider_ids_json: providerIds(e.provider_ids),
    ...usageValues(e.usage),
    ...costValues(e.provider, outcome),
    spans_json: JSON.stringify([
      { name: "cli", start: startedAt, end: startedAt + durationMs },
      ...phaseSpans(http?.phases, startedAt, startedAt, startedAt + durationMs),
    ]),
    http_requests: requests,
    http_errors: nonNegative(http?.errors),
    http_ms: nonNegative(http?.ms),
    settled: 1,
    run_json: importedRun(e),
  });
  store.reconcile(outcome.operationId);
}

export function importCliEntries(
  deps: { store: LedgerStore; activities: ActivityLog; budgets: BudgetEngine },
  entries: unknown,
  opts: { project?: string; actor: string; oldestMs: number },
): ImportResult {
  if (!Array.isArray(entries)) throw new UsageInputError("entries must be an array");
  if (entries.length > MAX_IMPORT_ENTRIES) {
    throw new UsageInputError(`at most ${MAX_IMPORT_ENTRIES} entries per request`);
  }
  const { store } = deps;
  const result: ImportResult = { accepted: 0, duplicates: 0, rejected: [] };
  store.sql.transaction(() => {
    for (const raw of entries) {
      const entry = (raw ?? {}) as Partial<CliImportEntry>;
      const id = typeof entry.id === "string" ? entry.id : "";
      let reason = importProblem(entry, store.now());
      if (!reason && Date.parse(entry.ts as string) < opts.oldestMs) {
        reason = "older than the retention period";
      }
      if (reason) {
        result.rejected.push({ id: clip(id, 80), reason });
      } else if (store.row(`cli_${id}`)) {
        result.duplicates++;
      } else {
        insertCli(store, entry as CliImportEntry, opts.project);
        result.accepted++;
      }
    }
    if (result.accepted || result.rejected.length) {
      deps.activities.record({
        actor: opts.actor,
        kind: "usage.imported",
        meta: {
          accepted: result.accepted,
          duplicates: result.duplicates,
          rejected: result.rejected.length,
          project: opts.project ?? null,
        },
      });
    }
    if (result.accepted) deps.budgets.checkAlerts();
  });
  return result;
}
