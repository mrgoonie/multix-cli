/**
 * Restores of a backup: the merge itself, in one transaction, and afterwards
 * the check whether the bucket has every restored file. A file nobody has seen
 * in its bucket counts as missing until then, so no link to it is handed out.
 */

import type { SqlPort, SqlRow } from "../usage/sql-port.js";
import { type SnapshotPart, corrupt } from "./backup-format.js";
import {
  FILE_CHECKS,
  type FileCheck,
  type Restore,
  type RestoreRequest,
  type RestoredFile,
} from "./backup-types.js";
import { newId } from "./names.js";
import { SnapshotMerge } from "./snapshot-merge.js";
import type { SnapshotStore } from "./snapshot-store.js";

const RETRY_MS = 60_000;
const MAX_RETRY_MS = 3_600_000;
const KEPT_RESTORES = 20;

interface RestoreRow extends SqlRow {
  id: string;
  backup_id: string;
  binding_id: string;
  snapshot_at: number;
  schema_version: number;
  project_json: string;
  report_json: string;
  state: string;
  started_at: number;
  restored_at: number;
  finished_at: number | null;
  error: string | null;
}

const FILE_ORDER = "f.asset_id, f.version";

export class RestoreStore {
  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
    private readonly snapshots: SnapshotStore,
  ) {}

  /** Merge the parts staged under `id`: all of them, or none. */
  commit(id: string, request: RestoreRequest): Restore {
    const { sql } = this;
    const { connected } = request;
    return sql.transaction(() => {
      const merge = new SnapshotMerge(sql, {
        bindings: new Map(request.moved.map((from) => [from, connected.id])),
        connected: connected.id,
        now: this.now(),
      });
      for (let part = 1; part <= request.parts; part++) {
        const json = this.snapshots.part(id, part);
        if (json === null) throw corrupt(`part ${part} is not there`);
        merge.add(JSON.parse(json) as SnapshotPart);
      }
      const report = merge.finish();
      for (const [table, { in_backup: found }] of Object.entries(report.tables)) {
        const expected = request.counts[table] ?? 0;
        if (found !== expected) throw corrupt(`${found} of ${expected} rows of ${table}`);
      }
      this.snapshots.drop(id);
      const files = merge.files.length > 0;
      sql.exec(
        `INSERT INTO restores (id, backup_id, binding_id, snapshot_at, schema_version, project_json,
           report_json, state, started_at, restored_at, finished_at, due_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        request.backupId,
        connected.id,
        request.snapshotAt,
        request.schemaVersion,
        JSON.stringify(request.project),
        JSON.stringify(report),
        files ? "checking" : "done",
        request.startedAt,
        this.now(),
        files ? null : this.now(),
        files ? this.now() : null,
      );
      for (const { assetId, version } of merge.files) {
        sql.exec(
          "INSERT INTO restore_files (restore_id, asset_id, version, state) VALUES (?, ?, ?, 'waiting')",
          id,
          assetId,
          version,
        );
      }
      this.prune();
      return this.get(id) as Restore;
    });
  }

  static newId = (): string => newId("rst");

  private prune(): void {
    const old = "SELECT id FROM restores ORDER BY started_at DESC, rowid DESC LIMIT -1 OFFSET ?";
    this.sql.exec(`DELETE FROM restore_files WHERE restore_id IN (${old})`, KEPT_RESTORES);
    this.sql.exec(`DELETE FROM restores WHERE id IN (${old})`, KEPT_RESTORES);
  }

  private view(row: RestoreRow): Restore {
    const files = Object.fromEntries(FILE_CHECKS.map((state) => [state, 0])) as Record<
      FileCheck,
      number
    >;
    const counts = this.sql.exec<{ state: FileCheck; n: number }>(
      "SELECT state, count(*) AS n FROM restore_files WHERE restore_id = ? GROUP BY state",
      row.id,
    );
    for (const { state, n } of counts) files[state] = n;
    return {
      id: row.id,
      backupId: row.backup_id,
      bindingId: row.binding_id,
      snapshotAt: row.snapshot_at,
      schemaVersion: row.schema_version,
      project: JSON.parse(row.project_json),
      state: row.state as Restore["state"],
      report: JSON.parse(row.report_json),
      files,
      startedAt: row.started_at,
      restoredAt: row.restored_at,
      finishedAt: row.finished_at,
      error: row.error,
    };
  }

  get(id: string): Restore | null {
    const [row] = this.sql.exec<RestoreRow>("SELECT * FROM restores WHERE id = ?", id);
    return row ? this.view(row) : null;
  }

  list(): Restore[] {
    return this.sql
      .exec<RestoreRow>("SELECT * FROM restores ORDER BY started_at DESC, rowid DESC")
      .map((row) => this.view(row));
  }

  /** Files of a restore in one of these states, in a fixed order; continue after `after`. */
  files(
    id: string,
    states: FileCheck[],
    limit: number,
    after: { assetId: string; version: number } = { assetId: "", version: 0 },
  ): RestoredFile[] {
    return this.sql.exec<RestoredFile & SqlRow>(
      `SELECT v.asset_id AS assetId, v.version, a.name, v.object_key AS key, v.bytes, v.mime, v.etag, v.sha256
       FROM restore_files f JOIN restores r ON r.id = f.restore_id
       JOIN asset_versions v ON v.asset_id = f.asset_id AND v.version = f.version AND v.binding_id = r.binding_id
       JOIN assets a ON a.id = f.asset_id
       WHERE f.restore_id = ? AND f.state IN (${states.map(() => "?").join(", ")})
         AND (f.asset_id, f.version) > (?, ?) ORDER BY ${FILE_ORDER} LIMIT ?`,
      id,
      ...states,
      after.assetId,
      after.version,
      limit,
    );
  }

  /** Look up again what was not there. */
  recheck(id: string): Restore | null {
    this.sql.exec(
      "UPDATE restore_files SET state = 'waiting' WHERE restore_id = ? AND state IN ('missing', 'different')",
      id,
    );
    this.sql.exec(
      `UPDATE restores SET state = 'checking', finished_at = NULL, due_at = ?, attempts = 0, error = NULL
       WHERE id = ? AND EXISTS (SELECT 1 FROM restore_files WHERE restore_id = restores.id AND state = 'waiting')`,
      this.now(),
      id,
    );
    return this.get(id);
  }

  nextDue(): number | null {
    return (
      this.sql.exec<{ at: number | null }>("SELECT min(due_at) AS at FROM restores")[0]?.at ?? null
    );
  }

  due(): { id: string; bindingId: string } | null {
    const query =
      "SELECT id, binding_id AS bindingId FROM restores WHERE due_at <= ? ORDER BY due_at LIMIT 1";
    return this.sql.exec<{ id: string; bindingId: string }>(query, this.now())[0] ?? null;
  }

  checked(id: string, results: { file: RestoredFile; state: FileCheck }[]): void {
    this.sql.transaction(() => {
      for (const { file, state } of results) {
        const there = state === "ok" || state === "size_only";
        this.sql.exec(
          "UPDATE restore_files SET state = ? WHERE restore_id = ? AND asset_id = ? AND version = ?",
          state,
          id,
          file.assetId,
          file.version,
        );
        this.sql.exec(
          `UPDATE asset_versions SET missing_at = ${there ? "NULL" : "ifnull(missing_at, ?)"}
           WHERE asset_id = ? AND version = ?`,
          ...(there ? [] : [this.now()]),
          file.assetId,
          file.version,
        );
      }
      const more = this.files(id, ["waiting"], 1).length > 0;
      this.sql.exec(
        "UPDATE restores SET state = ?, finished_at = ?, due_at = ?, attempts = 0, error = NULL WHERE id = ?",
        more ? "checking" : "done",
        more ? null : this.now(),
        more ? this.now() : null,
        id,
      );
    });
  }

  retry(id: string, error: string): void {
    const query = "SELECT attempts FROM restores WHERE id = ?";
    const attempts = this.sql.exec<{ attempts: number }>(query, id)[0]?.attempts ?? 0;
    this.sql.exec(
      "UPDATE restores SET attempts = ?, due_at = ?, error = ? WHERE id = ?",
      attempts + 1,
      this.now() + Math.min(RETRY_MS * 2 ** attempts, MAX_RETRY_MS),
      error,
      id,
    );
  }
}
