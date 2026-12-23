/**
 * Provider balances of one account: the state of the latest check, the
 * history of successful readings, and how the balance movement compares with
 * the spend the ledger recorded. Reads usage events but never changes them:
 * a balance is not spend.
 */

import type { SqlPort } from "./sql-port.js";
import type {
  BalanceKind,
  BalanceReading,
  BalanceReconciliation,
  BalanceView,
  ProviderBalance,
} from "./usage-types.js";

/** Setting: when the newest stored check read the account's keys. */
const LAST_CHECK = "balances_checked_at";
const RECONCILE_MS = 30 * 86_400_000;

interface SnapshotRow {
  provider: string;
  kind: string;
  unit: string;
  value: number;
  used: number | null;
  limit_value: number | null;
  observed_at: number;
  source: string | null;
  key_saved_at: number | null;
  [key: string]: string | number | null;
}

interface StateRow {
  provider: string;
  status: string;
  checked_at: number;
  detail: string | null;
  [key: string]: string | number | null;
}

/** Column of usage_events that measures a balance unit, or null when none does. */
function measureOf(unit: string): string | null {
  if (unit === "USD") {
    return `coalesce(e.actual_cost_usd, e.estimated_cost_usd) + (
      SELECT coalesce(sum(a.amount_usd), 0) FROM adjustments a WHERE a.event_id = e.id AND a.kind != 'billed')`;
  }
  if (unit === "credits") return "e.credits";
  if (unit === "characters") return "e.characters";
  return null;
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** What was spent between two readings, or null when the balance went up instead. */
function movement(before: SnapshotRow, after: SnapshotRow): number | null {
  // A running total of use is exact even when credits were added in between.
  if (before.used !== null && after.used !== null) {
    return after.used >= before.used ? after.used - before.used : null;
  }
  return after.value <= before.value ? before.value - after.value : null;
}

export class BalanceBook {
  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
  ) {}

  /** Keep the account name: an alarm may run without knowing the name it was created with. */
  rememberAccount(name: string): void {
    this.sql.exec("INSERT OR IGNORE INTO settings (key, value) VALUES ('account', ?)", name);
  }

  account(): string | null {
    const rows = this.sql.exec<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'account'",
    );
    return rows[0]?.value ?? null;
  }

  /** Providers whose balance was checked at or after `since`. */
  checkedSince(since: number): string[] {
    return this.sql
      .exec<{ provider: string }>("SELECT provider FROM balances WHERE checked_at >= ?", since)
      .map((r) => r.provider);
  }

  /**
   * Store the outcome of a check. Providers in neither `readings` nor `keep`
   * have no key any more and drop out of the list; their history stays until
   * retention ends. A failed check never touches the last known amounts.
   * `checkedAt` is when the check read the keys. Checks can overlap, so one
   * that finishes late neither drops a provider a newer check found nor
   * brings back one it no longer found.
   */
  save(readings: readonly BalanceReading[], checkedAt: number, keep: readonly string[] = []): void {
    this.sql.transaction(() => {
      const newest = Number(
        this.sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = ?", LAST_CHECK)[0]
          ?.value ?? 0,
      );
      const known = new Set([...readings.map((r) => r.provider), ...keep]);
      for (const { provider } of this.sql.exec<{ provider: string }>(
        "SELECT provider FROM balances",
      )) {
        if (!known.has(provider)) {
          this.sql.exec(
            "DELETE FROM balances WHERE provider = ? AND checked_at < ?",
            provider,
            checkedAt,
          );
        }
      }
      for (const r of readings) {
        const dropped =
          checkedAt < newest &&
          this.sql.exec("SELECT 1 FROM balances WHERE provider = ?", r.provider).length === 0;
        if (!dropped) this.saveOne(r);
      }
      this.sql.exec(
        "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
        LAST_CHECK,
        String(Math.max(newest, checkedAt)),
      );
    });
  }

  private saveOne(r: BalanceReading): void {
    const newer = this.sql.exec(
      "SELECT 1 FROM balances WHERE provider = ? AND checked_at > ?",
      r.provider,
      r.checkedAt,
    );
    // Two checks can overlap: the later one wins, whichever finishes first.
    if (newer.length > 0) return;
    this.sql.exec(
      "INSERT OR REPLACE INTO balances (provider, status, checked_at, detail) VALUES (?, ?, ?, ?)",
      r.provider,
      r.status,
      r.checkedAt,
      r.detail,
    );
    if (r.status !== "ok" || r.remaining === null || r.kind === null || r.unit === null) return;
    this.sql.exec(
      `INSERT INTO balance_snapshots (provider, kind, unit, value, used, limit_value, observed_at, source, key_saved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.provider,
      r.kind,
      r.unit,
      r.remaining,
      r.used,
      r.limit,
      r.observedAt ?? r.checkedAt,
      r.source,
      r.keySavedAt,
    );
  }

  view(): BalanceView[] {
    return this.sql
      .exec<StateRow>("SELECT provider, status, checked_at, detail FROM balances ORDER BY provider")
      .map((state) => {
        const last = this.sql.exec<SnapshotRow>(
          "SELECT * FROM balance_snapshots WHERE provider = ? ORDER BY observed_at DESC, seq DESC LIMIT 1",
          state.provider,
        )[0];
        return {
          provider: state.provider,
          status: state.status as ProviderBalance["status"],
          checkedAt: state.checked_at,
          kind: (last?.kind ?? null) as BalanceKind | null,
          unit: last?.unit ?? null,
          remaining: last?.value ?? null,
          used: last?.used ?? null,
          limit: last?.limit_value ?? null,
          detail: state.detail,
          observedAt: last?.observed_at ?? null,
          source: last?.source ?? null,
          reconciliation: last ? this.reconcile(last) : null,
        };
      });
  }

  /** Balance movement against recorded spend, over the readings comparable with `last`. */
  private reconcile(last: SnapshotRow): BalanceReconciliation | null {
    const rows = this.sql.exec<SnapshotRow>(
      `SELECT * FROM balance_snapshots
       WHERE provider = ? AND unit = ? AND key_saved_at IS ? AND observed_at >= ?
       ORDER BY observed_at, seq`,
      last.provider,
      last.unit,
      last.key_saved_at,
      this.now() - RECONCILE_MS,
    );
    const first = rows[0];
    if (!first || rows.length < 2) return null;
    let spent = 0;
    let topUps = 0;
    // Neighbouring times are joined, so a run on a boundary is counted once.
    const times: Array<{ from: number; to: number }> = [];
    for (let i = 1; i < rows.length; i++) {
      const before = rows[i - 1] as SnapshotRow;
      const after = rows[i] as SnapshotRow;
      const moved = movement(before, after);
      if (moved === null) {
        topUps++;
        continue;
      }
      spent += moved;
      const open = times.at(-1);
      if (open && open.to === before.observed_at) open.to = after.observed_at;
      else times.push({ from: before.observed_at, to: after.observed_at });
    }
    if (times.length === 0) return null;
    const { recorded, unknownRuns } = this.recorded(last.provider, last.unit, times);
    return {
      from: first.observed_at,
      to: last.observed_at,
      unit: last.unit,
      spent: round(spent),
      recorded: recorded === null ? null : round(recorded),
      unattributed: recorded === null ? null : round(spent - recorded),
      unknownRuns,
      topUps,
    };
  }

  private recorded(
    provider: string,
    unit: string,
    times: ReadonlyArray<{ from: number; to: number }>,
  ): { recorded: number | null; unknownRuns: number } {
    const measure = measureOf(unit);
    let recorded = 0;
    let unknownRuns = 0;
    for (const { from, to } of times) {
      const row = this.sql.exec<{ amount: number | null; unknown_runs: number | null }>(
        `SELECT sum(amount) AS amount, sum(amount IS NULL AND maybe_charged) AS unknown_runs FROM (
           SELECT ${measure ?? "NULL"} AS amount, e.charge_state IN ('charged', 'uncertain') AS maybe_charged
           FROM usage_events e
           WHERE e.provider = ? AND e.counted_elsewhere = 0
             AND coalesce(e.finished_at, e.started_at) > ? AND coalesce(e.finished_at, e.started_at) <= ?)`,
        provider,
        from,
        to,
      )[0];
      recorded += Number(row?.amount ?? 0);
      unknownRuns += Number(row?.unknown_runs ?? 0);
    }
    return { recorded: measure ? recorded : null, unknownRuns };
  }
}
