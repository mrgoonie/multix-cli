/**
 * The owner's settings and the queue of files for an AI model. A file moves
 * from `queued` to `sending` before its request leaves, so one whose answer
 * never came is known, and is not sent again by itself.
 */

import type { SqlPort, SqlRow } from "../usage/sql-port.js";
import type { SettleInput } from "../usage/usage-types.js";
import {
  AI_ITEM_STATES,
  type AiItem,
  type AiItemState,
  type AiJob,
  type AiJobDetails,
  type AiJobReason,
  type AiJobState,
  type AiSettings,
  type AiSettingsChange,
  type AiSkip,
  type AiStartRequest,
  type AiWork,
  DEFAULT_AI_SETTINGS,
  changedSettings,
} from "./ai-types.js";
import { newId } from "./names.js";

const SETTINGS_KEY = "ai_settings";
const MAX_JOBS_LISTED = 20;
const MAX_ITEMS_LISTED = 100;
const MINUTE = 60_000;

/**
 * Files of a job that failed, got no answer or were canceled by the owner. Left
 * out are those another job has queued, or has sent since for the same version
 * and model: they are not paid for twice.
 */
const RETRYABLE = `
  SELECT i.asset_id FROM ai_items i JOIN ai_jobs own ON own.id = i.job_id
  WHERE i.job_id = ?
    AND (i.state IN ('failed', 'uncertain')
      OR (i.state = 'canceled' AND own.state = 'canceled' AND own.reason = 'you'))
    AND NOT EXISTS (
      SELECT 1 FROM ai_items o JOIN ai_jobs j ON j.id = o.job_id
      WHERE o.asset_id = i.asset_id AND o.job_id != i.job_id AND j.work = own.work
        AND (o.state = 'sending'
          OR (o.state = 'queued' AND j.state IN ('running', 'paused'))
          OR (o.state IN ('done', 'uncertain') AND o.version = i.version
            AND j.provider = own.provider AND j.model = own.model
            AND (j.rowid > own.rowid OR EXISTS (
              SELECT 1 FROM ai_charges c WHERE c.job_id = j.id AND c.asset_id = o.asset_id
                AND c.created_at > own.created_at)))))`;

interface JobRow extends SqlRow {
  id: string;
  work: string;
  provider: string;
  model: string;
  content_json: string;
  language: string;
  max_usd: number;
  source: string;
  state: string;
  reason: string | null;
  detail: string | null;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
}

export interface QueuedItem {
  jobId: string;
  assetId: string;
  version: number;
  attempts: number;
}

export interface Charge {
  runId: string;
  jobId: string;
  assetId: string;
  /** `reserving`: the ledger was asked; `sent`: the request left; `settling`: the ledger has to hear how it went. */
  state: "reserving" | "sent" | "settling" | "settled";
  settle: SettleInput | null;
  createdAt: number;
}

export class AiStore {
  constructor(
    readonly sql: SqlPort,
    private readonly now: () => number,
  ) {}

  settings(): AiSettings {
    const row = this.sql.exec<{ value: string }>(
      "SELECT value FROM library_meta WHERE key = ?",
      SETTINGS_KEY,
    )[0];
    return { ...DEFAULT_AI_SETTINGS, ...(row ? (JSON.parse(row.value) as AiSettings) : {}) };
  }

  /**
   * Change what is given and keep the rest, in one step, so that two changes at
   * once cannot undo each other. Jobs that ask for more than is allowed now end
   * here, before anything else of them is sent.
   */
  saveSettings(change: AiSettingsChange): AiSettings {
    return this.sql.transaction(() => {
      const saved = { ...changedSettings(this.settings(), change), updatedAt: this.now() };
      this.sql.exec(
        "INSERT OR REPLACE INTO library_meta (key, value) VALUES (?, ?)",
        SETTINGS_KEY,
        JSON.stringify(saved),
      );
      for (const job of this.active()) {
        if (!saved.enabled) this.end(job.id, "canceled", "turned_off");
        else if (!allows(saved, job)) this.end(job.id, "canceled", "settings_changed");
      }
      return saved;
    });
  }

  private toJob(row: JobRow): AiJob {
    const counts = Object.fromEntries(AI_ITEM_STATES.map((s) => [s, 0])) as AiJob["counts"];
    for (const { state, n } of this.sql.exec<{ state: AiItemState; n: number }>(
      "SELECT state, count(*) AS n FROM ai_items WHERE job_id = ? GROUP BY state",
      row.id,
    )) {
      counts[state] = Number(n);
    }
    return {
      id: row.id,
      work: row.work as AiWork,
      provider: row.provider as AiJob["provider"],
      model: row.model,
      content: JSON.parse(row.content_json) as AiJob["content"],
      language: row.language as AiJob["language"],
      maxUsd: row.max_usd,
      source: row.source as AiJob["source"],
      state: row.state as AiJobState,
      reason: row.reason as AiJobReason | null,
      detail: row.detail,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      finishedAt: row.finished_at,
      counts,
      retryable: this.retryable(row.id).length,
    };
  }

  jobs(): AiJob[] {
    return this.sql
      .exec<JobRow>("SELECT * FROM ai_jobs ORDER BY created_at DESC, id LIMIT ?", MAX_JOBS_LISTED)
      .map((row) => this.toJob(row));
  }

  private active(): AiJob[] {
    return this.sql
      .exec<JobRow>("SELECT * FROM ai_jobs WHERE state IN ('running', 'paused')")
      .map((row) => this.toJob(row));
  }

  job(id: string): AiJob | null {
    const row = this.sql.exec<JobRow>("SELECT * FROM ai_jobs WHERE id = ?", id)[0];
    return row ? this.toJob(row) : null;
  }

  details(id: string): AiJobDetails | null {
    const job = this.job(id);
    if (!job) return null;
    interface Row extends SqlRow {
      asset_id: string;
      version: number;
      name: string | null;
      state: string;
      error: string | null;
      run_id: string | null;
    }
    const items = this.sql
      .exec<Row>(
        `SELECT i.*, a.name FROM ai_items i
         LEFT JOIN assets a ON a.id = i.asset_id AND a.trashed_at IS NULL
         WHERE i.job_id = ? AND i.state != 'done'
         ORDER BY i.state IN ('failed', 'uncertain') DESC, i.state = 'skipped' DESC, i.position LIMIT ?`,
        id,
        MAX_ITEMS_LISTED,
      )
      .map(
        (row): AiItem => ({
          assetId: row.asset_id,
          version: row.version,
          name: row.name,
          state: row.state as AiItemState,
          error: row.error,
          runId: row.run_id,
        }),
      );
    return { ...job, items };
  }

  create(
    request: AiStartRequest,
    settings: AiSettings,
    files: { id: string; version: number }[],
  ): AiJob {
    const id = newId("ai");
    const at = this.now();
    this.sql.exec(
      `INSERT INTO ai_jobs (id, work, provider, model, content_json, language, max_usd, source, state,
         created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
      id,
      request.work,
      settings.provider,
      settings.model,
      JSON.stringify(settings.content),
      settings.language,
      request.maxUsd,
      request.source,
      at,
      at,
    );
    files.forEach((file, position) =>
      this.sql.exec(
        `INSERT INTO ai_items (job_id, asset_id, version, position, state, due_at)
         VALUES (?, ?, ?, ?, 'queued', ?)`,
        id,
        file.id,
        file.version,
        position,
        at,
      ),
    );
    return this.job(id) as AiJob;
  }

  /** Whether this model did, or may have done, this work for this version already. */
  progress(
    work: AiWork,
    assetId: string,
    version: number,
    model: Pick<AiSettings, "provider" | "model">,
  ): Extract<AiSkip, "done" | "queued" | "uncertain"> | null {
    const states = new Set(
      this.sql
        .exec<{ state: string }>(
          `SELECT i.state FROM ai_items i JOIN ai_jobs j ON j.id = i.job_id
           WHERE i.asset_id = ? AND j.work = ?
             AND NOT (i.state = 'queued' AND j.state IN ('done', 'canceled'))
             AND (i.state IN ('queued', 'sending')
               OR (i.version = ? AND j.provider = ? AND j.model = ?))`,
          assetId,
          work,
          version,
          model.provider,
          model.model,
        )
        .map(({ state }) => state),
    );
    if (states.has("queued") || states.has("sending")) return "queued";
    if (states.has("done")) return "done";
    return states.has("uncertain") ? "uncertain" : null;
  }

  setJob(id: string, state: AiJobState, reason: AiJobReason | null, detail: string | null = null) {
    const at = this.now();
    this.sql.exec(
      "UPDATE ai_jobs SET state = ?, reason = ?, detail = ?, updated_at = ?, finished_at = ? WHERE id = ?",
      state,
      reason,
      detail,
      at,
      state === "done" || state === "canceled" ? at : null,
      id,
    );
  }

  /** End a job. What was sent already is not lost: its answer is still kept, or its charge noted. */
  end(id: string, state: "canceled", reason: AiJobReason): void {
    this.sql.exec(
      "UPDATE ai_items SET state = 'canceled', due_at = NULL WHERE job_id = ? AND state = 'queued'",
      id,
    );
    this.setJob(id, state, reason);
  }

  /** Go on with a job that waits. */
  resume(id: string): void {
    this.sql.exec(
      "UPDATE ai_items SET due_at = ?, attempts = 0 WHERE job_id = ? AND state = 'queued'",
      this.now(),
      id,
    );
    this.setJob(id, "running", null);
    this.finishJob(id);
  }

  /** Queue the files of RETRYABLE again; the only way an uncertain one is sent twice. */
  retry(id: string): number {
    const ids = this.retryable(id);
    this.sql.exec(
      `UPDATE ai_items SET state = 'queued', error = NULL, attempts = 0, due_at = ?
       WHERE job_id = ? AND asset_id IN (SELECT value FROM json_each(?))`,
      this.now(),
      id,
      JSON.stringify(ids),
    );
    if (ids.length > 0) this.setJob(id, "running", null);
    return ids.length;
  }

  private retryable(id: string): string[] {
    return this.sql
      .exec<{ asset_id: string }>(RETRYABLE, id)
      .map(({ asset_id: assetId }) => assetId);
  }

  /** A job without queued or sent files is done. */
  finishJob(id: string): void {
    const open = this.sql.exec(
      "SELECT 1 FROM ai_items WHERE job_id = ? AND state IN ('queued', 'sending') LIMIT 1",
      id,
    ).length;
    const state = this.job(id)?.state;
    if (open === 0 && (state === "running" || state === "paused")) this.setJob(id, "done", null);
  }

  /** Files whose turn it is, of the oldest job first. */
  due(limit: number): QueuedItem[] {
    return this.sql
      .exec<{ job_id: string; asset_id: string; version: number; attempts: number }>(
        `SELECT i.job_id, i.asset_id, i.version, i.attempts FROM ai_items i
         JOIN ai_jobs j ON j.id = i.job_id
         WHERE j.state = 'running' AND i.state = 'queued' AND i.due_at <= ?
         ORDER BY j.created_at, j.id, i.position LIMIT ?`,
        this.now(),
        limit,
      )
      .map((row) => ({
        jobId: row.job_id,
        assetId: row.asset_id,
        version: row.version,
        attempts: row.attempts,
      }));
  }

  itemState(jobId: string, assetId: string): AiItemState | null {
    const row = this.sql.exec<{ state: AiItemState }>(
      "SELECT state FROM ai_items WHERE job_id = ? AND asset_id = ?",
      jobId,
      assetId,
    )[0];
    return row?.state ?? null;
  }

  setItem(
    { jobId, assetId }: Pick<QueuedItem, "jobId" | "assetId">,
    state: AiItemState,
    more: { error?: string; dueAt?: number; runId?: string; tried?: boolean } = {},
  ): void {
    this.sql.exec(
      `UPDATE ai_items SET state = ?, error = ?, due_at = ?, run_id = ifnull(?, run_id),
         attempts = attempts + ? WHERE job_id = ? AND asset_id = ?`,
      state,
      more.error ?? null,
      more.dueAt ?? null,
      more.runId ?? null,
      more.tried ? 1 : 0,
      jobId,
      assetId,
    );
  }

  /** Wait for another try; a file whose job ended meanwhile ends with it. */
  putBack(item: QueuedItem, more: { dueAt: number; tried?: boolean }): void {
    const state = this.job(item.jobId)?.state;
    if (state === "running" || state === "paused") this.setItem(item, "queued", more);
    else this.setItem(item, "canceled");
  }

  /** The request `runId` is about to be paid for; written before the ledger hears of it. */
  openCharge(runId: string, item: QueuedItem, work: AiWork): void {
    this.sql.exec(
      `INSERT INTO ai_charges (run_id, job_id, asset_id, version, work, state, created_at, due_at)
       VALUES (?, ?, ?, ?, ?, 'reserving', ?, ?)`,
      runId,
      item.jobId,
      item.assetId,
      item.version,
      work,
      this.now(),
      this.now(),
    );
  }

  /** Nothing was sent for it. */
  dropCharge(runId: string): void {
    this.sql.exec("DELETE FROM ai_charges WHERE run_id = ?", runId);
  }

  setCharge(runId: string, state: Charge["state"], settle: SettleInput | null = null): void {
    this.sql.exec(
      "UPDATE ai_charges SET state = ?, settle_json = ?, due_at = ? WHERE run_id = ?",
      state,
      settle && JSON.stringify(settle),
      state === "settled" ? null : this.now(),
      runId,
    );
  }

  /** The ledger could not be reached: tell it later. */
  delayCharge(runId: string): void {
    this.sql.exec("UPDATE ai_charges SET due_at = ? WHERE run_id = ?", this.now() + MINUTE, runId);
  }

  /** Requests the ledger still has to hear about, or that nobody finished. */
  openCharges(): Charge[] {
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

  nextDue(inFlight: ReadonlySet<string>): number | null {
    const queued = this.sql.exec<{ at: number | null }>(
      `SELECT min(i.due_at) AS at FROM ai_items i JOIN ai_jobs j ON j.id = i.job_id
       WHERE j.state = 'running' AND i.state = 'queued'`,
    )[0]?.at;
    const open = this.sql
      .exec<{ run_id: string; due_at: number }>(
        "SELECT run_id, due_at FROM ai_charges WHERE state != 'settled'",
      )
      .filter((row) => !inFlight.has(row.run_id))
      .map((row) => row.due_at);
    const times = [queued, ...open].filter((t): t is number => typeof t === "number");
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

/** Whether a job sends only what is allowed, to the model that is chosen. */
export const allows = (
  settings: AiSettings,
  job: Pick<AiJob, "provider" | "model" | "content">,
): boolean =>
  settings.enabled &&
  settings.provider === job.provider &&
  settings.model === job.model &&
  job.content.every((kind) => settings.content.includes(kind));
