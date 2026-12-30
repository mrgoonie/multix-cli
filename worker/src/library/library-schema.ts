/**
 * Library schema, applied in order on first use of an account's database.
 * Migrations are forward-only and additive, so a server rolled back to an
 * older version still reads the tables it knows. `library_meta` records how
 * many have run (Durable Object SQLite has no `PRAGMA user_version`).
 *
 * An asset is the thing people name and organise; each of its versions is one
 * immutable stored object. Later features add to these tables by asset id:
 * `trashed_at` puts one in the trash, new versions are rows of
 * `asset_versions`, and tags and lineage edges have their own tables keyed by
 * asset id (and version). None of them moves an object.
 */

import type { SqlPort } from "../usage/sql-port.js";
import { LIBRARY_SNAPSHOT_FORMAT } from "./library-types.js";
import { searchable } from "./media-kind.js";
import { nameKey, newId } from "./names.js";

/** A statement, or a step that has to look at the rows. */
type Step = string | ((sql: SqlPort) => void);

const MIGRATIONS: readonly Step[][] = [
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
  [
    // A project keeps its id when it is renamed. `project_labels` says which project a label
    // that a job or an upload carries belongs to, so later files still find it.
    `CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE,
      search_text TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE project_labels (
      label_key TEXT PRIMARY KEY,
      project_id TEXT NOT NULL
    )`,
    "CREATE INDEX project_labels_project ON project_labels (project_id)",
    // `assets.project` and `asset_versions.project` stay the label that was recorded.
    "ALTER TABLE assets ADD COLUMN project_id TEXT",
    "CREATE INDEX assets_project_id ON assets (project_id, created_at, id) WHERE trashed_at IS NULL",
    projectsOfLabels,
    // `smart` collections have filters and no rows in `collection_assets`.
    `CREATE TABLE collections (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE,
      smart INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE collection_assets (
      collection_id TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (collection_id, asset_id)
    )`,
    "CREATE INDEX collection_assets_asset ON collection_assets (asset_id)",
    // Never SQL: `filter_json` is what a client sent, in the format named beside it.
    `CREATE TABLE collection_filters (
      collection_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      format INTEGER NOT NULL,
      filter_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (collection_id, version)
    )`,
    // Cost of the run that made the file, shared by all files of that run. Null: unknown.
    "ALTER TABLE asset_versions ADD COLUMN cost_usd REAL",
    "ALTER TABLE asset_versions ADD COLUMN cost_estimated INTEGER",
    "ALTER TABLE captures ADD COLUMN cost_usd REAL",
    "ALTER TABLE captures ADD COLUMN cost_estimated INTEGER",
    // Uses somebody saw. No row means none is known, not that there was none.
    `CREATE TABLE asset_uses (
      asset_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      used_at INTEGER NOT NULL,
      PRIMARY KEY (asset_id, kind)
    )`,
  ],
  [
    // Part of `@project/alias`, so a file without a project has none.
    "ALTER TABLE assets ADD COLUMN alias TEXT",
    "CREATE UNIQUE INDEX assets_alias ON assets (project_id, alias) WHERE alias IS NOT NULL AND trashed_at IS NULL",
  ],
  [
    // How files were made. A server job has the id of its job; a version of a file belongs to
    // the run in its `run_id`, else in its `job_id`. Request text is redacted before it gets
    // here; the fingerprint is a hash and is never shown.
    `CREATE TABLE runs (
      id TEXT PRIMARY KEY,
      command TEXT,
      provider TEXT,
      model TEXT,
      project TEXT,
      trace_id TEXT,
      step TEXT,
      request_json TEXT,
      fingerprint TEXT,
      status TEXT,
      outputs_json TEXT,
      receipts_json TEXT,
      cost_usd REAL,
      cost_estimated INTEGER,
      rerun_of TEXT,
      rerun_asset TEXT,
      rerun_position INTEGER,
      reused_from TEXT,
      reuse TEXT,
      created_at INTEGER NOT NULL,
      finished_at INTEGER
    )`,
    "CREATE INDEX runs_fingerprint ON runs (fingerprint, created_at) WHERE fingerprint IS NOT NULL",
    "CREATE INDEX runs_trace ON runs (trace_id) WHERE trace_id IS NOT NULL",
    "CREATE INDEX runs_reuse ON runs (reuse) WHERE reuse IS NOT NULL",
    // `asset_id` and `version` name the file; until an output of another run is indexed,
    // `source_run` and `source_name` do. `url` is an address outside the library.
    `CREATE TABLE run_inputs (
      run_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      input TEXT NOT NULL,
      asset_id TEXT,
      version INTEGER,
      source_run TEXT,
      source_name TEXT,
      url TEXT,
      PRIMARY KEY (run_id, position)
    )`,
    "CREATE INDEX run_inputs_asset ON run_inputs (asset_id, version) WHERE asset_id IS NOT NULL",
    "CREATE INDEX run_inputs_source ON run_inputs (source_run, source_name) WHERE source_run IS NOT NULL",
    "ALTER TABLE asset_versions ADD COLUMN run_id TEXT",
    "CREATE INDEX asset_versions_run ON asset_versions (run_id) WHERE run_id IS NOT NULL",
    // The run on somebody's machine that a synced file came from.
    "ALTER TABLE uploads ADD COLUMN run_id TEXT",
  ],
  [
    // Public links. `token_hash` is a hash of the secret in the link, which is kept nowhere.
    `CREATE TABLE shares (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      asset_id TEXT,
      collection_id TEXT,
      title TEXT NOT NULL,
      pinned INTEGER NOT NULL,
      password_hash TEXT,
      password_salt TEXT,
      password_iterations INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      attempts_since INTEGER,
      expires_at INTEGER,
      revoked_at INTEGER,
      created_at INTEGER NOT NULL
    )`,
    "CREATE INDEX shares_collection ON shares (collection_id) WHERE collection_id IS NOT NULL",
    // `item` is what the file is called in the link; `version` null: the current one.
    `CREATE TABLE share_items (
      share_id TEXT NOT NULL,
      item TEXT NOT NULL,
      position INTEGER NOT NULL,
      asset_id TEXT NOT NULL,
      version INTEGER,
      PRIMARY KEY (share_id, item)
    )`,
    "CREATE UNIQUE INDEX share_items_asset ON share_items (share_id, asset_id)",
    "CREATE INDEX share_items_of_asset ON share_items (asset_id)",
  ],
  [
    // `user` or `cleanup`. A file in the trash keeps its id, its rows and its stored object.
    "ALTER TABLE assets ADD COLUMN trash_reason TEXT",
    "CREATE INDEX assets_trashed ON assets (trashed_at, id) WHERE trashed_at IS NOT NULL",
    // How long files stay in the trash and which ones a cleanup suggests. `scope` is a project
    // id, or `default` for files whose project has no row here. Null: the built-in value.
    `CREATE TABLE library_policies (
      scope TEXT PRIMARY KEY,
      trash_days INTEGER,
      draft_days INTEGER,
      updated_at INTEGER NOT NULL
    )`,
    // Written before an object is deleted and kept afterwards, so that no scan adds it again.
    `CREATE TABLE purged_objects (
      binding_id TEXT NOT NULL,
      object_key TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      state TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      PRIMARY KEY (binding_id, object_key)
    )`,
    "CREATE INDEX purged_objects_asset ON purged_objects (asset_id)",
    "CREATE INDEX asset_versions_key ON asset_versions (object_key)",
    // `backfill` adds files that are in the bucket; `check` looks for files that are not any more.
    "ALTER TABLE backfills ADD COLUMN kind TEXT NOT NULL DEFAULT 'backfill'",
    "ALTER TABLE backfills ADD COLUMN missing INTEGER NOT NULL DEFAULT 0",
  ],
  [
    // Costs stay in the usage ledger. Here is only what people chose about them.
    `CREATE TABLE storage_rates (
      binding_id TEXT PRIMARY KEY,
      usd_per_gb_month REAL NOT NULL,
      set_at INTEGER NOT NULL
    )`,
    `CREATE TABLE cost_alerts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      metric TEXT NOT NULL,
      project_id TEXT,
      days INTEGER NOT NULL,
      threshold REAL NOT NULL,
      created_at INTEGER NOT NULL,
      crossed_at INTEGER
    )`,
    "CREATE INDEX asset_versions_stored ON asset_versions (stored_at)",
  ],
  [
    // Backups and restores under way: rows as JSON, one part each (snapshot-store.ts).
    `CREATE TABLE backup_parts (
      stage_id TEXT NOT NULL,
      part INTEGER NOT NULL,
      json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (stage_id, part)
    )`,
    `CREATE TABLE restores (
      id TEXT PRIMARY KEY,
      backup_id TEXT NOT NULL,
      binding_id TEXT NOT NULL,
      snapshot_at INTEGER NOT NULL,
      schema_version INTEGER NOT NULL,
      project_json TEXT NOT NULL,
      report_json TEXT NOT NULL,
      state TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      restored_at INTEGER NOT NULL,
      finished_at INTEGER,
      due_at INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      error TEXT
    )`,
    // Restored files and what the bucket had when they were looked up.
    `CREATE TABLE restore_files (
      restore_id TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      state TEXT NOT NULL,
      PRIMARY KEY (restore_id, asset_id, version)
    )`,
    "CREATE INDEX restore_files_state ON restore_files (restore_id, state)",
  ],
  [
    // What people and AI models say a file shows, and which of its tags a model
    // added. A tag somebody took off again is kept as `removed` (ai-results.ts).
    `CREATE TABLE asset_descriptions (
      asset_id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      source TEXT NOT NULL,
      version INTEGER NOT NULL,
      provider TEXT,
      model TEXT,
      run_id TEXT,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE ai_tags (
      asset_id TEXT NOT NULL,
      tag TEXT NOT NULL,
      removed INTEGER NOT NULL,
      version INTEGER NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      run_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (asset_id, tag)
    )`,
    // Files queued for an AI model, and the requests that were made (ai-store.ts).
    `CREATE TABLE ai_jobs (
      id TEXT PRIMARY KEY,
      work TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      content_json TEXT NOT NULL,
      language TEXT NOT NULL,
      max_usd REAL NOT NULL,
      source TEXT NOT NULL,
      state TEXT NOT NULL,
      reason TEXT,
      detail TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      finished_at INTEGER
    )`,
    "CREATE INDEX ai_jobs_created ON ai_jobs (created_at)",
    `CREATE TABLE ai_items (
      job_id TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      position INTEGER NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      run_id TEXT,
      error TEXT,
      due_at INTEGER,
      PRIMARY KEY (job_id, asset_id)
    )`,
    "CREATE INDEX ai_items_asset ON ai_items (asset_id, state)",
    "CREATE INDEX ai_items_due ON ai_items (due_at) WHERE state = 'queued'",
    `CREATE TABLE ai_charges (
      run_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      work TEXT NOT NULL,
      state TEXT NOT NULL,
      settle_json TEXT,
      created_at INTEGER NOT NULL,
      due_at INTEGER
    )`,
    "CREATE INDEX ai_charges_asset ON ai_charges (asset_id, version)",
    "CREATE INDEX ai_charges_open ON ai_charges (due_at) WHERE state != 'settled'",
  ],
  [
    // What a search by meaning compares; see embedding-store.ts.
    `CREATE TABLE asset_embeddings (
      asset_id TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      identity TEXT NOT NULL,
      text_mark TEXT NOT NULL,
      vector TEXT NOT NULL,
      run_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE search_embeddings (
      mark TEXT PRIMARY KEY,
      identity TEXT NOT NULL,
      vector TEXT NOT NULL,
      used_at INTEGER NOT NULL
    )`,
    "CREATE INDEX search_embeddings_used ON search_embeddings (used_at)",
  ],
  [
    // What a video shows second by second, one analysis per version (analysis-store.ts).
    `CREATE TABLE asset_analyses (
      asset_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      summary TEXT NOT NULL,
      generation_json TEXT NOT NULL,
      analyzer_json TEXT NOT NULL,
      provider TEXT,
      model TEXT,
      context_text TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (asset_id, version)
    )`,
    "CREATE INDEX asset_analyses_created ON asset_analyses (created_at, asset_id)",
    `CREATE TABLE asset_segments (
      asset_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      position INTEGER NOT NULL,
      start_s REAL NOT NULL,
      end_s REAL NOT NULL,
      verdict TEXT NOT NULL,
      segment_json TEXT NOT NULL,
      search_text TEXT NOT NULL,
      PRIMARY KEY (asset_id, version, position)
    )`,
  ],
  [
    // Only pointers. The pending data itself belongs to the regular library snapshot.
    `CREATE TABLE analysis_pending (
      ticket INTEGER PRIMARY KEY,
      asset_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      due_at INTEGER NOT NULL DEFAULT 0,
      UNIQUE (asset_id, version)
    )`,
    "CREATE INDEX analysis_due ON analysis_pending (due_at, ticket)",
  ],
  [
    // The account owns the searchable fields and a backup of each immutable QA run.
    `CREATE TABLE asset_qa_runs (
      asset_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      run_key TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      action TEXT NOT NULL,
      preset TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      run_json TEXT NOT NULL,
      PRIMARY KEY (asset_id, version, run_key)
    )`,
    "CREATE INDEX qa_history ON asset_qa_runs (asset_id, version, created_at DESC, run_key)",
    "CREATE INDEX qa_latest ON asset_qa_runs (asset_id, version, action, preset, created_at DESC, run_key)",
    `CREATE TABLE qa_pending (
      ticket INTEGER PRIMARY KEY,
      asset_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      run_key TEXT NOT NULL,
      due_at INTEGER NOT NULL DEFAULT 0,
      UNIQUE (asset_id, version, run_key)
    )`,
    "CREATE INDEX qa_due ON qa_pending (due_at, ticket)",
  ],
  [
    // The account's prompt library; facets are read from the recipe document.
    `CREATE TABLE prompts (
      id TEXT PRIMARY KEY,
      recipe_json TEXT NOT NULL,
      examples_json TEXT NOT NULL,
      search_text TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    "CREATE INDEX prompts_updated ON prompts (updated_at, id)",
  ],
  [
    // Numbers for a search of the prompt library by meaning; made again from the prompts.
    `CREATE TABLE prompt_embeddings (
      prompt_id TEXT PRIMARY KEY,
      identity TEXT NOT NULL,
      text_mark TEXT NOT NULL,
      vector TEXT NOT NULL,
      run_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    // An AI job about prompts instead of files; its items hold prompt ids.
    "ALTER TABLE ai_jobs ADD COLUMN prompts INTEGER NOT NULL DEFAULT 0",
  ],
];

/** One project for each label files carry already. */
function projectsOfLabels(sql: SqlPort): void {
  const labels = sql.exec<{ label: string; at: number }>(
    "SELECT project AS label, min(indexed_at) AS at FROM assets WHERE project IS NOT NULL GROUP BY project ORDER BY at, label",
  );
  const known = new Map<string, string>();
  for (const { label, at } of labels) {
    const key = nameKey(label);
    let id = known.get(key);
    if (!id) {
      id = newId("prj");
      known.set(key, id);
      sql.exec(
        "INSERT INTO projects (id, name, name_key, search_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        id,
        label,
        key,
        searchable(label),
        at,
        at,
      );
      sql.exec("INSERT INTO project_labels (label_key, project_id) VALUES (?, ?)", key, id);
    }
    sql.exec("UPDATE assets SET project_id = ? WHERE project = ?", id, label);
  }
}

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
    for (const step of MIGRATIONS.slice(current, target).flat()) {
      if (typeof step === "string") sql.exec(step);
      else step(sql);
    }
    const set = "INSERT OR REPLACE INTO library_meta (key, value) VALUES (?, ?)";
    sql.exec(set, "schema_version", String(target));
    sql.exec(set, "snapshot_format", LIBRARY_SNAPSHOT_FORMAT);
  });
}
