/** Decision history is independent of the replaceable analysis on the same version. */

import type { QaRun } from "../../../src/video-qa/types.js";
import type { SqlPort } from "../usage/sql-port.js";
import type { LibraryIndex } from "./library-index.js";
import { QaDelivery, type QaKey } from "./qa-delivery.js";

export interface QaMatch {
  action?: string;
  preset?: string;
}

export interface QaFilter extends QaMatch {
  project?: string;
  limit: number;
  offset: number;
}

export interface FoundQa {
  assetId: string;
  version: number;
  name: string;
  project: string | null;
  run: QaRun;
}

const VISIBLE = `JOIN assets a ON a.id = q.asset_id
  JOIN asset_versions v ON v.asset_id = q.asset_id AND v.version = q.version
  LEFT JOIN projects p ON p.id = a.project_id
  WHERE a.trashed_at IS NULL AND a.kind = 'video' AND (v.sha256 IS NULL OR v.sha256 = q.sha256)`;

/** Called in the same transaction as a save or restore. Only new keys enter the outbox. */
export function insertQa(
  sql: SqlPort,
  id: string,
  version: number,
  run: QaRun,
  includeTrashed = false,
) {
  const video = sql.exec(
    `SELECT 1 FROM assets a JOIN asset_versions v ON v.asset_id = a.id
     WHERE a.id = ? AND v.version = ? AND a.kind = 'video' AND (a.trashed_at IS NULL OR ?)
       AND (v.sha256 IS NULL OR v.sha256 = ?)`,
    id,
    version,
    Number(includeTrashed),
    run.sha256,
  );
  if (!video.length) return false;
  const added = sql.exec(
    `INSERT INTO asset_qa_runs (asset_id, version, run_key, sha256, action, preset, created_at, run_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING run_key`,
    id,
    version,
    run.key,
    run.sha256,
    run.action?.trim().toLowerCase() ?? "",
    run.preset,
    Date.parse(run.created_at),
    JSON.stringify(run),
  );
  if (added.length) {
    sql.exec(
      `INSERT OR REPLACE INTO qa_pending (asset_id, version, run_key)
       SELECT ?, ?, ? FROM library_meta WHERE key = 'd1_video_qa'`,
      id,
      version,
      run.key,
    );
  }
  return true;
}

export class QaStore {
  readonly hosted?: QaDelivery;

  constructor(
    private readonly index: LibraryIndex,
    account: string,
    db?: D1Database,
  ) {
    if (db) this.hosted = new QaDelivery(index, db, account);
  }

  async save(id: string, version: number, run: QaRun, includeTrashed = false): Promise<boolean> {
    const { sql } = this.index;
    if (!sql.transaction(() => insertQa(sql, id, version, run, includeTrashed))) return false;
    // A retry of a previous request also waits for an outstanding D1 commit.
    await this.hosted?.deliver([{ asset_id: id, version, run_key: run.key }]);
    return true;
  }

  async runs(
    id: string,
    version: number,
    limit: number,
    key?: string,
    match: QaMatch = {},
  ): Promise<QaRun[]> {
    const action = match.action?.trim().toLowerCase() ?? null;
    const keys = this.index.sql.exec<QaKey>(
      `SELECT q.asset_id, q.version, q.run_key FROM asset_qa_runs q ${VISIBLE}
       AND q.asset_id = ? AND q.version = ? ${key ? "AND q.run_key = ?" : ""}
       AND (? IS NULL OR q.action = ?) AND (? IS NULL OR q.preset = ?)
       ORDER BY q.created_at DESC, q.run_key LIMIT ?`,
      id,
      version,
      ...(key ? [key] : []),
      action,
      action,
      match.preset ?? null,
      match.preset ?? null,
      limit,
    );
    return (await this.read(keys, false)).map((row) => row.run);
  }

  /** Select one latest matching assessment per current video before pagination. */
  async query(filter: QaFilter): Promise<FoundQa[]> {
    const action = filter.action?.trim().toLowerCase() ?? null;
    const { project = null, preset = null, limit, offset } = filter;
    const keys = this.index.sql.exec<QaKey>(
      `SELECT asset_id, version, run_key FROM (
         SELECT q.asset_id, q.version, q.run_key, q.created_at,
           row_number() OVER (PARTITION BY q.asset_id, q.version
             ORDER BY q.created_at DESC, q.run_key) AS rank
         FROM asset_qa_runs q ${VISIBLE} AND q.version = a.current_version
           AND (? IS NULL OR q.action = ?) AND (? IS NULL OR q.preset = ?)
           AND (? IS NULL OR a.project_id = ? OR a.project = ? OR p.name = ?)
       ) WHERE rank = 1 ORDER BY created_at DESC, asset_id, run_key LIMIT ? OFFSET ?`,
      action,
      action,
      preset,
      preset,
      project,
      project,
      project,
      project,
      limit,
      offset,
    );
    return this.read(keys, true);
  }

  private async read(keys: QaKey[], current: boolean): Promise<FoundQa[]> {
    if (!keys.length) return [];
    const hosted = await this.hosted?.read(keys);
    // Check visibility again after the network wait, taking payloads only from the bound store.
    const rows = this.index.sql.exec<{
      position: number;
      assetId: string;
      version: number;
      name: string;
      project: string | null;
      run_json: string | null;
    }>(
      `SELECT f.key AS position, q.asset_id AS assetId, q.version,
         a.name, coalesce(p.name, a.project) AS project, ${hosted ? "NULL" : "q.run_json"} AS run_json
       FROM json_each(?) f CROSS JOIN asset_qa_runs q ${VISIBLE}
       AND q.asset_id = f.value ->> 'asset_id' AND q.version = f.value ->> 'version'
       AND q.run_key = f.value ->> 'run_key' AND (? = 0 OR q.version = a.current_version)
       ORDER BY f.key`,
      JSON.stringify(keys),
      Number(current),
    );
    return rows.map(({ position, run_json, ...file }) => {
      const json = hosted ? hosted.get(position) : run_json;
      if (!json) throw new Error("Video QA unavailable");
      return { ...file, run: JSON.parse(json) };
    });
  }
}
