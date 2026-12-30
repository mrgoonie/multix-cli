/**
 * Copies of the library's rows on their way into or out of a backup. A
 * snapshot is taken in one transaction, so it shows one moment however long
 * its upload takes; parts of a backup wait here until all of them are there
 * and checked, so a restore happens as a whole or not at all.
 */

import type { SqlPort, SqlRow, SqlValue } from "../usage/sql-port.js";
import type { SnapshotPart } from "./backup-format.js";
import type { LastBackup, StagedSnapshot } from "./backup-types.js";
import { SNAPSHOT_TABLES } from "./snapshot-tables.js";

/** Characters of JSON in a part: at most 1.2 MB of UTF-8, under the 2 MB a row can hold. */
const PART_CHARS = 400_000;
const ROWS_PER_READ = 500;
/** A stage nobody dropped is from a request that was cut off. */
const STALE_MS = 86_400_000;

const SCOPE = `WITH p(id) AS (SELECT id FROM projects WHERE id = ?),
  a(id) AS (SELECT id FROM assets WHERE project_id IN p),
  r(id) AS (SELECT ifnull(run_id, job_id) FROM asset_versions
            WHERE asset_id IN a AND ifnull(run_id, job_id) IS NOT NULL)`;

type Copied = Omit<StagedSnapshot, "pendingJobs" | "pendingUploads">;

export class SnapshotStore {
  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
  ) {}

  /** Copy the rows as they are now; null when the project does not exist. */
  stage(id: string, projectId: string | null): Copied | null {
    const { sql } = this;
    return sql.transaction(() => {
      this.sweep();
      const project = projectId
        ? sql.exec<{ id: string; name: string }>(
            "SELECT id, name FROM projects WHERE id = ?",
            projectId,
          )[0]
        : null;
      if (project === undefined) return null;
      const parts: StagedSnapshot["parts"] = [];
      const counts: Record<string, number> = {};
      for (const table of Object.keys(SNAPSHOT_TABLES)) {
        counts[table] = 0;
        for (const part of this.read(table, projectId)) {
          this.put(id, parts.length + 1, JSON.stringify(part));
          parts.push({ table, rows: part.rows.length });
          counts[table] += part.rows.length;
        }
      }
      return {
        parts,
        counts,
        project,
        storage: this.storage(projectId),
      };
    });
  }

  private *read(table: string, projectId: string | null): Generator<SnapshotPart> {
    const { columns, project } = SNAPSHOT_TABLES[table] as (typeof SNAPSHOT_TABLES)[string];
    const list = columns.map((name) => `t.${name}`).join(", ");
    const [scope, only, params] = projectId
      ? [SCOPE, `(${project})`, [projectId]]
      : ["", "1", [] as SqlValue[]];
    // A QA run can hold 256 KiB, a prompt recipe 64 KiB. Keep each SQLite read below a few MiB.
    const pageSize = table === "asset_qa_runs" || table === "prompts" ? 16 : ROWS_PER_READ;
    const query = `${scope} SELECT t.rowid AS row_id, ${list} FROM ${table} t
      WHERE ${only} AND t.rowid > ? ORDER BY t.rowid LIMIT ${pageSize}`;
    let rows: SnapshotPart["rows"] = [];
    let size = 0;
    for (let after = -1; ; ) {
      const page = this.sql.exec<SqlRow>(query, ...params, after);
      for (const row of page) {
        const values = columns.map((name) => row[name] ?? null);
        const length = JSON.stringify(values).length;
        if (rows.length > 0 && size + length > PART_CHARS) {
          yield { table, columns: [...columns], rows };
          rows = [];
          size = 0;
        }
        rows.push(values);
        size += length;
      }
      const last = page.at(-1);
      if (!last || page.length < pageSize) break;
      after = Number(last.row_id);
    }
    if (rows.length > 0) yield { table, columns: [...columns], rows };
  }

  private storage(projectId: string | null): StagedSnapshot["storage"] {
    return this.sql.exec<SqlRow & StagedSnapshot["storage"][number]>(
      `${projectId ? SCOPE : ""} SELECT b.id, b.endpoint, b.region, b.addressing, b.bucket,
         count(*) AS files, sum(v.bytes) AS bytes
       FROM asset_versions v JOIN bindings b ON b.id = v.binding_id
       ${projectId ? "WHERE v.asset_id IN a" : ""} GROUP BY b.id ORDER BY b.created_at, b.id`,
      ...(projectId ? [projectId] : []),
    );
  }

  put(id: string, part: number, json: string): void {
    this.sql.exec(
      "INSERT OR REPLACE INTO backup_parts (stage_id, part, json, created_at) VALUES (?, ?, ?, ?)",
      id,
      part,
      json,
      this.now(),
    );
  }

  part(id: string, part: number): string | null {
    const query = "SELECT json FROM backup_parts WHERE stage_id = ? AND part = ?";
    return this.sql.exec<{ json: string }>(query, id, part)[0]?.json ?? null;
  }

  drop(id: string): void {
    this.sql.exec("DELETE FROM backup_parts WHERE stage_id = ?", id);
  }

  private sweep(): void {
    this.sql.exec("DELETE FROM backup_parts WHERE created_at < ?", this.now() - STALE_MS);
  }

  /** The encrypted recovery key, or null. Kept with the account's library, never in a backup. */
  recoveryKey(): string | null {
    return this.meta("recovery_key");
  }

  /** False when there is one already and it may not be replaced. */
  saveRecoveryKey(sealed: string, replace: boolean): boolean {
    if (!replace && this.recoveryKey() !== null) return false;
    this.setMeta("recovery_key", sealed);
    return true;
  }

  lastBackup(): LastBackup | null {
    return JSON.parse(this.meta("last_backup") ?? "null") as LastBackup | null;
  }

  noteBackup(backup: LastBackup): void {
    this.setMeta("last_backup", JSON.stringify(backup));
  }

  /** The newest backup is gone, so its age says nothing any more. */
  forgetBackup(id: string): void {
    if (this.lastBackup()?.id === id) {
      this.sql.exec("DELETE FROM library_meta WHERE key = 'last_backup'");
    }
  }

  private meta(key: string): string | null {
    const query = "SELECT value FROM library_meta WHERE key = ?";
    return this.sql.exec<{ value: string }>(query, key)[0]?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec("INSERT OR REPLACE INTO library_meta (key, value) VALUES (?, ?)", key, value);
  }
}
