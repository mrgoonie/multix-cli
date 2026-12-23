/**
 * Sorting and labelling the files of one account: edits of one or many files,
 * folders and tags. Part of LibraryService, with the same rules: it checks
 * input, shapes answers and raises LibraryError.
 */

import type { AccountLibraryStub } from "./account-library.js";
import type { FolderResult } from "./folder-store.js";
import { bad } from "./input-checks.js";
import { LibraryError, type LibraryErrorCode } from "./library-errors.js";
import { MAX_ASSET_PAGE } from "./library-index.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import { ASSET_ID_RE, type EditProblem, type Folder, type FolderProblem } from "./library-types.js";
import { type AssetView, assetIdOf, assetView, parseAssetId } from "./library-views.js";
import {
  type ChangeInput,
  folderName,
  parentFolder,
  parseChange,
  parseFolderId,
} from "./organise-input.js";

/** Files one edit may change. */
export const MAX_EDIT_FILES = MAX_ASSET_PAGE;

const PROBLEMS: Record<EditProblem | FolderProblem, string> = {
  not_found: "File not found",
  too_many_tags: "This file would have too many tags: remove some first",
  folder_not_found: "Folder not found",
  name_taken: "There is already a folder with this name in the same place",
  limit_reached: "There are too many folders: delete one first",
};
const problemError = (code: EditProblem | FolderProblem): LibraryError =>
  new LibraryError(code, PROBLEMS[code]);

export interface EditView {
  id: string;
  ok: boolean;
  asset: AssetView | null;
  error: { code: LibraryErrorCode; message: string } | null;
}

/** What the activity log says an edit was made to: the file, or how many files. */
export const editTarget = ({ results, changed }: { results: EditView[]; changed: number }) =>
  changed === 1 ? (results.find((r) => r.ok) as EditView).id : `${changed} files`;

export const folderView = (folder: Folder) => ({
  id: folder.id,
  parent_id: folder.parentId,
  name: folder.name,
  /** Files directly in it, not in the folders inside it. */
  files: folder.files,
  created_at: new Date(folder.createdAt).toISOString(),
});
export type FolderView = ReturnType<typeof folderView>;

export class LibraryOrganiser {
  constructor(
    private readonly index: AccountLibraryStub,
    private readonly storage: () => Promise<ConnectedStorage | null>,
  ) {}

  /**
   * Change several files in one go. A file that cannot be changed is reported
   * in its own result and does not stop the others, so a caller can repeat the
   * edit for just those.
   */
  async editMany(input: { ids?: unknown; changes?: unknown }) {
    const { ids, changes } = input;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_EDIT_FILES) {
      bad(`ids must be a list of 1 to ${MAX_EDIT_FILES} file ids`);
    }
    if (typeof changes !== "object" || changes === null || Array.isArray(changes)) {
      bad("changes must be an object");
    }
    // A malformed id is one file that is not found, not a reason to refuse the rest.
    const list = [
      ...new Set((ids as unknown[]).map((id) => parseAssetId(id) ?? String(id).slice(0, 128))),
    ];
    const change = parseChange(changes as ChangeInput);
    if (change.name !== undefined && list.length > 1) bad("name can only be set for one file");
    const known = list.filter((id) => ASSET_ID_RE.test(id));
    const [edited, storage] = await Promise.all([
      this.index.editAssets(known, change),
      this.storage(),
    ]);
    if (!edited) throw problemError("folder_not_found");
    const byId = new Map(edited.map((result) => [result.id, result]));
    const results = list.map((id): EditView => {
      const result = byId.get(id);
      if (result?.asset) {
        return { id, ok: true, asset: assetView(result.asset, storage), error: null };
      }
      const code = result?.problem ?? "not_found";
      return { id, ok: false, asset: null, error: { code, message: PROBLEMS[code] } };
    });
    const changed = results.filter((result) => result.ok).length;
    return { changed, failed: results.length - changed, results };
  }

  async edit(id: unknown, changes: unknown): Promise<AssetView> {
    const { results } = await this.editMany({ ids: [assetIdOf(id)], changes });
    const [result] = results;
    if (result?.asset) return result.asset;
    throw problemError((result?.error?.code as EditProblem | undefined) ?? "not_found");
  }

  async folders(): Promise<{ folders: FolderView[] }> {
    return { folders: (await this.index.folders()).map(folderView) };
  }

  async tags() {
    return { tags: await this.index.tags() };
  }

  async createFolder(input: { name?: unknown; parent_id?: unknown }): Promise<FolderView> {
    return done(
      await this.index.createFolder(folderName(input.name), parentFolder(input.parent_id)),
    );
  }

  async renameFolder(id: unknown, input: { name?: unknown }): Promise<FolderView> {
    return done(await this.index.renameFolder(knownFolder(id), folderName(input.name)));
  }

  /** The files and folders in it move one level up; no file is deleted. */
  async deleteFolder(id: unknown): Promise<FolderView> {
    return done(await this.index.removeFolder(knownFolder(id)));
  }
}

function knownFolder(id: unknown): string {
  try {
    return parseFolderId(id);
  } catch {
    throw problemError("folder_not_found");
  }
}

function done(result: FolderResult): FolderView {
  if ("problem" in result) throw problemError(result.problem);
  return folderView(result.folder);
}
