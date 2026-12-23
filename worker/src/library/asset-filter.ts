/**
 * Turns an asset filter into SQL conditions on `assets a`. Every value is a
 * bound parameter; only column names written here reach the statement.
 */

import type { SqlValue } from "../usage/sql-port.js";
import type { AssetFilter } from "./library-types.js";
import { searchable } from "./media-kind.js";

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
  for (const column of ["kind", "source", "provider", "project", "color"] as const) {
    const value = filter[column];
    if (value !== undefined) add(`a.${column} = ?`, value);
  }
  if (filter.jobId !== undefined) {
    add("a.id IN (SELECT asset_id FROM asset_versions WHERE job_id = ?)", filter.jobId);
  }
  if (filter.model !== undefined) {
    add(
      "EXISTS (SELECT 1 FROM asset_versions m WHERE m.asset_id = a.id AND m.version = a.current_version AND m.model = ?)",
      filter.model,
    );
  }
  // The literal lets SQLite use the index of favorites.
  if (filter.favorite !== undefined) add(filter.favorite ? "a.favorite = 1" : "a.favorite = 0");
  if (filter.minRating !== undefined) add("a.rating >= ?", filter.minRating);
  if (filter.review === "none") add("a.review IS NULL");
  else if (filter.review !== undefined) add("a.review = ?", filter.review);
  if (filter.folderId === "none") add("a.folder_id IS NULL");
  else if (filter.folderId !== undefined) add("a.folder_id = ?", filter.folderId);
  for (const tag of filter.tags ?? []) {
    add("a.id IN (SELECT asset_id FROM asset_tags WHERE tag = ?)", tag);
  }
  if (filter.from !== undefined) add("a.created_at >= ?", filter.from);
  if (filter.to !== undefined) add("a.created_at < ?", filter.to);
  const words = searchable(filter.query ?? "")
    .split(" ")
    .filter(Boolean);
  for (const word of words.slice(0, MAX_QUERY_WORDS)) add("instr(a.search_text, ?) > 0", word);
  return { where, params };
}
