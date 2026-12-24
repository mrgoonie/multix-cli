/**
 * Files in the trash. Putting one there only sets a mark: its id, versions,
 * details and stored objects stay, so restoring it brings back the same file.
 * Everything that lists, opens or uses files leaves marked ones out.
 */

import { ASSET_COLUMNS, type AssetRow, FROM_ASSETS, SELECT_ASSET, toAsset } from "./asset-row.js";
import type { ReferenceFinder } from "./file-references.js";
import { CURSOR_RE, type LibraryIndex } from "./library-index.js";
import type { Asset } from "./library-types.js";
import type { PolicyStore } from "./policy-store.js";
import {
  MAX_MISSING_LISTED,
  type RestoreResult,
  type TrashPage,
  type TrashReason,
  type TrashResult,
  type TrashedFile,
  daysToMs,
} from "./trash-types.js";

type TrashRow = AssetRow & { trashed_at: number; trash_reason: string | null };

/** A deletion that says nothing for this long was cut off, so its file can be restored. */
const PURGE_STALE_MS = 10 * 60_000;

const SELECT_TRASHED = `SELECT a.trashed_at, a.trash_reason, ${ASSET_COLUMNS} ${FROM_ASSETS}`;

export class TrashStore {
  constructor(
    private readonly index: LibraryIndex,
    private readonly policies: PolicyStore,
    private readonly references: ReferenceFinder,
  ) {}

  private get sql() {
    return this.index.sql;
  }

  /** `dryRun`: only say what would go, and what has to do with it. */
  add(ids: string[], dryRun: boolean): TrashResult[] {
    return this.sql.transaction(() =>
      ids.map((id): TrashResult => {
        const asset = this.index.get(id);
        if (!asset) return { id, asset, references: null, problem: "not_found" };
        const references = this.references.of(id, null);
        if (!dryRun) this.mark(id, "user");
        return { id, asset, references, problem: null };
      }),
    );
  }

  mark(id: string, reason: TrashReason): void {
    this.sql.exec(
      "UPDATE assets SET trashed_at = ?, trash_reason = ?, updated_at = ? WHERE id = ? AND trashed_at IS NULL",
      this.index.now(),
      reason,
      this.index.now(),
      id,
    );
  }

  get(id: string): TrashedFile | null {
    const row = this.sql.exec<TrashRow>(
      `${SELECT_TRASHED} WHERE a.id = ? AND a.trashed_at IS NOT NULL`,
      id,
    )[0];
    return row ? this.toFile(row) : null;
  }

  private toFile(row: TrashRow): TrashedFile {
    const sum = this.sql.exec<{ n: number; bytes: number }>(
      "SELECT count(*) AS n, sum(bytes) AS bytes FROM asset_versions WHERE asset_id = ?",
      row.id,
    )[0];
    const { trashDays } = this.policies.of(row.project_id);
    return {
      asset: toAsset(row),
      trashedAt: row.trashed_at,
      keptUntil: row.trashed_at + daysToMs(trashDays),
      reason: (row.trash_reason ?? "user") as TrashReason,
      bytes: Number(sum?.bytes ?? 0),
      versions: Number(sum?.n ?? 0),
      purgeFailed: this.purgeState(row.id) === "failed",
    };
  }

  /** Whether a file is being deleted for good now, or an earlier try did not finish. */
  purgeState(id: string): "running" | "failed" | null {
    const row = this.sql.exec<{ state: string; started_at: number }>(
      `SELECT state, started_at FROM purged_objects WHERE asset_id = ? AND state <> 'done'
       ORDER BY started_at DESC, state LIMIT 1`,
      id,
    )[0];
    if (!row) return null;
    const running = row.state === "deleting" && row.started_at > this.index.now() - PURGE_STALE_MS;
    return running ? "running" : "failed";
  }

  /** Newest first. */
  list(cursor: string | null, limit: number): TrashPage {
    const position = cursor === null ? null : CURSOR_RE.exec(cursor);
    const rows = this.sql.exec<TrashRow>(
      `${SELECT_TRASHED} WHERE a.trashed_at IS NOT NULL
         ${position ? "AND (a.trashed_at, a.id) < (?, ?)" : ""}
       ORDER BY a.trashed_at DESC, a.id DESC LIMIT ?`,
      ...(position ? [Number(position[1]), position[2] as string] : []),
      limit + 1,
    );
    const last = rows[limit - 1];
    return {
      files: rows.slice(0, limit).map((row) => this.toFile(row)),
      nextCursor: rows.length > limit && last ? `${last.trashed_at}.${last.id}` : null,
    };
  }

  /** The same file comes back, with everything that was said about it. */
  restore(ids: string[]): RestoreResult[] {
    return this.sql.transaction(() =>
      ids.map((id): RestoreResult => {
        const file = this.get(id);
        if (!file) return { id, asset: null, aliasDropped: false, problem: "not_in_trash" };
        if (this.purgeState(id) === "running") {
          return { id, asset: null, aliasDropped: false, problem: "purge_running" };
        }
        const { alias, projectId } = file.asset;
        const aliasDropped = Boolean(alias && projectId && this.index.aliased(projectId, alias));
        this.sql.exec("DELETE FROM purged_objects WHERE asset_id = ? AND state <> 'done'", id);
        this.sql.exec(
          `UPDATE assets SET trashed_at = NULL, trash_reason = NULL, updated_at = ?,
             alias = CASE WHEN ? THEN NULL ELSE alias END WHERE id = ?`,
          this.index.now(),
          aliasDropped ? 1 : 0,
          id,
        );
        return { id, asset: this.index.get(id), aliasDropped, problem: null };
      }),
    );
  }

  totals(): { files: number; bytes: number } {
    const row = this.sql.exec<{ files: number; bytes: number | null }>(
      `SELECT count(DISTINCT a.id) AS files, sum(v.bytes) AS bytes FROM assets a
       JOIN asset_versions v ON v.asset_id = a.id WHERE a.trashed_at IS NOT NULL`,
    )[0];
    return { files: Number(row?.files ?? 0), bytes: Number(row?.bytes ?? 0) };
  }

  /** Files whose current version the bucket no longer has, as far as is known. */
  missing(): { total: number; files: Asset[] } {
    const where = "WHERE a.trashed_at IS NULL AND v.missing_at IS NOT NULL";
    const total = this.sql.exec<{ n: number }>(`SELECT count(*) AS n ${FROM_ASSETS} ${where}`)[0];
    return {
      total: Number(total?.n ?? 0),
      files: this.sql
        .exec<AssetRow>(
          `${SELECT_ASSET} ${where} ORDER BY v.missing_at DESC, a.id LIMIT ?`,
          MAX_MISSING_LISTED,
        )
        .map(toAsset),
    };
  }
}
