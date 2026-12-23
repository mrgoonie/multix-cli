/**
 * Holds for jobs a workflow run will start later. The whole graph is held in
 * one transaction before its first step starts, so two runs cannot both be
 * let in on the last dollars of a budget. A hold is no run: it counts in
 * budgets only, `begin` turns it into the job's own reservation, and what is
 * never started is given back.
 */

import type { ActivityLog } from "./activity-log.js";
import type { BudgetEngine } from "./budget-engine.js";
import { type SqlPort, type SqlRow, v } from "./sql-port.js";
import type { BeginInput, BeginResult } from "./usage-types.js";
import { safeName, taskOf } from "./usage-values.js";

/** Undoes the transaction of a plan that is refused, or was only a question. */
class Undo extends Error {}

interface PlannedRow extends SqlRow {
  job_id: string;
  amount_usd: number;
}

export class UsagePlans {
  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
    private readonly budgets: BudgetEngine,
    private readonly activities: ActivityLog,
  ) {}

  /**
   * Hold every job, or none when a budget refuses one of them. Jobs that are
   * held or known already stay as they are. With `preview` nothing is kept.
   */
  hold(jobs: readonly BeginInput[], preview = false): BeginResult {
    let result = { ok: true, reservedUsd: null } as BeginResult;
    try {
      this.sql.transaction(() => {
        let total: number | null = null;
        for (const job of jobs) {
          const held = this.holdOne(job);
          if (!held.ok) {
            result = held;
            throw new Undo();
          }
          if (held.reservedUsd !== null) total = (total ?? 0) + held.reservedUsd;
        }
        result = { ok: true, reservedUsd: total };
        if (preview) throw new Undo();
      });
    } catch (error) {
      if (!(error instanceof Undo)) throw error;
    }
    const first = jobs[0];
    if (!result.ok && !preview && first) {
      this.activities.record({
        actor: first.clientId ?? first.source,
        kind: "budget.blocked",
        target: result.budgetId,
        meta: { traceId: first.traceId ?? null, jobs: jobs.length, reason: result.reason },
      });
    }
    return result;
  }

  private holdOne(job: BeginInput): BeginResult {
    const known = this.sql.exec<PlannedRow>(
      "SELECT job_id, amount_usd FROM planned_jobs WHERE job_id = ?",
      job.jobId,
    )[0];
    if (known) return { ok: true, reservedUsd: known.amount_usd };
    const started = this.sql.exec("SELECT 1 FROM usage_events WHERE id = ?", job.jobId);
    if (job.price.free || started.length > 0) return { ok: true, reservedUsd: null };
    const scope = {
      provider: job.provider,
      model: safeName(job.modelRequested),
      project: job.project ?? null,
      clientId: job.clientId ?? null,
      command: job.command,
      task: taskOf(job.command),
    };
    const result = this.budgets.check(scope, job.price.holdUsd, this.now());
    if (result.ok && result.reservedUsd !== null) this.insert(job, result.reservedUsd);
    return result;
  }

  private insert(job: BeginInput, amountUsd: number): void {
    this.sql.exec(
      `INSERT OR REPLACE INTO planned_jobs
         (job_id, trace_id, client_id, project, command, task, provider, model_requested, amount_usd, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      job.jobId,
      job.traceId ?? job.jobId,
      v(job.clientId),
      v(job.project),
      job.command,
      v(taskOf(job.command)),
      job.provider,
      v(safeName(job.modelRequested)),
      amountUsd,
      this.now(),
    );
  }

  /** The job starts now: its own reservation takes the place of the hold. */
  take(jobId: string): void {
    this.sql.exec("DELETE FROM planned_jobs WHERE job_id = ?", jobId);
  }

  /** Hold again, under `jobId`, what a job that was refused a slot had reserved. */
  again(refusedId: string, jobId: string): void {
    this.sql.exec(
      `INSERT OR REPLACE INTO planned_jobs
         (job_id, trace_id, client_id, project, command, task, provider, model_requested, amount_usd, started_at)
       SELECT ?, e.trace_id, e.client_id, e.project, e.command, e.task, e.provider, e.model_requested, r.amount_usd, ?
       FROM usage_events e JOIN reservations r ON r.job_id = e.id AND r.state = 'held'
       WHERE e.id = ? AND e.settled = 0`,
      jobId,
      this.now(),
      refusedId,
    );
  }

  /** Give back what a workflow run still holds for jobs it will not start. */
  drop(traceId: string, jobIds?: readonly string[]): void {
    if (!jobIds) this.sql.exec("DELETE FROM planned_jobs WHERE trace_id = ?", traceId);
    for (const id of jobIds ?? []) {
      this.sql.exec("DELETE FROM planned_jobs WHERE trace_id = ? AND job_id = ?", traceId, id);
    }
  }

  prune(before: number): void {
    this.sql.exec("DELETE FROM planned_jobs WHERE started_at < ?", before);
  }
}
