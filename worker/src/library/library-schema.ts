/**
 * Library schema, applied in order on first use of an account's database.
 * Migrations are forward-only and additive, so a server rolled back to an
 * older version still reads the tables it knows. `library_meta` records how
 * many have run (Durable Object SQLite has no `PRAGMA user_version`).
 *
 * An asset is the thing people name and organise; each of its versions is one
 * immutable stored object. Later features add to these tables by asset id:
 * `trashed_at` is reserved for the trash, new versions are rows of
 * `asset_versions`, and tags and lineage edges have their own tables keyed by
 * asset id (and version). None of them moves an object.
 */

import type { SqlPort } from "../usage/sql-port.js";
import { LIBRARY_SNAPSHOT_FORMAT } from "./library-types.js";

const MIGRATIONS: readonly string[][] = [
  [
    `CREATE TABLE bindings (
      id TEXT PRIMARY KEY,
      endpoint TEXT NOT NULL,
      region TEXT NOT NULL,
      addressing TEXT NOT NULL,
      bucket TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE assets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      source TEXT NOT NULL,
      provider TEXT,
      project TEXT,
      current_version INTEGER NOT NULL,
      search_text TEXT NOT NULL,
      folder_id TEXT,
      created_at INTEGER NOT NULL,
      indexed_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      trashed_at INTEGER
    )`,
    "CREATE INDEX assets_created ON assets (created_at, id) WHERE trashed_at IS NULL",
    "CREATE INDEX assets_kind ON assets (kind, created_at, id) WHERE trashed_at IS NULL",
    "CREATE INDEX assets_source ON assets (source, created_at, id) WHERE trashed_at IS NULL",
    "CREATE INDEX assets_provider ON assets (provider, created_at, id) WHERE trashed_at IS NULL",
    "CREATE INDEX assets_project ON assets (project, created_at, id) WHERE trashed_at IS NULL",
    `CREATE TABLE asset_versions (
      asset_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      binding_id TEXT NOT NULL,
      object_key TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      mime TEXT,
      etag TEXT,
      sha256 TEXT,
      duration_s REAL,
      job_id TEXT,
      command TEXT,
      provider TEXT,
      model TEXT,
      project TEXT,
      trace_id TEXT,
      stored_at INTEGER NOT NULL,
      missing_at INTEGER,
      PRIMARY KEY (asset_id, version)
    )`,
    "CREATE UNIQUE INDEX asset_versions_object ON asset_versions (binding_id, object_key)",
    "CREATE INDEX asset_versions_job ON asset_versions (job_id)",
    "CREATE INDEX asset_versions_sha256 ON asset_versions (sha256)",
    // One row per job with outputs to look for: what the scan needs, and nothing secret.
    `CREATE TABLE captures (
      job_id TEXT PRIMARY KEY,
      binding_id TEXT,
      key_prefix TEXT,
      state TEXT NOT NULL,
      due_at INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      job_status TEXT,
      command TEXT,
      provider TEXT,
      model TEXT,
      project TEXT,
      trace_id TEXT,
      files_json TEXT,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    "CREATE INDEX captures_due ON captures (due_at) WHERE due_at IS NOT NULL",
    "CREATE INDEX captures_updated ON captures (updated_at)",
    `CREATE TABLE skipped_files (
      job_id TEXT NOT NULL,
      name TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      reason TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (job_id, name)
    )`,
    "CREATE INDEX skipped_files_created ON skipped_files (created_at)",
    `CREATE TABLE backfills (
      id TEXT PRIMARY KEY,
      binding_id TEXT NOT NULL,
      dry_run INTEGER NOT NULL,
      state TEXT NOT NULL,
      prefixes_json TEXT NOT NULL,
      prefix_index INTEGER NOT NULL DEFAULT 0,
      last_key TEXT,
      scanned INTEGER NOT NULL DEFAULT 0,
      added INTEGER NOT NULL DEFAULT 0,
      existing INTEGER NOT NULL DEFAULT 0,
      excluded INTEGER NOT NULL DEFAULT 0,
      conflicts INTEGER NOT NULL DEFAULT 0,
      conflicts_json TEXT NOT NULL DEFAULT '[]',
      attempts INTEGER NOT NULL DEFAULT 0,
      due_at INTEGER,
      error TEXT,
      started_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    "CREATE INDEX backfills_started ON backfills (started_at)",
  ],
  [
    // Never holds a link: links are signed on request.
    `CREATE TABLE uploads (
      id TEXT PRIMARY KEY,
      binding_id TEXT NOT NULL,
      object_key TEXT NOT NULL,
      state TEXT NOT NULL,
      name TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      mime TEXT NOT NULL,
      sha256 TEXT,
      duration_s REAL,
      source TEXT NOT NULL,
      command TEXT,
      provider TEXT,
      model TEXT,
      project TEXT,
      asset_id TEXT,
      error TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      due_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    "CREATE INDEX uploads_state ON uploads (state, sha256)",
    "CREATE INDEX uploads_due ON uploads (due_at) WHERE due_at IS NOT NULL",
    "CREATE INDEX uploads_updated ON uploads (updated_at)",
  ],
  [
    // What people say about a file. `name` is what they call it; the object keeps its key.
    "ALTER TABLE assets ADD COLUMN original_name TEXT",
    "ALTER TABLE assets ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE assets ADD COLUMN rating INTEGER",
    "ALTER TABLE assets ADD COLUMN color TEXT",
    "ALTER TABLE assets ADD COLUMN review TEXT",
    "CREATE INDEX assets_folder ON assets (folder_id, created_at, id) WHERE trashed_at IS NULL",
    "CREATE INDEX assets_favorite ON assets (created_at, id) WHERE trashed_at IS NULL AND favorite = 1",
    "CREATE INDEX assets_review ON assets (review, created_at, id) WHERE trashed_at IS NULL",
    `CREATE TABLE asset_tags (
      asset_id TEXT NOT NULL,
      tag TEXT NOT NULL,
      PRIMARY KEY (asset_id, tag)
    )`,
    "CREATE INDEX asset_tags_tag ON asset_tags (tag, asset_id)",
    // Folders exist only here: moving a file between them moves no object.
    `CREATE TABLE folders (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    "CREATE UNIQUE INDEX folders_name ON folders (ifnull(parent_id, ''), name_key)",
  ],
];

export const LIBRARY_SCHEMA_VERSION = MIGRATIONS.length;

/** Bring the database up to the latest schema, or to `target`; a no-op once it is there. */
export function migrateLibrary(sql: SqlPort, target = MIGRATIONS.length): void {
  sql.exec("CREATE TABLE IF NOT EXISTS library_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const row = sql.exec<{ value: string }>(
    "SELECT value FROM library_meta WHERE key = 'schema_version'",
  )[0];
  const current = Number(row?.value ?? 0);
  if (current >= target) return;
  sql.transaction(() => {
    for (const statement of MIGRATIONS.slice(current, target).flat()) sql.exec(statement);
    const set = "INSERT OR REPLACE INTO library_meta (key, value) VALUES (?, ?)";
    sql.exec(set, "schema_version", String(target));
    sql.exec(set, "snapshot_format", LIBRARY_SNAPSHOT_FORMAT);
  });
}
