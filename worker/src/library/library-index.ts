/**
 * The library's tables: assets with their stored objects, and queries over
 * them. Every method is synchronous on one account's own database, so a
 * sequence of calls cannot interleave with another request.
 *
 * One object is one version of one asset: `(binding, key)` is unique, so
 * indexing the same object again changes nothing except filling in metadata
 * that was unknown before. Known values are never overwritten.
 */

import { type MediaReference, handleOf } from "../../../src/media-library/media-reference.js";
import { type SqlPort, type SqlValue, v } from "../usage/sql-port.js";
import type { Description } from "./ai-types.js";
import { assetConditions } from "./asset-filter.js";
import {
  ASSET_COLUMNS,
  type AssetRow,
  FROM_ASSETS,
  SELECT_ASSET,
  type VersionRow,
  toAsset,
} from "./asset-row.js";
import { migrateLibrary } from "./library-schema.js";
import type {
  Asset,
  AssetFilter,
  AssetPage,
  AssetSource,
  ObjectRecord,
  ReferenceMatch,
  StorageBinding,
  UseKind,
} from "./library-types.js";
import { kindOf, searchable } from "./media-kind.js";
import { ProjectStore } from "./project-store.js";

export const MAX_ASSET_PAGE = 100;
export const DEFAULT_ASSET_PAGE = 50;

export type RecordOutcome = "added" | "existing" | "size_changed" | "content_changed";
export interface RecordResult {
  outcome: RecordOutcome;
  assetId: string;
  version: number;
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
  "cost_usd",
  "cost_estimated",
  "run_id",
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
    cost_usd: v(record.costUsd),
    cost_estimated: v(record.costEstimated),
    run_id: v(record.runId),
  };
}

function searchText(
  name: string,
  values: Partial<Record<string, SqlValue>>,
  more: SqlValue[] = [],
): string {
  const words = [name, values.provider, values.model, values.command, ...more];
  return searchable(words.filter((w) => w !== null && w !== undefined).join(" "));
}

/** `<time>.<id>`: the last file of a page. */
export const CURSOR_RE = /^(\d{1,15})\.(med_[0-9a-f]{32})$/;

/** True for a cursor this index can continue from. */
export const isAssetCursor = (cursor: string): boolean => CURSOR_RE.test(cursor);

export class LibraryIndex {
  readonly projects: ProjectStore;

  constructor(
    readonly sql: SqlPort,
    readonly now: () => number = Date.now,
  ) {
    migrateLibrary(sql);
    this.projects = new ProjectStore(sql, now);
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

  /** Whether the object at this place was deleted for good: a scan never adds it again. */
  isPurged(bindingId: string, key: string): boolean {
    const query = "SELECT 1 FROM purged_objects WHERE binding_id = ? AND object_key = ?";
    return !this.versionOf(bindingId, key) && this.sql.exec(query, bindingId, key).length > 0;
  }

  /** What `record` would do, without writing (a dry run). */
  preview(record: ObjectRecord): RecordOutcome {
    const known = this.versionOf(record.bindingId, record.key);
    if (!known) return "added";
    if (known.bytes !== record.bytes) return "size_changed";
    if (known.etag && record.etag && known.etag !== record.etag) return "content_changed";
    return "existing";
  }

  /**
   * Index one stored object. A changed object under a known key is reported, never adopted.
   * A new object becomes a file of its own, or the next version of the file `versionOf`.
   */
  record(record: ObjectRecord, versionOf: string | null = null): RecordResult {
    const outcome = this.preview(record);
    const known = this.versionOf(record.bindingId, record.key);
    if (!known) {
      if (versionOf === null) return { outcome, assetId: this.insert(record), version: 1 };
      return { outcome, assetId: versionOf, version: this.addVersion(versionOf, record) };
    }
    if (outcome === "existing") this.fill(known, record);
    return { outcome, assetId: known.asset_id, version: known.version };
  }

  private insert(record: ObjectRecord): string {
    const id = `med_${crypto.randomUUID().replace(/-/g, "")}`;
    const at = this.now();
    const values = fillValues(record);
    this.sql.transaction(() => {
      this.sql.exec(
        `INSERT INTO assets (id, name, kind, source, provider, project, project_id,
           current_version, search_text, created_at, indexed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        id,
        record.name,
        kindOf(record.mime ?? null, record.name),
        record.source,
        values.provider,
        values.project,
        this.projects.forLabel(record.project),
        searchText(record.name, values),
        record.storedAt,
        at,
        at,
      );
      this.insertVersion(id, 1, record);
    });
    return id;
  }

  private insertVersion(id: string, version: number, record: ObjectRecord): void {
    const values = fillValues(record);
    this.sql.exec(
      `INSERT INTO asset_versions (asset_id, version, binding_id, object_key, bytes, stored_at,
         ${FILLABLE.join(", ")})
       VALUES (?, ?, ?, ?, ?, ?, ${FILLABLE.map(() => "?").join(", ")})`,
      id,
      version,
      record.bindingId,
      record.key,
      record.bytes,
      record.storedAt,
      ...FILLABLE.map((column) => values[column]),
    );
  }

  /** The new version is what the file shows from now on; pinned references keep theirs. */
  private addVersion(id: string, record: ObjectRecord): number {
    const last = this.sql.exec<{ n: number }>(
      "SELECT max(version) AS n FROM asset_versions WHERE asset_id = ?",
      id,
    )[0];
    const version = Number(last?.n ?? 0) + 1;
    this.sql.transaction(() => {
      this.insertVersion(id, version, record);
      this.setCurrent(id, version);
    });
    return version;
  }

  /** Make a version the one the file shows; false when the file has no such version. */
  setCurrent(id: string, version: number): boolean {
    const row = this.sql.exec<{ provider: string | null }>(
      "SELECT provider FROM asset_versions WHERE asset_id = ? AND version = ?",
      id,
      version,
    )[0];
    if (!row) return false;
    this.sql.exec(
      "UPDATE assets SET current_version = ?, provider = ?, updated_at = ? WHERE id = ?",
      version,
      row.provider,
      this.now(),
      id,
    );
    this.refreshSearch(id);
    return true;
  }

  /** Every version of a file, newest first; what people say about it is the same in all. */
  versions(id: string): Asset[] {
    return this.sql
      .exec<AssetRow>(
        `SELECT ${ASSET_COLUMNS} FROM assets a JOIN asset_versions v ON v.asset_id = a.id
         WHERE a.id = ? AND a.trashed_at IS NULL ORDER BY v.version DESC`,
        id,
      )
      .map(toAsset);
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
        // A project somebody chose stays.
        `UPDATE assets SET kind = ?, provider = ?, project = ?,
           project_id = ifnull(project_id, ?), updated_at = ? WHERE id = ?`,
        kindOf(merged.mime as string | null, asset.name),
        merged.provider ?? null,
        merged.project ?? null,
        news.includes("project") ? this.projects.forLabel(record.project) : null,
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
      searchText(row.name, row, [
        row.original_name,
        ...tags,
        row.description_json && (JSON.parse(row.description_json) as Description).text,
      ]),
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

  /** The file as this version of it was stored; what people say about it is always current. */
  getVersion(id: string, version: number): Asset | null {
    const row = this.sql.exec<AssetRow>(
      `SELECT ${ASSET_COLUMNS} FROM assets a JOIN asset_versions v ON v.asset_id = a.id
       WHERE a.id = ? AND v.version = ? AND a.trashed_at IS NULL`,
      id,
      version,
    )[0];
    return row ? toAsset(row) : null;
  }

  /** The file with this alias in this project. */
  aliased(projectId: string, alias: string): string | null {
    const row = this.sql.exec<{ id: string }>(
      "SELECT id FROM assets WHERE project_id = ? AND alias = ? AND trashed_at IS NULL",
      projectId,
      alias,
    )[0];
    return row?.id ?? null;
  }

  /** What each reference names. A project handle that two projects share names neither. */
  resolve(references: MediaReference[]): ReferenceMatch[] {
    const projects = references.some((r) => r.type === "alias") ? this.projects.list() : [];
    return references.map((reference): ReferenceMatch => {
      let id: string | null;
      if (reference.type === "asset") {
        id = reference.id;
      } else {
        const wanted = handleOf(reference.project);
        const named = projects.filter(
          (p) => p.id === reference.project || (wanted !== "" && handleOf(p.name) === wanted),
        );
        if (named.length > 1) return { problem: "ambiguous_reference" };
        id = named[0] ? this.aliased(named[0].id, reference.alias) : null;
      }
      const { version } = reference;
      const asset = id && (version === null ? this.get(id) : this.getVersion(id, version));
      return asset ? { asset } : { problem: "not_found" };
    });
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

  /** Note that an object of an asset (the current one unless `version` says) was found or found gone. */
  markMissing(id: string, missing: boolean, version?: number): void {
    this.sql.exec(
      `UPDATE asset_versions SET missing_at = ?
       WHERE asset_id = ?
         AND version = ifnull(?, (SELECT current_version FROM assets WHERE id = ?))
         AND missing_at IS ${missing ? "NULL" : "NOT NULL"}`,
      missing ? this.now() : null,
      id,
      version ?? null,
      id,
    );
  }

  /** Files that should be in a folder of a bucket, with keys after `after` up to `until` (null: all of them). */
  filesBetween(bindingId: string, prefix: string, after: string | null, until: string | null) {
    return this.sql
      .exec<{
        id: string;
        version: number;
        key: string;
        bytes: number;
        missing: number;
        touched: number;
      }>(
        `SELECT v.asset_id AS id, v.version, v.object_key AS key, v.bytes,
           v.missing_at IS NOT NULL AS missing, a.updated_at AS touched
         FROM asset_versions v JOIN assets a ON a.id = v.asset_id
         WHERE v.binding_id = ? AND v.object_key > ? AND v.object_key < ?
           AND v.object_key <= ifnull(?, v.object_key)`,
        bindingId,
        after ?? prefix,
        `${prefix}\u{10ffff}`,
        until,
      )
      .map((row) => ({ ...row, missing: row.missing === 1 }));
  }

  /** The account's own folders of a bucket that hold files, by the name of the account's folder. */
  foldersOf(bindingId: string, account: string): string[] {
    return this.sql
      .exec<{ folder: string }>(
        `SELECT DISTINCT substr(object_key, 1, instr(object_key, ?) + ?) AS folder
         FROM asset_versions WHERE binding_id = ? AND instr(object_key, ?) > 0 ORDER BY folder`,
        `/${account}/`,
        account.length,
        bindingId,
        `/${account}/`,
      )
      .map((row) => row.folder);
  }

  /** Somebody asked for the file: a use that is known from now on. */
  markUsed(id: string, kind: UseKind = "opened"): void {
    this.sql.exec(
      `INSERT INTO asset_uses (asset_id, kind, used_at) SELECT id, ?, ? FROM assets WHERE id = ?
       ON CONFLICT (asset_id, kind) DO UPDATE SET used_at = excluded.used_at`,
      kind,
      this.now(),
      id,
    );
  }

  count(filter: AssetFilter): number {
    return this.countAll([filter]);
  }

  /** How many files match every one of `filters`. */
  countAll(filters: AssetFilter[]): number {
    const conditions = filters.map(assetConditions);
    const where = conditions.flatMap((c) => c.where);
    const params = conditions.flatMap((c) => c.params);
    const row = this.sql.exec<{ n: number }>(
      `SELECT count(*) AS n ${FROM_ASSETS} WHERE ${where.join(" AND ")}`,
      ...params,
    )[0];
    return Number(row?.n ?? 0);
  }

  /** The files that match every filter, in list order, each with its current version. */
  members(
    filters: AssetFilter[],
    limit: number,
    offset = 0,
    id?: string,
  ): { id: string; version: number }[] {
    const conditions = filters.map(assetConditions);
    const where = conditions.flatMap((c) => c.where);
    const params = conditions.flatMap((c) => c.params);
    if (id !== undefined) {
      where.push("a.id = ?");
      params.push(id);
    }
    return this.sql
      .exec<{ id: string; version: number }>(
        `SELECT a.id, v.version ${FROM_ASSETS} WHERE ${where.join(" AND ")}
         ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?`,
        ...params,
        limit,
        offset,
      )
      .map((row) => ({ id: row.id, version: Number(row.version) }));
  }

  /** Whether a file matches every filter; never without a filter. */
  matches(filters: AssetFilter[], id: string): boolean {
    return filters.length > 0 && this.members(filters, 1, 0, id).length > 0;
  }

  /**
   * Newest first; stable while new assets arrive, because the cursor is a position, not an
   * offset. A file has to match every one of `filters`.
   */
  list(
    filters: AssetFilter | AssetFilter[] = {},
    cursor: string | null = null,
    limit = DEFAULT_ASSET_PAGE,
  ): AssetPage {
    const conditions = [filters].flat().map(assetConditions);
    const where = conditions.flatMap((c) => c.where);
    const params = conditions.flatMap((c) => c.params);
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
