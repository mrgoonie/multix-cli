/** D1 stores the hosted reports and searchable ranges. The account library
 * owns the files, so it supplies the visible versions for every query. Its
 * existing snapshot rows double as a recovery copy for interrupted writes. */

import type { Analysis } from "../../../src/video-analysis/analysis-document.js";
import type { AnalysisStore, FoundSegment, SegmentFilter } from "./analysis-store.js";
import { type AnalysisFile, D1AnalysisStore } from "./d1-analysis-store.js";
import type { LibraryIndex } from "./library-index.js";

const FILE_PAGE = 48;
const REPLAY_LIMIT = 16;
const RETRY_MS = 60_000;

type FileRow = AnalysisFile & { pending: number | null };
type Pending = { ticket: number; asset_id: string; version: number };

export class HostedAnalyses {
  private readonly store: D1AnalysisStore;
  private writer = Promise.resolve();

  constructor(
    private readonly index: LibraryIndex,
    private readonly recovery: AnalysisStore,
    db: D1Database,
    account: string,
  ) {
    this.store = new D1AnalysisStore(db, account);
    // On first activation, enqueue existing versions without touching originals.
    const { sql } = index;
    if (!sql.exec("SELECT 1 FROM library_meta WHERE key = 'd1_video_qa'").length) {
      sql.transaction(() => {
        sql.exec(`INSERT INTO analysis_pending (asset_id, version)
          SELECT asset_id, version FROM asset_analyses`);
        sql.exec(`INSERT INTO qa_pending (asset_id, version, run_key)
          SELECT asset_id, version, run_key FROM asset_qa_runs`);
        sql.exec("INSERT INTO library_meta (key, value) VALUES ('d1_video_qa', '1')");
      });
    }
  }

  nextDue(): number | null {
    return (
      this.index.sql.exec<{ due: number | null }>(
        "SELECT min(due_at) AS due FROM analysis_pending",
      )[0]?.due ?? null
    );
  }

  /** Serialize D1 batches per account. A newer write or deletion that came
   * in during the await has a different ticket and must still be delivered. */
  private deliver(id: string, version: number): Promise<void> {
    const write = this.writer.then(async () => {
      const { sql, now } = this.index;
      const row = sql.exec<{ ticket: number; created_at: number | null }>(
        `SELECT p.ticket, a.created_at FROM analysis_pending p
         LEFT JOIN asset_analyses a USING (asset_id,version)
         WHERE p.asset_id = ? AND p.version = ?`,
        id,
        version,
      )[0];
      if (!row) return;
      try {
        const analysis = this.recovery.get(id, version);
        if (analysis && row.created_at !== null) {
          await this.store.put({ assetId: id, version, createdAt: row.created_at, analysis });
        } else {
          await this.store.remove(id, version);
        }
        sql.exec("DELETE FROM analysis_pending WHERE ticket = ?", row.ticket);
      } catch {
        sql.exec(
          "UPDATE analysis_pending SET due_at = ? WHERE ticket = ?",
          now() + RETRY_MS,
          row.ticket,
        );
        throw new Error("Could not store the video analysis");
      }
    });
    this.writer = write.catch(() => {});
    return write;
  }

  /** Work in bounded batches. A failed delivery has already scheduled a retry. */
  async drain(): Promise<void> {
    const rows = this.index.sql.exec<Pending>(
      "SELECT * FROM analysis_pending WHERE due_at <= ? ORDER BY due_at, ticket LIMIT ?",
      this.index.now(),
      REPLAY_LIMIT,
    );
    for (const row of rows) {
      try {
        await this.deliver(row.asset_id, row.version);
      } catch {
        // An unavailable database must not prevent the other library alarms.
        return;
      }
    }
  }

  async save(id: string, version: number, analysis: Analysis): Promise<boolean> {
    if (!this.recovery.save(id, version, analysis)) return false;
    await this.deliver(id, version);
    return true;
  }

  /** A purge must wait for its own deletions even when earlier retries are pending. */
  async finishPurge(ids: string[]): Promise<void> {
    if (!ids.length) return;
    const pending = this.index.sql.exec<Pending>(
      `SELECT p.* FROM analysis_pending p
       WHERE p.asset_id IN (SELECT value FROM json_each(?))
         AND NOT EXISTS (SELECT 1 FROM assets WHERE id = p.asset_id)`,
      JSON.stringify(ids),
    );
    for (const row of pending) await this.deliver(row.asset_id, row.version);
  }

  async get(id: string, version: number): Promise<Analysis | null> {
    await this.deliver(id, version);
    const result = await this.store.get(id, version);
    return this.index.get(id) ? result : null;
  }

  private files(filter: SegmentFilter, offset: number): FileRow[] {
    return this.index.sql.exec<FileRow>(
      `SELECT a.id AS assetId, a.current_version AS version, a.name,
              coalesce(p.name, a.project) AS projectName, a.search_text AS searchText,
              q.ticket AS pending
       FROM asset_analyses x
       JOIN assets a ON a.id = x.asset_id AND a.current_version = x.version
       LEFT JOIN projects p ON p.id = a.project_id
       LEFT JOIN analysis_pending q ON q.asset_id = x.asset_id AND q.version = x.version
       WHERE a.trashed_at IS NULL AND (? IS NULL OR a.id = ?)
         AND (? IS NULL OR a.project_id = ? OR a.project = ?)
       ORDER BY x.created_at DESC, x.asset_id LIMIT ? OFFSET ?`,
      filter.assetId ?? null,
      filter.assetId ?? null,
      filter.project ?? null,
      filter.project ?? null,
      filter.project ?? null,
      FILE_PAGE,
      offset,
    );
  }

  async search(filter: SegmentFilter): Promise<FoundSegment[]> {
    const results: FoundSegment[] = [];
    let skip = filter.offset;
    for (let offset = 0; results.length < filter.limit; offset += FILE_PAGE) {
      const files = this.files(filter, offset);
      if (!files.length) break;
      for (const file of files) {
        if (file.pending !== null) await this.deliver(file.assetId, file.version);
      }
      if (skip && files.length === FILE_PAGE) {
        const n = await this.store.count(filter, files);
        if (n <= skip) {
          skip -= n;
          continue;
        }
      }
      results.push(
        ...(await this.store.search(
          { ...filter, limit: filter.limit - results.length, offset: skip },
          files,
        )),
      );
      if (files.length < FILE_PAGE) break;
      skip = 0;
    }
    // The library can change during a remote read, even in a Durable Object.
    if (!results.length) return results;
    const visible = this.index.sql.exec<{ id: string; version: number }>(
      `SELECT DISTINCT a.id, a.current_version AS version FROM json_each(?) f JOIN assets a
       ON a.id = json_extract(f.value, '$[0]') AND a.current_version = json_extract(f.value, '$[1]')
       WHERE a.trashed_at IS NULL`,
      JSON.stringify(results.map((f) => [f.assetId, f.version])),
    );
    const versions = new Map(visible.map((row) => [row.id, row.version]));
    return results.filter((f) => versions.get(f.assetId) === f.version);
  }
}
