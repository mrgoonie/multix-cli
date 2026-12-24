/** How an asset and one of its versions are read from the library's tables (library-schema.ts). */

import type { SqlRow } from "../usage/sql-port.js";
import type { Description } from "./ai-types.js";
import type { Asset, AssetSource, Color, MediaKind, ReviewState } from "./library-types.js";

export interface VersionRow extends SqlRow {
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
  cost_usd: number | null;
  cost_estimated: number | null;
  run_id: string | null;
}

export interface AssetRow extends VersionRow {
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
  project_id: string | null;
  project_name: string | null;
  alias: string | null;
  collections_json: string;
  last_used_at: number | null;
  tags_json: string;
  ai_tags_json: string;
  description_json: string | null;
}

/** The version a file shows now, as `v`. */
export const FROM_ASSETS =
  "FROM assets a JOIN asset_versions v ON v.asset_id = a.id AND v.version = a.current_version";
export const ASSET_COLUMNS = `a.id, a.name, a.kind, a.source, a.created_at, a.indexed_at,
    a.original_name, a.favorite, a.rating, a.color, a.review, a.folder_id, a.project_id, a.alias,
    (SELECT p.name FROM projects p WHERE p.id = a.project_id) AS project_name,
    (SELECT json_group_array(c.collection_id) FROM collection_assets c WHERE c.asset_id = a.id) AS collections_json,
    (SELECT max(u.used_at) FROM asset_uses u WHERE u.asset_id = a.id) AS last_used_at,
    (SELECT json_group_array(t.tag) FROM asset_tags t WHERE t.asset_id = a.id) AS tags_json,
    (SELECT json_group_array(t.tag) FROM ai_tags t WHERE t.asset_id = a.id AND t.removed = 0) AS ai_tags_json,
    (SELECT json_object('text', d.text, 'source', d.source, 'version', d.version,
       'provider', d.provider, 'model', d.model, 'runId', d.run_id, 'createdAt', d.created_at)
     FROM asset_descriptions d WHERE d.asset_id = a.id) AS description_json, v.*`;
export const SELECT_ASSET = `SELECT ${ASSET_COLUMNS} ${FROM_ASSETS}`;

export function toAsset(row: AssetRow): Asset {
  return {
    id: row.id,
    name: row.name,
    originalName: row.original_name,
    favorite: row.favorite === 1,
    rating: row.rating,
    color: row.color as Color | null,
    review: row.review as ReviewState | null,
    tags: (JSON.parse(row.tags_json) as string[]).sort(),
    aiTags: (JSON.parse(row.ai_tags_json) as string[]).sort(),
    description:
      row.description_json === null ? null : (JSON.parse(row.description_json) as Description),
    folderId: row.folder_id,
    projectId: row.project_id,
    projectName: row.project_name,
    alias: row.alias,
    collectionIds: (JSON.parse(row.collections_json) as string[]).sort(),
    lastUsedAt: row.last_used_at,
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
    runId: row.run_id ?? row.job_id,
    command: row.command,
    provider: row.provider,
    model: row.model,
    project: row.project,
    traceId: row.trace_id,
    costUsd: row.cost_usd,
    costEstimated: row.cost_estimated === null ? null : row.cost_estimated === 1,
  };
}
