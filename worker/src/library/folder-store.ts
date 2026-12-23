/**
 * Folders people sort files into. They exist only in the index: creating,
 * renaming, moving or deleting one, or moving a file, never touches the bucket. A file is
 * in one folder or in none; two folders in the same place have different names.
 */

import type { SqlPort } from "../usage/sql-port.js";
import type { Folder, FolderProblem } from "./library-types.js";
import { nameKey, newId } from "./names.js";

export const MAX_FOLDERS = 500;

export type FolderResult = { folder: Folder } | { problem: FolderProblem };

interface FolderRow {
  [column: string]: string | number | null;
  id: string;
  parent_id: string | null;
  name: string;
  created_at: number;
  files: number;
}

const SELECT = `SELECT f.*, (SELECT count(*) FROM assets a
    WHERE a.folder_id = f.id AND a.trashed_at IS NULL) AS files FROM folders f`;

const toFolder = (row: FolderRow): Folder => ({
  id: row.id,
  parentId: row.parent_id,
  name: row.name,
  files: Number(row.files),
  createdAt: row.created_at,
});

export class FolderStore {
  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
  ) {}

  list(): Folder[] {
    return this.sql.exec<FolderRow>(`${SELECT} ORDER BY f.name_key, f.id`).map(toFolder);
  }

  get(id: string): Folder | null {
    const row = this.sql.exec<FolderRow>(`${SELECT} WHERE f.id = ?`, id)[0];
    return row ? toFolder(row) : null;
  }

  /** A folder of this name other than `except` directly in `parentId`. */
  private taken(parentId: string | null, name: string, except = ""): boolean {
    return (
      this.sql.exec(
        "SELECT id FROM folders WHERE ifnull(parent_id, '') = ? AND name_key = ? AND id <> ?",
        parentId ?? "",
        nameKey(name),
        except,
      ).length > 0
    );
  }

  create(name: string, parentId: string | null): FolderResult {
    if (parentId !== null && !this.get(parentId)) return { problem: "folder_not_found" };
    if (this.taken(parentId, name)) return { problem: "name_taken" };
    const total = Number(this.sql.exec("SELECT count(*) AS n FROM folders")[0]?.n);
    if (total >= MAX_FOLDERS) return { problem: "limit_reached" };
    const id = newId("fld");
    const at = this.now();
    this.sql.exec(
      "INSERT INTO folders (id, parent_id, name, name_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      parentId,
      name,
      nameKey(name),
      at,
      at,
    );
    return { folder: this.get(id) as Folder };
  }

  /** Rename a folder, move it with everything in it, or both. Its id, and so links to it, stay. */
  update(id: string, change: { name?: string; parentId?: string | null }): FolderResult {
    const folder = this.get(id);
    if (!folder) return { problem: "folder_not_found" };
    const { name, parentId } = { ...folder, ...change };
    if (parentId !== null && !this.get(parentId)) return { problem: "folder_not_found" };
    if (this.isInside(parentId, id)) return { problem: "folder_cycle" };
    if (this.taken(parentId, name, id)) return { problem: "name_taken" };
    this.sql.exec(
      "UPDATE folders SET name = ?, name_key = ?, parent_id = ?, updated_at = ? WHERE id = ?",
      name,
      nameKey(name),
      parentId,
      this.now(),
      id,
    );
    return { folder: { ...folder, name, parentId } };
  }

  /** Whether `id` is `folder` itself or anywhere below it. */
  private isInside(id: string | null, folder: string): boolean {
    let at = id;
    // No more steps than there can be folders, so even a damaged tree ends.
    for (let steps = 0; at !== null && steps <= MAX_FOLDERS; steps++) {
      if (at === folder) return true;
      at =
        this.sql.exec<{ parent_id: string | null }>(
          "SELECT parent_id FROM folders WHERE id = ?",
          at,
        )[0]?.parent_id ?? null;
    }
    return false;
  }

  /** Remove a folder; the files and folders in it move one level up. */
  remove(id: string): FolderResult {
    const folder = this.get(id);
    if (!folder) return { problem: "folder_not_found" };
    const inside = this.sql.exec<FolderRow>(`${SELECT} WHERE f.parent_id = ?`, id);
    if (inside.some((child) => this.taken(folder.parentId, child.name, id))) {
      return { problem: "name_taken" };
    }
    this.sql.transaction(() => {
      this.sql.exec("DELETE FROM folders WHERE id = ?", id);
      this.sql.exec("UPDATE folders SET parent_id = ? WHERE parent_id = ?", folder.parentId, id);
      this.sql.exec("UPDATE assets SET folder_id = ? WHERE folder_id = ?", folder.parentId, id);
    });
    return { folder };
  }
}
