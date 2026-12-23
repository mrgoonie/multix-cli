/**
 * Changes what people say about files: name, description, favorite, rating, color, review
 * state, tags, folder, project, alias and collections. It touches index rows only, never a stored object
 * or its key. Each file is changed completely or not at all, and one that
 * cannot be changed does not stop the others.
 */

import type { SqlValue } from "../usage/sql-port.js";
import { noteEdit } from "./ai-results.js";
import type { LibraryIndex } from "./library-index.js";
import type { Asset, AssetChange, EditProblem, EditResult, TagCount } from "./library-types.js";

export const MAX_TAGS_PER_ASSET = 30;
/** Tags offered for filtering, most used first. */
const MAX_TAGS_LISTED = 200;

const FIELDS = [
  ["name", "name"],
  ["favorite", "favorite"],
  ["rating", "rating"],
  ["color", "color"],
  ["review", "review"],
  ["folderId", "folder_id"],
  ["projectId", "project_id"],
  ["alias", "alias"],
] as const;

export class AssetEditor {
  constructor(private readonly index: LibraryIndex) {}

  edit(ids: string[], change: AssetChange): EditResult[] {
    return ids.map((id) => {
      const problem = this.index.sql.transaction(() => this.apply(id, change));
      return { id, asset: problem ? null : this.index.get(id), problem };
    });
  }

  private apply(id: string, wanted: AssetChange): EditProblem | null {
    const { sql } = this.index;
    const asset = this.index.get(id);
    if (!asset) return "not_found";
    if (wanted.version !== undefined && !this.index.getVersion(id, wanted.version)) {
      return "version_not_found";
    }
    const change =
      wanted.name === undefined
        ? { ...wanted }
        : { ...wanted, name: withExtension(wanted.name, asset) };
    // An alias belongs to a project: it moves along with the file while it is free there.
    const projectId = change.projectId === undefined ? asset.projectId : change.projectId;
    if (projectId === null) {
      if (change.alias) return "alias_needs_project";
      change.alias = null;
    } else {
      const alias = change.alias === undefined ? asset.alias : change.alias;
      const owner = alias && this.index.aliased(projectId, alias);
      if (owner && owner !== id) return "alias_taken";
    }
    const tags = this.tagsAfter(asset.tags, change);
    if (tags.length > MAX_TAGS_PER_ASSET) return "too_many_tags";

    const set: string[] = [];
    const values: SqlValue[] = [];
    for (const [field, column] of FIELDS) {
      const value = change[field];
      if (value === undefined) continue;
      set.push(`${column} = ?`);
      values.push(typeof value === "boolean" ? Number(value) : value);
    }
    if (change.name !== undefined && change.name !== asset.name) {
      set.push("original_name = ifnull(original_name, ?)");
      values.push(asset.name);
    }
    sql.exec(
      `UPDATE assets SET ${[...set, "updated_at = ?"].join(", ")} WHERE id = ?`,
      ...values,
      this.index.now(),
      id,
    );
    for (const tag of asset.tags) {
      if (!tags.includes(tag)) {
        sql.exec("DELETE FROM asset_tags WHERE asset_id = ? AND tag = ?", id, tag);
      }
    }
    for (const tag of tags) {
      if (!asset.tags.includes(tag)) {
        sql.exec("INSERT INTO asset_tags (asset_id, tag) VALUES (?, ?)", id, tag);
      }
    }
    for (const collection of change.removeFromCollections ?? []) {
      sql.exec(
        "DELETE FROM collection_assets WHERE collection_id = ? AND asset_id = ?",
        collection,
        id,
      );
    }
    for (const collection of change.addToCollections ?? []) {
      sql.exec(
        `INSERT INTO collection_assets (collection_id, asset_id, added_at) VALUES (?, ?, ?)
         ON CONFLICT DO NOTHING`,
        collection,
        id,
        this.index.now(),
      );
    }
    noteEdit(this.index, id, asset.version, {
      // A form sends back the text it showed: that does not make a model's words the owner's.
      description:
        change.description === (asset.description?.text ?? null) ? undefined : change.description,
      removed: asset.tags.filter((tag) => !tags.includes(tag)),
      added: [...(change.addTags ?? []), ...tags.filter((tag) => !asset.tags.includes(tag))],
    });
    if (change.version !== undefined) this.index.setCurrent(id, change.version);
    else this.index.refreshSearch(id);
    return null;
  }

  private tagsAfter(before: string[], change: AssetChange): string[] {
    const removed = new Set(change.removeTags);
    return [...new Set([...(change.tags ?? before), ...(change.addTags ?? [])])].filter(
      (tag) => !removed.has(tag),
    );
  }

  tags(): TagCount[] {
    return this.index.sql
      .exec<{ tag: string; n: number }>(
        `SELECT t.tag, count(*) AS n FROM asset_tags t JOIN assets a ON a.id = t.asset_id
         WHERE a.trashed_at IS NULL GROUP BY t.tag ORDER BY n DESC, t.tag LIMIT ?`,
        MAX_TAGS_LISTED,
      )
      .map(({ tag, n }) => ({ tag, files: Number(n) }));
  }
}

/** A name typed without an extension keeps the one the file has, so a download still opens. */
function withExtension(name: string, asset: Asset): string {
  const extension = /\.[A-Za-z0-9]{1,10}$/;
  if (extension.test(name)) return name;
  return `${name}${extension.exec(asset.originalName ?? asset.name)?.[0] ?? ""}`;
}
