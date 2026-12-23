/**
 * Jobs whose outputs belong in the library. A job is registered before it
 * starts and reported when it ends; either is enough to have its key prefix
 * scanned later (library-reconciler.ts), so a crash of the job, a lost report
 * or a client that never polls cannot lose an output that reached the bucket.
 *
 * States: `expected` (running; scanned anyway once the job must be over),
 * `due` (ended; scan now), `recheck` (scanned; one more scan for uploads that
 * were still in flight), `done`, and `failed` (given up; a backfill still
 * finds the files).
 */

import { JOB_GIVE_UP_MS } from "../jobs/job-protocol.js";
import { type SqlPort, type SqlRow, v } from "../usage/sql-port.js";
import type {
  JobCompletionReport,
  JobRegistration,
  ReportedFile,
  SkippedFile,
} from "./library-types.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A job that never reported its end is scanned this long after it was registered. */
export const EXPECTED_SCAN_DELAY_MS = JOB_GIVE_UP_MS + 10 * MINUTE;
/** Longer than one upload may take (5 minutes, container/r2-upload.mjs). */
export const RECHECK_DELAY_MS = 10 * MINUTE;
/** Failed scans are retried with doubling delays up to 6 hours, for about 30 days. */
const MAX_RETRY_DELAY_MS = 6 * 60 * MINUTE;
const MAX_ATTEMPTS = 125;
const KEEP_FINISHED_MS = 90 * DAY;
const MAX_SKIPPED_LISTED = 50;

export function retryDelay(attempts: number): number {
  return Math.min(MINUTE * 2 ** Math.min(attempts, 12), MAX_RETRY_DELAY_MS);
}

export type CaptureState = "expected" | "due" | "recheck" | "done" | "failed";

interface CaptureRow extends SqlRow {
  job_id: string;
  binding_id: string | null;
  key_prefix: string | null;
  state: CaptureState;
  attempts: number;
  job_status: string | null;
  command: string | null;
  provider: string | null;
  model: string | null;
  project: string | null;
  trace_id: string | null;
  files_json: string | null;
  cost_usd: number | null;
  cost_estimated: number | null;
}

export interface Capture {
  jobId: string;
  /** Null when the registration was lost: the current storage settings are used. */
  bindingId: string | null;
  keyPrefix: string | null;
  state: CaptureState;
  command: string | null;
  provider: string | null;
  model: string | null;
  project: string | null;
  traceId: string | null;
  costUsd: number | null;
  costEstimated: boolean | null;
  files: ReportedFile[];
}

export class CaptureQueue {
  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
  ) {}

  register(job: JobRegistration): void {
    const at = this.now();
    this.sql.exec(
      `INSERT INTO captures (job_id, binding_id, key_prefix, state, due_at, command, provider,
         model, project, trace_id, created_at, updated_at)
       VALUES (?, ?, ?, 'expected', ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (job_id) DO NOTHING`,
      job.jobId,
      job.binding.id,
      job.keyPrefix,
      at + EXPECTED_SCAN_DELAY_MS,
      v(job.command),
      v(job.provider),
      v(job.model),
      v(job.project),
      v(job.traceId),
      at,
      at,
    );
  }

  /** The job ended: scan its outputs now. A repeated report changes nothing. */
  complete(report: JobCompletionReport): void {
    const at = this.now();
    this.sql.exec(
      `INSERT INTO captures (job_id, state, due_at, job_status, command, provider, model,
         files_json, cost_usd, cost_estimated, created_at, updated_at)
       VALUES (?, 'due', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (job_id) DO UPDATE SET state = 'due', due_at = excluded.due_at, attempts = 0,
         job_status = excluded.job_status, files_json = excluded.files_json,
         cost_usd = excluded.cost_usd, cost_estimated = excluded.cost_estimated,
         command = coalesce(command, excluded.command),
         provider = coalesce(excluded.provider, provider),
         model = coalesce(excluded.model, model), updated_at = excluded.updated_at
       WHERE captures.job_status IS NULL`,
      report.jobId,
      at,
      report.status,
      v(report.command),
      v(report.provider),
      v(report.model),
      JSON.stringify(report.files),
      v(report.costUsd),
      v(report.costEstimated),
      at,
      at,
    );
  }

  due(limit: number): Capture[] {
    return this.sql
      .exec<CaptureRow>(
        "SELECT * FROM captures WHERE due_at IS NOT NULL AND due_at <= ? ORDER BY due_at LIMIT ?",
        this.now(),
        limit,
      )
      .map((row) => ({
        jobId: row.job_id,
        bindingId: row.binding_id,
        keyPrefix: row.key_prefix,
        state: row.state,
        command: row.command,
        provider: row.provider,
        model: row.model,
        project: row.project,
        traceId: row.trace_id,
        costUsd: row.cost_usd,
        costEstimated: row.cost_estimated === null ? null : row.cost_estimated === 1,
        files: row.files_json ? (JSON.parse(row.files_json) as ReportedFile[]) : [],
      }));
  }

  /**
   * One scan of a job succeeded. The state is compared, because the job's
   * report may have arrived while the listing was under way.
   */
  scanned(capture: Capture): void {
    const at = this.now();
    const last = capture.state === "recheck";
    this.sql.exec(
      `UPDATE captures SET state = ?, due_at = ?, attempts = 0, last_error = NULL, updated_at = ?
       WHERE job_id = ? AND state = ?`,
      last ? "done" : "recheck",
      last ? null : at + RECHECK_DELAY_MS,
      at,
      capture.jobId,
      capture.state,
    );
  }

  /** Nothing to look for any more (the account has no storage). */
  finish(jobId: string): void {
    this.sql.exec(
      "UPDATE captures SET state = 'done', due_at = NULL, last_error = NULL, updated_at = ? WHERE job_id = ?",
      this.now(),
      jobId,
    );
  }

  retry(jobId: string, error: string): void {
    const at = this.now();
    const attempts = Number(
      this.sql.exec<{ attempts: number }>(
        "SELECT attempts FROM captures WHERE job_id = ?",
        jobId,
      )[0]?.attempts ?? 0,
    );
    const giveUp = attempts + 1 >= MAX_ATTEMPTS;
    this.sql.exec(
      `UPDATE captures SET attempts = attempts + 1, last_error = ?, due_at = ?, updated_at = ?,
         state = CASE WHEN ? THEN 'failed' ELSE state END WHERE job_id = ?`,
      error,
      giveUp ? null : at + retryDelay(attempts),
      at,
      giveUp ? 1 : 0,
      jobId,
    );
  }

  saveSkipped(file: SkippedFile): void {
    this.sql.exec(
      `INSERT INTO skipped_files (job_id, name, bytes, reason, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (job_id, name) DO UPDATE SET bytes = excluded.bytes, reason = excluded.reason`,
      file.jobId,
      file.name,
      file.bytes,
      file.reason,
      this.now(),
    );
  }

  /** The file turned up after all. */
  clearSkipped(jobId: string, name: string): void {
    this.sql.exec("DELETE FROM skipped_files WHERE job_id = ? AND name = ?", jobId, name);
  }

  skipped(): SkippedFile[] {
    return this.sql
      .exec<{ job_id: string; name: string; bytes: number; reason: SkippedFile["reason"] }>(
        "SELECT job_id, name, bytes, reason FROM skipped_files ORDER BY created_at DESC, job_id, name LIMIT ?",
        MAX_SKIPPED_LISTED,
      )
      .map((r) => ({ jobId: r.job_id, name: r.name, bytes: r.bytes, reason: r.reason }));
  }

  /** Jobs whose files are not all listed yet; the second look at a scanned job does not count. */
  pending(): { jobs: number; failing: number; lastError: string | null } {
    const row = this.sql.exec<{ jobs: number; failing: number }>(
      `SELECT count(*) FILTER (WHERE state <> 'recheck') AS jobs, count(last_error) AS failing
       FROM captures WHERE due_at IS NOT NULL`,
    )[0];
    const last = this.sql.exec<{ last_error: string }>(
      `SELECT last_error FROM captures WHERE due_at IS NOT NULL AND last_error IS NOT NULL
       ORDER BY updated_at DESC LIMIT 1`,
    )[0];
    return {
      jobs: Number(row?.jobs ?? 0),
      failing: Number(row?.failing ?? 0),
      lastError: last?.last_error ?? null,
    };
  }

  nextDue(): number | null {
    return (
      this.sql.exec<{ at: number | null }>(
        "SELECT min(due_at) AS at FROM captures WHERE due_at IS NOT NULL",
      )[0]?.at ?? null
    );
  }

  /** Forget the scan records of long finished jobs; their assets stay. */
  prune(): void {
    const before = this.now() - KEEP_FINISHED_MS;
    this.sql.exec("DELETE FROM captures WHERE due_at IS NULL AND updated_at < ?", before);
    this.sql.exec("DELETE FROM skipped_files WHERE created_at < ?", before);
  }
}
