/**
 * The library's tables: assets with their stored objects, and queries over
 * them. Every method is synchronous on one account's own database, so a
 * sequence of calls cannot interleave with another request.
 *
 * One object is one version of one asset: `(binding, key)` is unique, so
 * indexing the same object again changes nothing except filling in metadata
 * that was unknown before. Known values are never overwritten.
 */

import { type SqlPort, type SqlRow, type SqlValue, v } from "../usage/sql-port.js";
import { assetConditions } from "./asset-filter.js";
import { migrateLibrary } from "./library-schema.js";
import type {
  Asset,
  AssetFilter,
  AssetPage,
  AssetSource,
  Color,
  MediaKind,
  ObjectRecord,
  ReviewState,
  StorageBinding,
} from "./library-types.js";
import { kindOf, searchable } from "./media-kind.js";

export const MAX_ASSET_PAGE = 100;
export const DEFAULT_ASSET_PAGE = 50;

export type RecordOutcome = "added" | "existing" | "size_changed" | "content_changed";
export interface RecordResult {
  outcome: RecordOutcome;
  assetId: string;
}

interface VersionRow extends SqlRow {
  asset_id: string;
  version: number;
  bytes: number;
  mime: string | null;
  etag: string | null;
  sha256: string | null;
  duration_s: number | null;
  job_id: string | null;
  command: string | null;
  provider: string | null;
  model: string | null;
  project: string | null;
  trace_id: string | null;
}

interface AssetRow extends VersionRow {
  id: string;
  name: string;
  kind: string;
  source: string;
  created_at: number;
  indexed_at: number;
  binding_id: string;
  object_key: string;
  missing_at: number | null;
  original_name: string | null;
  favorite: number;
  rating: number | null;
  color: string | null;
  review: string | null;
  folder_id: string | null;
  tags_json: string;
}

const SELECT_ASSET = `SELECT a.id, a.name, a.kind, a.source, a.created_at, a.indexed_at,
    a.original_name, a.favorite, a.rating, a.color, a.review, a.folder_id,
    (SELECT json_group_array(t.tag) FROM asset_tags t WHERE t.asset_id = a.id) AS tags_json, v.*
  FROM assets a JOIN asset_versions v ON v.asset_id = a.id AND v.version = a.current_version`;

function toAsset(row: AssetRow): Asset {
  return {
    id: row.id,
    name: row.name,
    originalName: row.original_name,
    favorite: row.favorite === 1,
    rating: row.rating,
    color: row.color as Color | null,
    review: row.review as ReviewState | null,
    tags: (JSON.parse(row.tags_json) as string[]).sort(),
    folderId: row.folder_id,
    kind: row.kind as MediaKind,
    source: row.source as AssetSource,
    createdAt: row.created_at,
    indexedAt: row.indexed_at,
    version: row.version,
    bindingId: row.binding_id,
    key: row.object_key,
    mime: row.mime,
    bytes: row.bytes,
    sha256: row.sha256,
    durationS: row.duration_s,
    missingAt: row.missing_at,
    jobId: row.job_id,
    command: row.command,
    provider: row.provider,
    model: row.model,
    project: row.project,
    traceId: row.trace_id,
  };
}

/** Columns a later sighting of the same object may fill in when they are still null. */
const FILLABLE = [
  "mime",
  "etag",
  "sha256",
  "duration_s",
  "job_id",
  "command",
  "provider",
  "model",
  "project",
  "trace_id",
] as const;

function fillValues(record: ObjectRecord): Record<(typeof FILLABLE)[number], SqlValue> {
  return {
    mime: v(record.mime),
    etag: v(record.etag),
    sha256: v(record.sha256),
    duration_s: v(record.durationS),
    job_id: v(record.jobId),
    command: v(record.command),
    provider: v(record.provider),
    model: v(record.model),
    project: v(record.project),
    trace_id: v(record.traceId),
  };
}

function searchText(
  name: string,
  values: Partial<Record<string, SqlValue>>,
  more: SqlValue[] = [],
): string {
  const words = [name, values.provider, values.model, values.command, values.project, ...more];
  return searchable(words.filter((w) => w !== null && w !== undefined).join(" "));
}

const CURSOR_RE = /^(\d{1,15})\.(med_[0-9a-f]{32})$/;

/** True for a cursor this index can continue from. */
export const isAssetCursor = (cursor: string): boolean => CURSOR_RE.test(cursor);

export class LibraryIndex {
  constructor(
    readonly sql: SqlPort,
    readonly now: () => number = Date.now,
  ) {
    migrateLibrary(sql);
  }

  /** Remember a bucket, so an asset can say which storage it needs after a switch. */
  saveBinding(binding: StorageBinding): void {
    this.sql.exec(
      `INSERT INTO bindings (id, endpoint, region, addressing, bucket, created_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      binding.id,
      binding.endpoint,
      binding.region,
      binding.addressing,
      binding.bucket,
      this.now(),
    );
  }

  private versionOf(bindingId: string, key: string): VersionRow | undefined {
    return this.sql.exec<VersionRow>(
      "SELECT * FROM asset_versions WHERE binding_id = ? AND object_key = ?",
      bindingId,
      key,
    )[0];
  }

  /** What `record` would do, without writing (a dry run). */
  preview(record: ObjectRecord): RecordOutcome {
    const known = this.versionOf(record.bindingId, record.key);
    if (!known) return "added";
    if (known.bytes !== record.bytes) return "size_changed";
    if (known.etag && record.etag && known.etag !== record.etag) return "content_changed";
    return "existing";
  }

  /** Index one stored object. A changed object under a known key is reported, never adopted. */
  record(record: ObjectRecord): RecordResult {
    const outcome = this.preview(record);
    const known = this.versionOf(record.bindingId, record.key);
    if (!known) return { outcome, assetId: this.insert(record) };
    if (outcome === "existing") this.fill(known, record);
    return { outcome, assetId: known.asset_id };
  }

  private insert(record: ObjectRecord): string {
    const id = `med_${crypto.randomUUID().replace(/-/g, "")}`;
    const at = this.now();
    const values = fillValues(record);
    this.sql.transaction(() => {
      this.sql.exec(
        `INSERT INTO assets (id, name, kind, source, provider, project, current_version,
           search_text, created_at, indexed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        id,
        record.name,
        kindOf(record.mime ?? null, record.name),
        record.source,
        values.provider,
        values.project,
        searchText(record.name, values),
        record.storedAt,
        at,
        at,
      );
      this.sql.exec(
        `INSERT INTO asset_versions (asset_id, version, binding_id, object_key, bytes, stored_at,
           ${FILLABLE.join(", ")})
         VALUES (?, 1, ?, ?, ?, ?, ${FILLABLE.map(() => "?").join(", ")})`,
        id,
        record.bindingId,
        record.key,
        record.bytes,
        record.storedAt,
        ...FILLABLE.map((column) => values[column]),
      );
    });
    return id;
  }

  private fill(known: VersionRow, record: ObjectRecord): void {
    const offered = fillValues(record);
    const news = FILLABLE.filter((c) => known[c] === null && offered[c] !== null);
    this.sql.exec(
      "UPDATE asset_versions SET missing_at = NULL WHERE asset_id = ? AND version = ? AND missing_at IS NOT NULL",
      known.asset_id,
      known.version,
    );
    if (news.length === 0) return;
    const merged = Object.fromEntries(FILLABLE.map((c) => [c, known[c] ?? offered[c]])) as Record<
      string,
      SqlValue
    >;
    this.sql.transaction(() => {
      this.sql.exec(
        `UPDATE asset_versions SET ${news.map((c) => `${c} = ?`).join(", ")} WHERE asset_id = ? AND version = ?`,
        ...news.map((c) => offered[c]),
        known.asset_id,
        known.version,
      );
      const asset = this.sql.exec<{ name: string }>(
        "SELECT ifnull(original_name, name) AS name FROM assets WHERE id = ? AND current_version = ?",
        known.asset_id,
        known.version,
      )[0];
      if (!asset) return;
      this.sql.exec(
        "UPDATE assets SET kind = ?, provider = ?, project = ?, updated_at = ? WHERE id = ?",
        kindOf(merged.mime as string | null, asset.name),
        merged.provider ?? null,
        merged.project ?? null,
        this.now(),
        known.asset_id,
      );
      this.refreshSearch(known.asset_id);
    });
  }

  /** Rebuild what a search finds an asset by, after its name, tags or details changed. */
  refreshSearch(id: string): void {
    const row = this.sql.exec<AssetRow>(`${SELECT_ASSET} WHERE a.id = ?`, id)[0];
    if (!row) return;
    const tags = JSON.parse(row.tags_json) as string[];
    this.sql.exec(
      "UPDATE assets SET search_text = ? WHERE id = ?",
      searchText(row.name, row, [row.original_name, ...tags]),
      id,
    );
  }

  get(id: string): Asset | null {
    const row = this.sql.exec<AssetRow>(
      `${SELECT_ASSET} WHERE a.id = ? AND a.trashed_at IS NULL`,
      id,
    )[0];
    return row ? toAsset(row) : null;
  }

  /** The file added under this name and with this content that is already stored in this bucket, if any. */
  findSame(bindingId: string, name: string, bytes: number, sha256: string): string | null {
    const row = this.sql.exec<{ id: string }>(
      `SELECT a.id FROM asset_versions v JOIN assets a ON a.id = v.asset_id AND a.current_version = v.version
       WHERE v.sha256 = ? AND v.binding_id = ? AND v.bytes = ? AND v.missing_at IS NULL
         AND ifnull(a.original_name, a.name) = ? AND a.trashed_at IS NULL ORDER BY a.created_at, a.id LIMIT 1`,
      sha256,
      bindingId,
      bytes,
      name,
    )[0];
    return row?.id ?? null;
  }

  /** Note that the current object of an asset was found (or found gone). */
  markMissing(id: string, missing: boolean): void {
    this.sql.exec(
      `UPDATE asset_versions SET missing_at = ?
       WHERE asset_id = ? AND version = (SELECT current_version FROM assets WHERE id = ?)
         AND missing_at IS ${missing ? "NULL" : "NOT NULL"}`,
      missing ? this.now() : null,
      id,
      id,
    );
  }

  /** Newest first; stable while new assets arrive, because the cursor is a position, not an offset. */
  list(
    filter: AssetFilter = {},
    cursor: string | null = null,
    limit = DEFAULT_ASSET_PAGE,
  ): AssetPage {
    const { where, params } = assetConditions(filter);
    const position = cursor === null ? null : CURSOR_RE.exec(cursor);
    if (position) {
      where.push("(a.created_at, a.id) < (?, ?)");
      params.push(Number(position[1]), position[2] as string);
    }
    const size = Math.min(Math.max(Math.floor(limit), 1), MAX_ASSET_PAGE);
    const rows = this.sql.exec<AssetRow>(
      `${SELECT_ASSET} WHERE ${where.join(" AND ")} ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
      ...params,
      size + 1,
    );
    const assets = rows.slice(0, size).map(toAsset);
    const last = assets.at(-1);
    return {
      assets,
      nextCursor: rows.length > size && last ? `${last.createdAt}.${last.id}` : null,
    };
  }

  countBySource(): Record<AssetSource, number> {
    const counts: Record<AssetSource, number> = { generated: 0, synced: 0, uploaded: 0 };
    for (const row of this.sql.exec<{ source: AssetSource; n: number }>(
      "SELECT source, count(*) AS n FROM assets WHERE trashed_at IS NULL GROUP BY source",
    )) {
      counts[row.source] = Number(row.n);
    }
    return counts;
  }
}
