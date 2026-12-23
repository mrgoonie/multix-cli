/**
 * Requests to a provider that may cost something, each written down before the
 * ledger hears of it, so one that was cut off is found and settled later.
 */

import type { SqlPort, SqlRow } from "../usage/sql-port.js";
import type { SettleInput } from "../usage/usage-types.js";
import type { AiWork } from "./ai-types.js";

const MINUTE = 60_000;

export interface Charge {
  runId: string;
  jobId: string;
  assetId: string;
  /** `reserving`: the ledger was asked; `sent`: the request left; `settling`: the ledger has to hear how it went. */
  state: "reserving" | "sent" | "settling" | "settled";
  settle: SettleInput | null;
  createdAt: number;
}

/** The job and file a request is for; a search has neither. */
export interface ChargedFor {
  jobId: string;
  assetId: string;
  version: number;
}
export const A_SEARCH: ChargedFor = { jobId: "", assetId: "", version: 0 };

export class AiCharges {
  /** Requests under way in this process; any other open one was cut off. */
  readonly inFlight = new Set<string>();

  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
  ) {}

  /** The request `runId` is about to be paid for; written before the ledger hears of it. */
  open(runId: string, about: ChargedFor, work: AiWork | "search"): void {
    this.sql.exec(
      `INSERT INTO ai_charges (run_id, job_id, asset_id, version, work, state, created_at, due_at)
       VALUES (?, ?, ?, ?, ?, 'reserving', ?, ?)`,
      runId,
      about.jobId,
      about.assetId,
      about.version,
      work,
      this.now(),
      this.now(),
    );
  }

  /** Nothing was sent for it. */
  drop(runId: string): void {
    this.sql.exec("DELETE FROM ai_charges WHERE run_id = ?", runId);
  }

  set(runId: string, state: Charge["state"], settle: SettleInput | null = null): void {
    this.sql.exec(
      "UPDATE ai_charges SET state = ?, settle_json = ?, due_at = ? WHERE run_id = ?",
      state,
      settle && JSON.stringify(settle),
      state === "settled" ? null : this.now(),
      runId,
    );
  }

  /** The ledger could not be reached: tell it later. */
  delay(runId: string): void {
    this.sql.exec("UPDATE ai_charges SET due_at = ? WHERE run_id = ?", this.now() + MINUTE, runId);
  }

  /** Requests the ledger still has to hear about, or that nobody finished. */
  unsettled(): Charge[] {
    interface Row extends SqlRow {
      run_id: string;
      job_id: string;
      asset_id: string;
      state: string;
      settle_json: string | null;
      created_at: number;
    }
    return this.sql
      .exec<Row>(
        "SELECT * FROM ai_charges WHERE state != 'settled' AND due_at <= ? ORDER BY created_at LIMIT 100",
        this.now(),
      )
      .map((row) => ({
        runId: row.run_id,
        jobId: row.job_id,
        assetId: row.asset_id,
        state: row.state as Charge["state"],
        settle: row.settle_json === null ? null : (JSON.parse(row.settle_json) as SettleInput),
        createdAt: row.created_at,
      }));
  }

  /** When the ledger has to hear about one, if any is left. */
  nextDue(): number | null {
    const times = this.sql
      .exec<{ run_id: string; due_at: number }>(
        "SELECT run_id, due_at FROM ai_charges WHERE state != 'settled'",
      )
      .filter((row) => !this.inFlight.has(row.run_id))
      .map((row) => row.due_at);
    return times.length > 0 ? Math.min(...times) : null;
  }

  /** Requests made for a file, whatever became of them; for its cost. */
  runsOf(assetId: string, version: number | null): string[] {
    return this.sql
      .exec<{ run_id: string }>(
        "SELECT run_id FROM ai_charges WHERE asset_id = ? AND version = ifnull(?, version) ORDER BY created_at",
        assetId,
        version,
      )
      .map((row) => row.run_id);
  }
}
