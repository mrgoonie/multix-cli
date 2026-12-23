/**
 * Turns an asset filter into SQL conditions on `assets a` joined with its
 * current version `v` (library-index.ts). Every value is a
 * bound parameter; only column names written here reach the statement.
 */

import type { SqlValue } from "../usage/sql-port.js";
import { type AssetFilter, PROJECT_ID_RE } from "./library-types.js";
import { searchable } from "./media-kind.js";
import { nameKey } from "./names.js";

/** Words of a search query that count. */
const MAX_QUERY_WORDS = 8;

export interface Conditions {
  /** Joined with AND. */
  where: string[];
  params: SqlValue[];
}

export function assetConditions(filter: AssetFilter): Conditions {
  const where = ["a.trashed_at IS NULL"];
  const params: SqlValue[] = [];
  const add = (condition: string, ...values: SqlValue[]) => {
    where.push(condition);
    params.push(...values);
  };
  for (const column of ["kind", "source", "provider", "color"] as const) {
    const value = filter[column];
    if (value !== undefined) add(`a.${column} = ?`, value);
  }
  if (filter.jobId !== undefined) {
    add("a.id IN (SELECT asset_id FROM asset_versions WHERE job_id = ?)", filter.jobId);
  }
  if (filter.model !== undefined) {
    add("v.model = ?", filter.model);
  }
  const { project } = filter;
  if (project === "none") add("a.project_id IS NULL");
  else if (project !== undefined && PROJECT_ID_RE.test(project)) add("a.project_id = ?", project);
  else if (project !== undefined) {
    add(
      "a.project_id = (SELECT project_id FROM project_labels WHERE label_key = ?)",
      nameKey(project),
    );
  }
  if (filter.collectionId !== undefined) {
    add(
      "a.id IN (SELECT asset_id FROM collection_assets WHERE collection_id = ?)",
      filter.collectionId,
    );
  }
  // NULL is unknown and compares with nothing, so it never counts as 0.
  if (filter.cost !== undefined) {
    add(filter.cost === "known" ? "v.cost_usd IS NOT NULL" : "v.cost_usd IS NULL");
  }
  if (filter.minCostUsd !== undefined) add("v.cost_usd >= ?", filter.minCostUsd);
  if (filter.maxCostUsd !== undefined) add("v.cost_usd <= ?", filter.maxCostUsd);
  if (filter.used !== undefined) {
    const known = "EXISTS (SELECT 1 FROM asset_uses u WHERE u.asset_id = a.id)";
    add(filter.used === "known" ? known : `NOT ${known}`);
  }
  // The literal lets SQLite use the index of favorites.
  if (filter.favorite !== undefined) add(filter.favorite ? "a.favorite = 1" : "a.favorite = 0");
  if (filter.minRating !== undefined) add("a.rating >= ?", filter.minRating);
  if (filter.review === "none") add("a.review IS NULL");
  else if (filter.review !== undefined) add("a.review = ?", filter.review);
  if (filter.folderId === "none") add("a.folder_id IS NULL");
  else if (filter.folderId !== undefined) add("a.folder_id = ?", filter.folderId);
  const [tag, ...tags] = filter.tags ?? [];
  if (tag !== undefined) add("a.id IN (SELECT asset_id FROM asset_tags WHERE tag = ?)", tag);
  // One parameter however many tags: a statement may bind 100 values.
  if (tags.length > 0) {
    add(
      `NOT EXISTS (SELECT 1 FROM json_each(?) w WHERE NOT EXISTS
         (SELECT 1 FROM asset_tags t WHERE t.asset_id = a.id AND t.tag = w.value))`,
      JSON.stringify(tags),
    );
  }
  if (filter.from !== undefined) add("a.created_at >= ?", filter.from);
  if (filter.to !== undefined) add("a.created_at < ?", filter.to);
  const words = searchable(filter.query ?? "")
    .split(" ")
    .filter(Boolean);
  for (const word of words.slice(0, MAX_QUERY_WORDS)) {
    // A project is searched by its present name, not the one it had when the file arrived.
    add(
      "(instr(a.search_text, ?) > 0 OR a.project_id IN (SELECT id FROM projects WHERE instr(search_text, ?) > 0))",
      word,
      word,
    );
  }
  return { where, params };
}
