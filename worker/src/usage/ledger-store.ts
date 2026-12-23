/**
 * Row access to the usage ledger, and the rule that counts an operation once.
 *
 * One provider operation can appear in several runs: the submit, status
 * polls, a download, a retry. Each run keeps what it reported itself
 * (`reported_cost_usd`); `reconcile` decides which run carries the cost that
 * is counted, so sums never add the same charge twice. The rule is the one of
 * `settleOperations` in src/budget/cost-receipt.ts: distinct charge runs add
 * up, and a provider figure from a status read settles the whole operation.
 */

import { type SqlPort, v } from "./sql-port.js";
import { EVENT_COLUMNS, type EventRow } from "./usage-rows.js";
import { USAGE_SCHEMA_VERSION } from "./usage-types.js";
import type { EventValues } from "./usage-values.js";

export type ReservationState = "settled" | "released" | "uncertain";

export class LedgerStore {
  constructor(
    readonly sql: SqlPort,
    readonly now: () => number,
  ) {}

  row(id: string): EventRow | undefined {
    return this.sql.exec<EventRow>("SELECT * FROM usage_events WHERE id = ?", id)[0];
  }

  insert(values: EventValues): void {
    const at = this.now();
    const row: EventValues = {
      schema_version: USAGE_SCHEMA_VERSION,
      attempt: 1,
      op_role: "charge",
      currency: "USD",
      counted_elsewhere: 0,
      settled: 0,
      created_at: at,
      updated_at: at,
      ...values,
    };
    this.sql.exec(
      `INSERT INTO usage_events (${EVENT_COLUMNS.join(", ")}) VALUES (${EVENT_COLUMNS.map(() => "?").join(", ")})`,
      ...EVENT_COLUMNS.map((c) => v(row[c] ?? null)),
    );
  }

  update(id: string, values: EventValues): void {
    const entries = Object.entries({ ...values, updated_at: this.now() });
    this.sql.exec(
      `UPDATE usage_events SET ${entries.map(([k]) => `${k} = ?`).join(", ")} WHERE id = ?`,
      ...entries.map(([, value]) => v(value ?? null)),
      id,
    );
  }

  /** Move a hold on; a settled or released hold is final. */
  setReservation(jobId: string, state: ReservationState): void {
    this.sql.exec(
      "UPDATE reservations SET state = ?, updated_at = ? WHERE job_id = ? AND state IN ('held', 'uncertain')",
      state,
      this.now(),
      jobId,
    );
  }

  /** Sum of refunds and corrections of one event. */
  adjustmentSum(eventId: string): number {
    return Number(
      this.sql.exec<{ s: number | null }>(
        "SELECT sum(amount_usd) AS s FROM adjustments WHERE event_id = ? AND kind != 'billed'",
        eventId,
      )[0]?.s ?? 0,
    );
  }

  /** Decide which run of an operation carries its cost and credits. Order of arrival does not matter. */
  reconcile(operationId: string | null): void {
    if (!operationId) return;
    const rows = this.sql.exec<EventRow>(
      "SELECT * FROM usage_events WHERE operation_id = ? ORDER BY started_at, id",
      operationId,
    );
    if (rows.length < 2) return;
    const charges = rows.filter((r) => r.op_role === "charge");
    charges.forEach((row, i) => {
      if (row.attempt !== i + 1) this.update(row.id, { attempt: i + 1 });
    });
    const reads = rows.filter((r) => r.op_role === "observation");
    const latest = (key: "reported_cost_usd" | "reported_credits") =>
      reads
        .filter((r) => r[key] !== null)
        .sort((a, b) => (b.finished_at ?? b.started_at) - (a.finished_at ?? a.started_at))[0];
    const billed = rows.find((r) => r.provenance === "billed");

    const cost = latest("reported_cost_usd");
    if (cost) {
      const carrier = billed ?? charges[0] ?? cost;
      for (const row of rows) {
        if (row.provenance === "billed") continue;
        const carries = row.id === carrier.id;
        this.update(row.id, {
          actual_cost_usd: carries ? cost.reported_cost_usd : null,
          estimated_cost_usd: null,
          rate_source: null,
          rate_version: null,
          rate_effective: null,
          provenance: carries || row.reported_cost_usd !== null ? "provider_reported" : "unknown",
          charge_state:
            row.op_role === "charge" && row.charge_state === "uncertain"
              ? "charged"
              : row.charge_state,
          counted_elsewhere: carries ? 0 : 1,
        });
        this.setReservation(row.id, "settled");
      }
    }
    const credits = latest("reported_credits");
    if (credits) {
      const carrier = charges[0] ?? credits;
      for (const row of rows) {
        const carries = row.id === carrier.id;
        this.update(row.id, {
          credits: carries ? credits.reported_credits : null,
          credits_unit: carries ? row.provider : null,
        });
      }
    }
  }
}
