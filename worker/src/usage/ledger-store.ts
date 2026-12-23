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

  /**
   * Decide which run of an operation carries its cost and credits. Order of
   * arrival does not matter.
   *
   * Imported runs (`cli`) are the caller's word: a key that may only import
   * must not lower what this server recorded. So a figure from an imported
   * read can only raise the cost of an operation this server submitted, never
   * frees its hold, and never moves a cost off a run the server recorded.
   */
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
    this.reconcileCost(rows, charges);
    this.reconcileCredits(rows, charges);
  }

  private reconcileCost(rows: EventRow[], charges: EventRow[]): void {
    const ownRead = latestRead(rows.filter(isOwn), "reported_cost_usd");
    const ownCharge = charges.find(isOwn);
    // An amount entered on a run that did not start the work is for the whole operation.
    const billed = rows.filter((r) => r.provenance === "billed");
    if (billed.some((r) => r.op_role !== "charge")) {
      this.carryOn(rows, this.lastBilled(rows) ?? (billed[0] as EventRow), null);
      return;
    }
    const importedRead = latestRead(
      rows.filter((r) => !isOwn(r)),
      "reported_cost_usd",
    );
    const read = ownRead ?? (ownCharge ? undefined : importedRead);
    if (read) {
      this.carryOn(
        rows.filter((r) => r.provenance !== "billed"),
        billed.length ? null : (ownCharge ?? ownRead ?? charges[0] ?? read),
        read.reported_cost_usd,
      );
    } else if (importedRead && ownCharge) {
      this.raiseFromImport(rows, billed.length > 0);
    }
  }

  /** `carrier` keeps the operation's cost (`usd`, or its own when null); every other row keeps none. */
  private carryOn(rows: EventRow[], carrier: EventRow | null, usd: number | null): void {
    for (const row of rows) {
      const carries = row.id === carrier?.id;
      if (carries && usd === null) continue;
      this.update(row.id, {
        actual_cost_usd: carries ? usd : null,
        ...NO_ESTIMATE,
        provenance:
          row.provenance === "billed"
            ? "billed"
            : carries || row.reported_cost_usd !== null
              ? "provider_reported"
              : "unknown",
        charge_state:
          row.op_role === "charge" && row.charge_state === "uncertain"
            ? "charged"
            : row.charge_state,
        counted_elsewhere: carries ? 0 : 1,
      });
      this.setReservation(row.id, "settled");
    }
  }

  /** The run of the operation that got a billed amount last. */
  private lastBilled(rows: EventRow[]): EventRow | undefined {
    const last = this.sql.exec<{ event_id: string }>(
      `SELECT a.event_id FROM adjustments a JOIN usage_events e ON e.id = a.event_id
       WHERE a.kind = 'billed' AND e.operation_id = ? ORDER BY a.created_at DESC, a.rowid DESC LIMIT 1`,
      rows[0]?.operation_id ?? null,
    )[0];
    return rows.find((r) => r.id === last?.event_id);
  }

  /**
   * An imported read of an operation this server submitted. A figure above
   * what the server knows is added to its first run; any hold stays, less
   * that cost (BudgetEngine.status), until the provider or the owner settles it.
   */
  private raiseFromImport(rows: EventRow[], billed: boolean): void {
    const own = rows.filter((r) => isOwn(r) && r.op_role === "charge");
    const costOf = (r: EventRow) => r.actual_cost_usd ?? r.estimated_cost_usd ?? 0;
    const known = round6(own.reduce((sum, r) => sum + costOf(r), 0));
    const claimed = round6(
      Math.max(
        ...rows
          .filter((r) => !isOwn(r) && r.op_role === "observation")
          .map((r) => r.reported_cost_usd ?? 0),
      ),
    );
    const covers = !billed && claimed > 0 && claimed >= known;
    const carrier = own[0] as EventRow;
    if (covers && claimed > known) {
      this.update(carrier.id, {
        actual_cost_usd: round6(costOf(carrier) + claimed - known),
        ...NO_ESTIMATE,
        provenance: "provider_reported",
        charge_state: "charged",
      });
    }
    for (const row of rows) {
      if (isOwn(row) || row.provenance === "billed") continue;
      if (row.op_role !== "observation" && !covers) continue;
      this.update(row.id, { actual_cost_usd: null, ...NO_ESTIMATE, counted_elsewhere: 1 });
    }
  }

  private reconcileCredits(rows: EventRow[], charges: EventRow[]): void {
    const own = rows.filter(isOwn);
    const ownRead = latestRead(own, "reported_credits");
    const ownKnown = own.some((r) => r.reported_credits !== null);
    const imported = rows.filter((r) => !isOwn(r));
    const read = ownRead ?? (ownKnown ? undefined : latestRead(imported, "reported_credits"));
    if (read) {
      const carrier = own.find((r) => r.op_role === "charge") ?? ownRead ?? charges[0] ?? read;
      for (const row of rows) {
        const carries = row.id === carrier.id;
        this.update(row.id, {
          credits: carries ? read.reported_credits : null,
          credits_unit: carries ? row.provider : null,
        });
      }
      return;
    }
    if (!ownKnown) return;
    for (const row of imported) {
      if (row.op_role === "observation") this.update(row.id, { credits: null, credits_unit: null });
    }
  }
}

const NO_ESTIMATE = {
  estimated_cost_usd: null,
  rate_source: null,
  rate_version: null,
  rate_effective: null,
} as const;

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Recorded by this server, not uploaded by a client. */
const isOwn = (row: EventRow) => row.source !== "cli";

/** The status read that reported the figure last. */
function latestRead(
  rows: EventRow[],
  key: "reported_cost_usd" | "reported_credits",
): EventRow | undefined {
  return rows
    .filter((r) => r.op_role === "observation" && r[key] !== null)
    .sort((a, b) => (b.finished_at ?? b.started_at) - (a.finished_at ?? a.started_at))[0];
}
