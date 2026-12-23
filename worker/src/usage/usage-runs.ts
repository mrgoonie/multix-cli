/**
 * Runs as `multix catalog usage` counts them (src/catalog/usage-run.ts):
 * written next to each usage event, read back by the catalogue's usage view
 * and by `multix catalog usage --remote`. What the provider itself reported is
 * kept as it was: a refund or billed amount entered on this server belongs to
 * the Usage & costs page, not to a comparison with the CLI's own ledger.
 */

import type { UsageGroup } from "../../../src/catalog/catalog-types.js";
import {
  type UsageRow,
  aggregateUsage,
  sentRequest,
} from "../../../src/catalog/usage-aggregate.js";
import {
  type UsageRun,
  parseUsageRun,
  serverLedger,
  toLedgerRun,
} from "../../../src/catalog/usage-run.js";
import type { SqlPort, SqlValue } from "./sql-port.js";

import type { ChargeState, CliImportEntry, SettleInput } from "./usage-types.js";
import { UsageInputError } from "./usage-values.js";

export const MAX_RUN_PAGE = 1000;
/** Newest runs one usage view counts. */
export const MAX_COUNTED_RUNS = 10_000;

/** The stored form; null for a run that sent nothing, which no usage view counts. */
function stored(raw: Record<string, unknown>): string | null {
  const run = parseUsageRun(raw);
  return run && sentRequest(toLedgerRun(run)) ? JSON.stringify(run) : null;
}

export function importedRun(e: CliImportEntry): string | null {
  return stored({
    ...e,
    model: e.model_resolved === undefined ? e.model : e.model_resolved,
    outputs: Array.isArray(e.outputs) ? e.outputs.length : 0,
    http_requests: e.http?.requests,
    cost_usd: e.usage?.cost_usd,
    credits: e.usage?.credits,
  });
}

export function settledRun(
  input: SettleInput,
  startedAt: number,
  row: { command: string; provider: string },
  charge: ChargeState,
  errorCode: string | null,
): string | null {
  const base = { id: input.jobId, ts: new Date(startedAt).toISOString() };
  const run = input.run;
  // The CLI and the ledger spell this code differently; usage counting reads the CLI's.
  const error_code = errorCode === "CANCELED" ? "CANCELLED" : errorCode;
  if (!run) {
    // The CLI left no record (killed, or an older container): the job is known, its cost is not.
    if (charge === "no_charge") return null;
    return stored({
      ...base,
      duration_ms: Math.max(0, input.finishedAt - startedAt),
      command: row.command,
      provider: row.provider,
      ok: input.status === "succeeded",
      error_code,
      outputs: input.outputs.length,
      cost: { operation_id: `run:${input.jobId}`, role: "charge", status: "uncertain" },
    });
  }
  return stored({
    ...base,
    duration_ms: run.durationMs,
    command: run.command,
    provider: run.provider,
    model: run.modelResolved === undefined ? run.model : run.modelResolved,
    ok: run.ok,
    error_code: run.errorCode ?? (run.ok ? undefined : error_code),
    outputs: run.outputs?.length ?? input.outputs.length,
    http_requests: run.http?.requests,
    provider_ids: run.providerIds,
    job: run.job,
    cost_usd: run.usage?.cost_usd,
    credits: run.usage?.credits,
    cost: run.cost,
  });
}

export interface RunFilter {
  since?: number;
  provider?: string;
}

export class UsageRuns {
  constructor(private readonly sql: SqlPort) {}

  /** Newest first; `cursor` is the `next` of the previous page. */
  page(
    filter: RunFilter,
    cursor: string | null,
    limit = MAX_RUN_PAGE,
  ): { runs: UsageRun[]; next: string | null } {
    const parts = ["run_json IS NOT NULL", "started_at >= ?"];
    const params: SqlValue[] = [filter.since ?? 0];
    if (filter.provider) {
      parts.push("provider = ?");
      params.push(filter.provider);
    }
    if (cursor) {
      const m = /^(\d{1,16})~([A-Za-z0-9_-]{1,128})$/.exec(cursor);
      if (!m) throw new UsageInputError("cursor is not valid");
      parts.push("(started_at < ? OR (started_at = ? AND id < ?))");
      params.push(Number(m[1]), Number(m[1]), m[2] as string);
    }
    const rows = this.sql.exec<{ id: string; started_at: number; run_json: string }>(
      `SELECT id, started_at, run_json FROM usage_events WHERE ${parts.join(" AND ")}
       ORDER BY started_at DESC, id DESC LIMIT ?`,
      ...params,
      limit + 1,
    );
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      runs: items.map((r) => JSON.parse(r.run_json) as UsageRun),
      next: rows.length > limit && last ? `${last.started_at}~${last.id}` : null,
    };
  }

  /** The rows `multix catalog usage` shows for the same runs. */
  aggregate(
    by: UsageGroup,
    filter: RunFilter,
  ): { usage: UsageRow[]; runs: number; truncated: boolean } {
    const { runs, next } = this.page(filter, null, MAX_COUNTED_RUNS);
    return {
      usage: aggregateUsage(serverLedger(runs.reverse()), by),
      runs: runs.length,
      truncated: next !== null,
    };
  }
}
