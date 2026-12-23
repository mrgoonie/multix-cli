/**
 * Sorting and labelling the files of one account: edits of one or many files,
 * folders, projects, collections and tags. Part of LibraryService, with the same rules: it checks
 * input, shapes answers and raises LibraryError.
 */

import type { AccountLibraryStub } from "./account-library.js";
import type { CollectionResult } from "./collection-store.js";
import type { FolderResult } from "./folder-store.js";
import { bad, isEmpty } from "./input-checks.js";
import { LibraryError, type LibraryErrorCode } from "./library-errors.js";
import { MAX_ASSET_PAGE } from "./library-index.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import {
  ASSET_ID_RE,
  type Collection,
  type CollectionDetails,
  type CollectionProblem,
  type EditProblem,
  type Folder,
  type FolderProblem,
  type Project,
  type ProjectProblem,
  type SavedFilter,
  type TargetProblem,
} from "./library-types.js";
import { type AssetView, assetIdOf, assetView, parseAssetId } from "./library-views.js";
import {
  type ChangeInput,
  groupName,
  parentFolder,
  parseChange,
  parseCollectionId,
  parseFolderId,
  parseProjectId,
  smartFilter,
} from "./organise-input.js";
import type { ProjectResult } from "./project-store.js";

/** Files one edit may change. */
export const MAX_EDIT_FILES = MAX_ASSET_PAGE;

type Problem = EditProblem | FolderProblem | ProjectProblem | CollectionProblem | TargetProblem;

const PROBLEMS: Record<Problem, string> = {
  not_found: "File not found",
  version_not_found: "This file has no such version",
  alias_taken: "Another file of this project has this alias: choose another one",
  alias_needs_project: "An alias needs a project: put the file in one first",
  too_many_tags: "This file would have too many tags: remove some first",
  folder_not_found: "Folder not found",
  folder_cycle: "A folder cannot be moved into itself or into a folder inside it",
  project_not_found: "Project not found",
  collection_not_found: "Collection not found",
  wrong_collection_kind:
    "Files join a smart collection by its filter, not by hand; other collections have no filter",
  name_taken: "This name is already used in the same place",
  limit_reached: "There are too many of these: delete one first",
};
const problemError = (code: Problem): LibraryError => new LibraryError(code, PROBLEMS[code]);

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

const projectView = (project: Project) => ({
  id: project.id,
  name: project.name,
  files: project.files,
  created_at: new Date(project.createdAt).toISOString(),
});
export type ProjectView = ReturnType<typeof projectView>;

const filterView = ({ version, filter, createdAt }: SavedFilter) => ({
  version,
  filter,
  created_at: new Date(createdAt).toISOString(),
});
const collectionView = (collection: Collection) => ({
  id: collection.id,
  name: collection.name,
  /** `smart`: files that match `filter` join and leave by themselves. */
  kind: collection.filter ? ("smart" as const) : ("manual" as const),
  filter: collection.filter?.filter ?? null,
  /** Goes up by one with every change of the filter. */
  filter_version: collection.filter?.version ?? null,
  /** Why the filter finds nothing any more: what it names was removed. */
  filter_problem: collection.problem,
  /** null: not counted here; read the collection itself. */
  files: collection.files,
  created_at: new Date(collection.createdAt).toISOString(),
});
export type CollectionView = ReturnType<typeof collectionView>;
const collectionDetails = (collection: CollectionDetails) => ({
  ...collectionView(collection),
  filter_versions: collection.versions.map(filterView),
});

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
    if (list.length > 1) {
      if (change.name !== undefined) bad("name can only be set for one file");
      if (change.alias) bad("alias can only be set for one file");
      if (change.version !== undefined) bad("version can only be set for one file");
    }
    const known = list.filter((id) => ASSET_ID_RE.test(id));
    const [edited, storage] = await Promise.all([
      this.index.editAssets(known, change),
      this.storage(),
    ]);
    if (typeof edited === "string") throw problemError(edited);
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
    const parent = parentFolder(input.parent_id);
    return folderView(folderOf(await this.index.createFolder(groupName(input.name), parent)));
  }

  /** Rename a folder, move it into another one (`parent_id` null: to the top), or both. */
  async updateFolder(
    id: unknown,
    input: { name?: unknown; parent_id?: unknown },
  ): Promise<FolderView> {
    const change = {
      ...(input.name === undefined ? {} : { name: groupName(input.name) }),
      ...(input.parent_id === undefined ? {} : { parentId: parentFolder(input.parent_id) }),
    };
    if (Object.keys(change).length === 0) bad("Nothing to change. Use: name, parent_id");
    const known = knownId(id, parseFolderId, "folder_not_found");
    return folderView(folderOf(await this.index.updateFolder(known, change)));
  }

  /** The files and folders in it move one level up; no file is deleted. */
  async deleteFolder(id: unknown): Promise<FolderView> {
    const known = knownId(id, parseFolderId, "folder_not_found");
    return folderView(folderOf(await this.index.removeFolder(known)));
  }

  async projects(): Promise<{ projects: ProjectView[] }> {
    return { projects: (await this.index.projects()).map(projectView) };
  }

  async createProject(input: { name?: unknown }): Promise<ProjectView> {
    return projectView(projectOf(await this.index.createProject(groupName(input.name))));
  }

  async renameProject(id: unknown, input: { name?: unknown }): Promise<ProjectView> {
    const known = knownId(id, parseProjectId, "project_not_found");
    return projectView(projectOf(await this.index.renameProject(known, groupName(input.name))));
  }

  /** Its files stay in the library, in no project. */
  async deleteProject(id: unknown): Promise<ProjectView> {
    const known = knownId(id, parseProjectId, "project_not_found");
    return projectView(projectOf(await this.index.removeProject(known)));
  }

  async collections(): Promise<{ collections: CollectionView[] }> {
    return { collections: (await this.index.collections()).map(collectionView) };
  }

  /** One collection with its number of files and the earlier versions of its filter. */
  async collection(id: unknown) {
    const known = knownId(id, parseCollectionId, "collection_not_found");
    const collection = await this.index.collection(known);
    if (!collection) throw problemError("collection_not_found");
    return collectionDetails(collection);
  }

  /** With a `filter` the collection is smart; without one, files are put in by hand. */
  async createCollection(input: { name?: unknown; filter?: unknown }) {
    const filter = isEmpty(input.filter) ? null : smartFilter(input.filter);
    const made = collectionOf(await this.index.createCollection(groupName(input.name), filter));
    return this.collection(made.id);
  }

  async updateCollection(id: unknown, input: { name?: unknown; filter?: unknown }) {
    const change = {
      ...(input.name === undefined ? {} : { name: groupName(input.name) }),
      ...(input.filter === undefined ? {} : { filter: smartFilter(input.filter) }),
    };
    if (Object.keys(change).length === 0) bad("Nothing to change. Use: name, filter");
    const known = knownId(id, parseCollectionId, "collection_not_found");
    return this.collection(collectionOf(await this.index.updateCollection(known, change)).id);
  }

  /** Its files stay in the library. */
  async deleteCollection(id: unknown): Promise<CollectionView> {
    const known = knownId(id, parseCollectionId, "collection_not_found");
    return collectionView(collectionOf(await this.index.removeCollection(known)));
  }
}

/** An id of the wrong form names nothing, like one that does not exist. */
function knownId(id: unknown, parse: (id: unknown) => string, missing: Problem): string {
  try {
    return parse(id);
  } catch {
    throw problemError(missing);
  }
}

type Made<T> = Exclude<T, { problem: Problem }>;
function orThrow<T extends object>(result: T | { problem: Problem }): Made<T> {
  if ("problem" in result) throw problemError(result.problem);
  return result as Made<T>;
}
const folderOf = (result: FolderResult) => orThrow(result).folder;
const projectOf = (result: ProjectResult) => orThrow(result).project;
const collectionOf = (result: CollectionResult) => orThrow(result).collection;
