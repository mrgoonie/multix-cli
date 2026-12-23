/** Files with the same content: the same SHA-256 and size of their current versions. */

import { type AssetRow, FROM_ASSETS, SELECT_ASSET, toAsset } from "./asset-row.js";
import type { LibraryIndex } from "./library-index.js";
import { DUPLICATE_GROUPS_PAGE, type DuplicatePage, MAX_DUPLICATE_FILES } from "./trash-types.js";

/** A file the bucket lost is no copy of anything any more. */
const COMPARED = "a.trashed_at IS NULL AND v.sha256 IS NOT NULL AND v.missing_at IS NULL";

/** The groups that take the most room for nothing come first; `page` counts from 1. */
export function findDuplicates({ sql }: LibraryIndex, page: number): DuplicatePage {
  const groups = sql.exec<{ sha256: string; bytes: number; copies: number }>(
    `SELECT v.sha256, v.bytes, count(*) AS copies ${FROM_ASSETS} WHERE ${COMPARED}
     GROUP BY v.sha256, v.bytes HAVING count(*) > 1
     ORDER BY v.bytes * (count(*) - 1) DESC, v.sha256 LIMIT ? OFFSET ?`,
    DUPLICATE_GROUPS_PAGE + 1,
    (page - 1) * DUPLICATE_GROUPS_PAGE,
  );
  const unchecked = sql.exec<{ n: number }>(
    `SELECT count(*) AS n ${FROM_ASSETS} WHERE a.trashed_at IS NULL AND v.sha256 IS NULL`,
  )[0];
  return {
    groups: groups.slice(0, DUPLICATE_GROUPS_PAGE).map(({ sha256, bytes, copies }) => ({
      sha256,
      bytes,
      copies: Number(copies),
      files: sql
        .exec<AssetRow>(
          `${SELECT_ASSET} WHERE ${COMPARED} AND v.sha256 = ? AND v.bytes = ?
           ORDER BY a.created_at, a.id LIMIT ?`,
          sha256,
          bytes,
          MAX_DUPLICATE_FILES,
        )
        .map(toAsset),
    })),
    more: groups.length > DUPLICATE_GROUPS_PAGE,
    unchecked: Number(unchecked?.n ?? 0),
  };
}
