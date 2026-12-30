/**
 * What a library backup holds: the tables of library-schema.ts with their
 * columns, in the order a restore needs them. A test fails when the schema has
 * a table or column that is named neither here nor in NOT_IN_BACKUPS, so
 * leaving one out is always a decision.
 */

/**
 * Oldest schema whose backups can be restored. Columns added since then are
 * left at their default; raise this when a migration rewrites rows instead.
 */
export const OLDEST_BACKUP_SCHEMA = 10;

/** Tables a backup leaves out, and why. */
export const NOT_IN_BACKUPS: Record<string, string> = {
  analysis_pending: "local D1 delivery state, recreated for restored analyses",
  qa_pending: "local D1 delivery state, recreated for restored QA runs",
  library_meta: "belongs to this server: its account name, schema and encrypted recovery key",
  captures: "jobs of this server whose files are still being looked for",
  skipped_files: "outputs of this server's jobs that never reached the bucket",
  backfills: "scans of this server",
  uploads: "tickets of uploads under way",
  shares: "public links: a backup never opens a file to anybody",
  share_items: "public links",
  purged_objects: "what was deleted for good from this server's bucket",
  backup_parts: "backups and restores under way",
  restores: "restores on this server",
  restore_files: "restores on this server",
  ai_jobs: "requests to an AI model that this server was asked for; a restore never starts one",
  ai_items: "requests to an AI model",
  ai_charges: "requests to an AI model, whose costs are in this account's ledger",
  asset_embeddings: "made from the files by an AI model, which can make them again",
  search_embeddings: "searches of this server",
  prompt_embeddings: "made from the prompts by an AI model, which can make them again",
};

interface SnapshotTable {
  columns: readonly string[];
  /** Rows of one project; `p` is its id, `a` its files and `r` the runs that made them. */
  project: string;
}

export const SNAPSHOT_TABLES: Record<string, SnapshotTable> = {
  bindings: {
    columns: ["id", "endpoint", "region", "addressing", "bucket", "created_at"],
    project: "t.id IN (SELECT binding_id FROM asset_versions WHERE asset_id IN a)",
  },
  projects: {
    columns: ["id", "name", "name_key", "search_text", "created_at", "updated_at"],
    project: "t.id IN p",
  },
  project_labels: { columns: ["label_key", "project_id"], project: "t.project_id IN p" },
  folders: {
    columns: ["id", "parent_id", "name", "name_key", "created_at", "updated_at"],
    project: `t.id IN (
      WITH RECURSIVE up(id) AS (
        SELECT folder_id FROM assets WHERE id IN a AND folder_id IS NOT NULL
        UNION SELECT f.parent_id FROM folders f JOIN up ON f.id = up.id WHERE f.parent_id IS NOT NULL
      ) SELECT id FROM up)`,
  },
  collections: {
    columns: ["id", "name", "name_key", "smart", "created_at", "updated_at"],
    project: "t.id IN (SELECT collection_id FROM collection_assets WHERE asset_id IN a)",
  },
  collection_filters: {
    columns: ["collection_id", "version", "format", "filter_json", "created_at"],
    // Files are never put into a smart collection by hand, so none belongs to one project.
    project: "0",
  },
  assets: {
    columns: [
      "id",
      "name",
      "kind",
      "source",
      "provider",
      "project",
      "current_version",
      "search_text",
      "folder_id",
      "created_at",
      "indexed_at",
      "updated_at",
      "trashed_at",
      "trash_reason",
      "original_name",
      "favorite",
      "rating",
      "color",
      "review",
      "project_id",
      "alias",
    ],
    project: "t.id IN a",
  },
  asset_versions: {
    columns: [
      "asset_id",
      "version",
      "binding_id",
      "object_key",
      "bytes",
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
      "stored_at",
      "missing_at",
      "cost_usd",
      "cost_estimated",
      "run_id",
    ],
    project: "t.asset_id IN a",
  },
  asset_tags: { columns: ["asset_id", "tag"], project: "t.asset_id IN a" },
  asset_descriptions: {
    columns: ["asset_id", "text", "source", "version", "provider", "model", "run_id", "created_at"],
    project: "t.asset_id IN a",
  },
  ai_tags: {
    columns: ["asset_id", "tag", "removed", "version", "provider", "model", "run_id", "created_at"],
    project: "t.asset_id IN a",
  },
  asset_uses: { columns: ["asset_id", "kind", "used_at"], project: "t.asset_id IN a" },
  asset_analyses: {
    columns: [
      "asset_id",
      "version",
      "summary",
      "generation_json",
      "analyzer_json",
      "provider",
      "model",
      "context_text",
      "created_at",
    ],
    project: "t.asset_id IN a",
  },
  asset_segments: {
    columns: [
      "asset_id",
      "version",
      "position",
      "start_s",
      "end_s",
      "verdict",
      "segment_json",
      "search_text",
    ],
    project: "t.asset_id IN a",
  },
  asset_qa_runs: {
    columns: [
      "asset_id",
      "version",
      "run_key",
      "sha256",
      "action",
      "preset",
      "created_at",
      "run_json",
    ],
    project: "t.asset_id IN a",
  },
  collection_assets: {
    columns: ["collection_id", "asset_id", "added_at"],
    project: "t.asset_id IN a",
  },
  runs: {
    columns: [
      "id",
      "command",
      "provider",
      "model",
      "project",
      "trace_id",
      "step",
      "request_json",
      "fingerprint",
      "status",
      "outputs_json",
      "receipts_json",
      "cost_usd",
      "cost_estimated",
      "rerun_of",
      "rerun_asset",
      "rerun_position",
      "reused_from",
      "reuse",
      "created_at",
      "finished_at",
    ],
    project: "t.id IN r",
  },
  run_inputs: {
    columns: [
      "run_id",
      "position",
      "input",
      "asset_id",
      "version",
      "source_run",
      "source_name",
      "url",
    ],
    project: "t.run_id IN r",
  },
  library_policies: {
    columns: ["scope", "trash_days", "draft_days", "updated_at"],
    project: "t.scope IN p",
  },
  storage_rates: {
    columns: ["binding_id", "usd_per_gb_month", "set_at"],
    project: "t.binding_id IN (SELECT binding_id FROM asset_versions WHERE asset_id IN a)",
  },
  prompts: {
    columns: ["id", "recipe_json", "examples_json", "search_text", "created_at", "updated_at"],
    // Prompts belong to the account, not to a project.
    project: "0",
  },
  cost_alerts: {
    columns: [
      "id",
      "name",
      "metric",
      "project_id",
      "days",
      "threshold",
      "created_at",
      "crossed_at",
    ],
    project: "t.project_id IN p",
  },
};
