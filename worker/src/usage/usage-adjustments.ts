/** Refunds, corrections and billed amounts recorded against a run; each one is logged. */

import { sanitizeText } from "../redaction.js";
import type { ActivityLog } from "./activity-log.js";
import type { BudgetEngine } from "./budget-engine.js";
import type { LedgerStore } from "./ledger-store.js";
import { UsageInputError, clip, finite } from "./usage-values.js";

export type AdjustmentKind = "refund" | "correction" | "billed";

export interface AdjustmentInput {
  kind: AdjustmentKind;
  amountUsd: number;
  reason: string;
}

export interface Adjustment extends AdjustmentInput {
  id: string;
  eventId: string;
  actor: string;
  createdAt: number;
}

export class Adjustments {
  constructor(
    private readonly store: LedgerStore,
    private readonly activities: ActivityLog,
    private readonly budgets: BudgetEngine,
  ) {}

  list(eventId: string): Adjustment[] {
    return this.store.sql
      .exec<{
        id: string;
        event_id: string;
        kind: string;
        amount_usd: number;
        reason: string;
        actor: string;
        created_at: number;
      }>("SELECT * FROM adjustments WHERE event_id = ? ORDER BY created_at", eventId)
      .map((r) => ({
        id: r.id,
        eventId: r.event_id,
        kind: r.kind as AdjustmentKind,
        amountUsd: r.amount_usd,
        reason: r.reason,
        actor: r.actor,
        createdAt: r.created_at,
      }));
  }

  /**
   * Record a refund (amount > 0, subtracted), a signed correction, or the
   * billed amount the provider actually charged (replaces the reported or
   * estimated cost; 0 means the run was not charged). On a status read or a
   * download, the billed amount is that of the whole operation.
   */
  add(eventId: string, input: unknown, actor: string): Adjustment | null {
    const raw = (input ?? {}) as Record<string, unknown>;
    const kind = raw.kind;
    if (kind !== "refund" && kind !== "correction" && kind !== "billed") {
      throw new UsageInputError("kind must be refund, correction or billed");
    }
    const amount = finite(raw.amountUsd ?? raw.amount_usd);
    if (amount === null || Math.abs(amount) > 100_000) {
      throw new UsageInputError("amountUsd must be a number up to 100000");
    }
    if ((kind === "refund" || kind === "billed") && amount < 0) {
      throw new UsageInputError(`a ${kind} amount cannot be negative`);
    }
    if (kind !== "billed" && amount === 0) throw new UsageInputError("amountUsd cannot be 0");
    const reason = typeof raw.reason === "string" ? raw.reason.trim() : "";
    if (reason.length < 1 || reason.length > 200) {
      throw new UsageInputError("reason must be 1 to 200 characters");
    }
    return this.store.sql.transaction(() => {
      const row = this.store.row(eventId);
      if (!row) return null;
      const id = `adj_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const stored = kind === "refund" ? -amount : amount;
      const at = this.store.now();
      this.store.sql.exec(
        "INSERT INTO adjustments (id, event_id, kind, amount_usd, reason, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        id,
        eventId,
        kind,
        stored,
        clip(sanitizeText(reason, []), 200),
        actor,
        at,
      );
      if (kind === "billed") {
        this.store.update(eventId, {
          actual_cost_usd: amount,
          provenance: "billed",
          charge_state: amount > 0 ? "charged" : "no_charge",
          counted_elsewhere: 0,
        });
        this.store.setReservation(eventId, amount > 0 ? "settled" : "released");
        // The amount may stand for the whole operation: no other run may count it again.
        this.store.reconcile(row.operation_id);
      }
      this.activities.record({
        actor,
        kind: "usage.adjusted",
        target: eventId,
        meta: { adjustment: id, kind, amountUsd: stored },
      });
      this.budgets.checkAlerts();
      return this.list(eventId).find((a) => a.id === id) ?? null;
    });
  }
}
