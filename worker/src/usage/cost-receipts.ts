/**
 * The ledger's receipts as the media library reads them to say what its files
 * cost (library/cost-report.ts). Read-only: a run carries exactly the amounts
 * the usage page counts for it, so both add up to the same money.
 */

import type { SqlPort, SqlRow, SqlValue } from "./sql-port.js";
import { UsageInputError } from "./usage-values.js";

export const MAX_RECEIPT_PAGE = 1000;

/** One run as the ledger counts it. */
export interface CostReceipt {
  /** Also the id of the run in the media library. */
  id: string;
  /** Runs of one provider job (submit, status, download, another attempt) share it. */
  operationId: string | null;
  startedAt: number;
  command: string;
  task: string | null;
  provider: string;
  model: string | null;
  project: string | null;
  /** Reported by the provider or entered as billed; null when neither is known. */
  settledUsd: number | null;
  estimatedUsd: number | null;
  /** The settled amount was entered as billed. */
  billed: boolean;
  /** Refunds and corrections. */
  adjustmentUsd: number;
  /** It may have cost money and nobody knows how much. */
  unknown: boolean;
  /** It is still running, so its cost is not known yet. */
  pending: boolean;
  /** The provider may or may not have charged. */
  uncertain: boolean;
  /** A resubmission of a job that was submitted before. */
  retry: boolean;
  /** Where the price of an estimate comes from. */
  rate: { source: string | null; version: string | null; date: string | null } | null;
}

/** A run of an operation, to find the files that belong to its cost. */
export interface OperationRun {
  operationId: string;
  id: string;
  outputs: number;
}

export interface ReceiptPage {
  receipts: CostReceipt[];
  /** Every run of the operations on this page, also those outside the period. */
  runs: OperationRun[];
  next: string | null;
}

export interface LedgerCoverage {
  /** Start of the oldest run on record; null when there is none. */
  since: number | null;
  /** Of the runs that were asked about, those the ledger has no receipt of. */
  missing: string[];
}

interface ReceiptRow extends SqlRow {
  id: string;
  operation_id: string | null;
  started_at: number;
  command: string;
  task: string | null;
  provider: string;
  model: string | null;
  project: string | null;
  op_role: string;
  attempt: number;
  actual_cost_usd: number | null;
  estimated_cost_usd: number | null;
  provenance: string;
  counted_elsewhere: number;
  charge_state: string;
  rate_source: string | null;
  rate_version: string | null;
  rate_effective: string | null;
  output_count: number | null;
  adj: number;
}

const COLUMNS = `e.id, e.operation_id, e.started_at, e.command, e.task, e.provider,
  coalesce(e.model_resolved, e.model_requested) AS model, e.project, e.op_role, e.attempt,
  e.actual_cost_usd, e.estimated_cost_usd, e.provenance, e.counted_elsewhere, e.charge_state,
  e.rate_source, e.rate_version, e.rate_effective, e.output_count,
  (SELECT coalesce(sum(a.amount_usd), 0) FROM adjustments a
   WHERE a.event_id = e.id AND a.kind != 'billed') AS adj`;

function toReceipt(row: ReceiptRow): CostReceipt {
  const priced = row.actual_cost_usd !== null || row.estimated_cost_usd !== null;
  const counted = row.counted_elsewhere === 0 && !priced;
  const estimate = row.actual_cost_usd === null ? row.estimated_cost_usd : null;
  return {
    id: row.id,
    operationId: row.operation_id,
    startedAt: row.started_at,
    command: row.command,
    task: row.task,
    provider: row.provider,
    model: row.model,
    project: row.project,
    settledUsd: row.actual_cost_usd,
    estimatedUsd: estimate,
    billed: row.provenance === "billed",
    adjustmentUsd: Number(row.adj),
    // The same rule as `unknown_cost` in usage-queries.ts.
    unknown: counted && ["charged", "uncertain"].includes(row.charge_state),
    pending: counted && row.charge_state === "pending",
    uncertain: row.charge_state === "uncertain",
    retry: row.op_role === "charge" && row.attempt > 1,
    rate:
      estimate === null
        ? null
        : { source: row.rate_source, version: row.rate_version, date: row.rate_effective },
  };
}

export class CostReceipts {
  constructor(private readonly sql: SqlPort) {}

  coverage(runIds: string[]): LedgerCoverage {
    const row = this.sql.exec<{ since: number | null }>(
      "SELECT min(started_at) AS since FROM usage_events",
    )[0];
    const missing = this.sql.exec<{ id: string }>(
      "SELECT value AS id FROM json_each(?) WHERE value NOT IN (SELECT id FROM usage_events)",
      JSON.stringify(runIds),
    );
    return { since: row?.since ?? null, missing: missing.map(({ id }) => id) };
  }

  /** Runs that started in the period, newest first; `cursor` is the `next` of the page before. */
  page(from: number, to: number, cursor: string | null): ReceiptPage {
    const params: SqlValue[] = [from, to];
    let after = "";
    if (cursor) {
      const m = /^(\d{1,16})~([A-Za-z0-9_-]{1,128})$/.exec(cursor);
      if (!m) throw new UsageInputError("cursor is not valid");
      after = "AND (e.started_at, e.id) < (?, ?)";
      params.push(Number(m[1]), m[2] as string);
    }
    const rows = this.sql.exec<ReceiptRow>(
      `SELECT ${COLUMNS} FROM usage_events e
       WHERE e.started_at >= ? AND e.started_at < ? AND e.status != 'rejected' ${after}
       ORDER BY e.started_at DESC, e.id DESC LIMIT ?`,
      ...params,
      MAX_RECEIPT_PAGE + 1,
    );
    const shown = rows.slice(0, MAX_RECEIPT_PAGE);
    const last = shown.at(-1);
    const more = rows.length > MAX_RECEIPT_PAGE && last;
    return { ...this.withRuns(shown), next: more ? `${last.started_at}~${last.id}` : null };
  }

  /** The runs with these ids and the others of their operations, whenever they ran. */
  ofRuns(ids: string[]): ReceiptPage {
    const rows = this.sql.exec<ReceiptRow>(
      `WITH named AS (SELECT id, operation_id FROM usage_events
         WHERE id IN (SELECT value FROM json_each(?)))
       SELECT ${COLUMNS} FROM usage_events e
       WHERE e.id IN (SELECT id FROM named)
          OR e.operation_id IN (SELECT operation_id FROM named WHERE operation_id IS NOT NULL)`,
      JSON.stringify(ids),
    );
    return { ...this.withRuns(rows), next: null };
  }

  private withRuns(rows: ReceiptRow[]): Pick<ReceiptPage, "receipts" | "runs"> {
    const operations = [...new Set(rows.flatMap((r) => (r.operation_id ? [r.operation_id] : [])))];
    const runs = this.sql.exec<{ operation_id: string; id: string; output_count: number | null }>(
      `SELECT operation_id, id, output_count FROM usage_events
       WHERE operation_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(operations),
    );
    return {
      receipts: rows.map(toReceipt),
      runs: [
        ...runs.map((r) => ({
          operationId: r.operation_id,
          id: r.id,
          outputs: r.output_count ?? 0,
        })),
        // A run without an operation is one of its own.
        ...rows
          .filter((r) => !r.operation_id)
          .map((r) => ({ operationId: r.id, id: r.id, outputs: r.output_count ?? 0 })),
      ],
    };
  }
}
