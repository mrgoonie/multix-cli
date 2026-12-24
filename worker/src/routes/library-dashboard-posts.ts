/**
 * Changes made on the media library tab, called by dashboard-routes.ts after
 * the session, Origin and CSRF checks.
 *
 *   POST /dashboard/library/upload    add a small file
 *   POST /dashboard/library/edit      change one or more files
 *   POST /dashboard/library/version   make a version the current one
 *   POST /dashboard/library/folders   create, change or remove a folder
 *   POST /dashboard/library/projects  create, rename or remove a project
 *   POST /dashboard/library/collections  the same for a collection, and its filters
 *   POST /dashboard/library/costs/…   see library-costs-dashboard.ts
 *   POST /dashboard/library/backups…  see library-backups-dashboard.ts
 *   POST /dashboard/library/ai…       see library-ai-dashboard.ts
 *   POST /dashboard/library/shares    make or revoke a public link
 *   POST /dashboard/library/trash, …/cleanup  see library-trash-routes.ts
 *
 * A form gets a redirect, or the page with what went wrong. The page's script
 * asks for JSON and gets the changed files as markup.
 */

import type { AppContext, AppDeps, SignedIn } from "../app-context.js";
import { json, redirect } from "../http-responses.js";
import { LibraryError } from "../library/library-errors.js";
import { editTarget } from "../library/library-organiser.js";
import { libraryServiceFor } from "../library/library-service.js";
import { MAX_DIRECT_UPLOAD_BYTES } from "../library/upload-input.js";
import { VERSION_PATH, historyHref } from "../pages/history-pages.js";
import { messagesFor } from "../pages/i18n.js";
import { itemHtml } from "../pages/library-items.js";
import { LIBRARY_PATH, readQuery } from "../pages/library-query.js";
import { SEARCH_PATH } from "../pages/library-search-page.js";
import { SHARES_PATH } from "../pages/library-shares.js";
import { CLEANUP_PATH, TRASH_PATH } from "../pages/library-trash.js";
import type { NoticeCode } from "../pages/notice-codes.js";
import { resolvePreferences } from "../pages/preferences.js";
import { AI_POSTS, postAi } from "./library-ai-dashboard.js";
import { BACKUP_POSTS, postBackups } from "./library-backups-dashboard.js";
import { COST_POSTS, costsResponse } from "./library-costs-dashboard.js";
import { type Post, backOf, logTo, savedAt } from "./library-dashboard-forms.js";
import { libraryResponse, sharesResponse } from "./library-dashboard-routes.js";
import { searchResponse } from "./library-search-dashboard.js";
import { cleanupPost, trashPost } from "./library-trash-routes.js";

export const LIBRARY_UPLOAD_PATH = `${LIBRARY_PATH}/upload`;
const EDIT_PATH = `${LIBRARY_PATH}/edit`;
/** Room for the other form fields and the multipart framing around the file. */
const FORM_OVERHEAD_BYTES = 64 * 1024;

export const isLibraryPost = (pathname: string): boolean => Object.hasOwn(POSTS, pathname);

/** A form that declares more than the file limit is refused without reading it. */
export function uploadTooLarge(request: Request): boolean {
  const declared = Number(request.headers.get("content-length") ?? Number.NaN);
  return !(declared <= MAX_DIRECT_UPLOAD_BYTES + FORM_OVERHEAD_BYTES);
}

const upload: Post = async (ctx, deps, request, { account }, form) => {
  // Typed as text by the Workers types without the formdata_parser flag; a file field is a File.
  const file = form.get("file") as unknown;
  if (!(file instanceof File) || file.size === 0) throw new LibraryError("bad_request", "");
  const asset = await libraryServiceFor(ctx, deps, account.id).uploadFile(
    { name: file.name, ...(file.type ? { mime: file.type } : {}), source: "uploaded" },
    new Uint8Array(await file.arrayBuffer()),
  );
  await logTo(ctx, deps, account.id)("library.uploaded", asset.id);
  if (wantsJson(request)) {
    return json(200, { ref: asset.ref, name: asset.name, kind: asset.kind });
  }
  return redirect(`${LIBRARY_PATH}?notice=library-added`);
};

/** Fields a form may change. An empty one is left alone, except those emptying clears. */
const EDIT_FIELDS = [
  "name",
  "description",
  "favorite",
  "rating",
  "color",
  "review",
  "folder_id",
  "tags",
  "add_tags",
  "remove_tags",
  "project_id",
  "alias",
  "add_to_collections",
];
const CLEARED_WHEN_EMPTY = ["tags", "alias", "description"];

function changesOf(form: FormData): Record<string, string> {
  const quick = /^(favorite|review|rating|remove_from_collections):(\w+)$/.exec(
    String(form.get("quick") ?? ""),
  );
  if (quick) return { [quick[1] as string]: quick[2] as string };
  const changes: Record<string, string> = {};
  for (const name of EDIT_FIELDS) {
    // A checkbox follows a hidden field with its unchecked value: the last one counts.
    const value = form.getAll(name).at(-1);
    if (typeof value === "string" && (value !== "" || CLEARED_WHEN_EMPTY.includes(name)))
      changes[name] = value;
  }
  const leave = form.getAll("remove_from_collections").map(String);
  if (leave.length > 0) changes.remove_from_collections = leave.join(",");
  return changes;
}

const edit: Post = async (ctx, deps, request, signedIn, form) => {
  const { organise } = libraryServiceFor(ctx, deps, signedIn.account.id);
  const query = backOf(form);
  const { lang } = resolvePreferences(request).prefs;
  const m = messagesFor(lang).library;
  const answer = await organise.editMany({ ids: form.getAll("id"), changes: changesOf(form) });
  if (answer.changed) {
    await logTo(ctx, deps, signedIn.account.id)("library.edited", editTarget(answer));
  }
  const problems = new Map(
    answer.results.flatMap(({ id, error }) => (error ? [[id, m.problems[error.code]]] : [])),
  );
  if (wantsJson(request)) {
    return json(200, {
      changed: answer.changed,
      failed: answer.failed,
      items: Object.fromEntries(
        answer.results.flatMap(({ id, asset }) => (asset ? [[id, itemHtml(asset, query, m)]] : [])),
      ),
      problems: Object.fromEntries(problems),
    });
  }
  if (problems.size === 0) return savedAt(query, "library-saved");
  return libraryResponse(ctx, deps, request, signedIn, query, {
    message: m.partly(answer.changed, answer.failed),
    files: problems,
  });
};

/** Make an earlier or later version of a file the current one. */
const version: Post = async (ctx, deps, _request, { account }, form) => {
  const { organise } = libraryServiceFor(ctx, deps, account.id);
  const asset = await organise.edit(form.get("id"), { version: form.get("version") });
  await logTo(ctx, deps, account.id)("library.edited", asset.id);
  return redirect(`${historyHref(asset.id)}?notice=library-saved`);
};

const folders: Post = async (ctx, deps, _request, { account }, form) => {
  const { organise } = libraryServiceFor(ctx, deps, account.id);
  const log = logTo(ctx, deps, account.id);
  const query = backOf(form);
  const id = form.get("folder_id");
  const name = form.get("name");
  switch (form.get("intent")) {
    case "create": {
      const folder = await organise.createFolder({
        name,
        parent_id: form.get("parent_id") ?? undefined,
      });
      await log("library.folder_created", folder.id);
      return savedAt(query, "folder-saved");
    }
    case "update": {
      const folder = await organise.updateFolder(id, {
        name,
        parent_id: form.get("parent_id") ?? undefined,
      });
      await log("library.folder_changed", folder.id);
      return savedAt(query, "folder-saved");
    }
    case "delete": {
      const folder = await organise.deleteFolder(id);
      await log("library.folder_deleted", folder.id);
      const filter = { ...query.filter, folder_id: folder.parent_id ?? undefined };
      return savedAt({ ...query, filter }, "folder-deleted");
    }
    default:
      throw new LibraryError("bad_request", "");
  }
};

const projects: Post = async (ctx, deps, _request, { account }, form) => {
  const { organise } = libraryServiceFor(ctx, deps, account.id);
  const log = logTo(ctx, deps, account.id);
  const query = backOf(form);
  const id = form.get("project_id");
  const name = form.get("name");
  switch (form.get("intent")) {
    case "create": {
      const project = await organise.createProject({ name });
      await log("library.project_created", project.id);
      return savedAt(query, "project-saved");
    }
    case "rename": {
      const project = await organise.renameProject(id, { name });
      await log("library.project_changed", project.id);
      return savedAt(query, "project-saved");
    }
    case "delete": {
      const project = await organise.deleteProject(id);
      await log("library.project_deleted", project.id);
      const filter = { ...query.filter, project: undefined };
      return savedAt({ ...query, filter }, "project-deleted");
    }
    default:
      throw new LibraryError("bad_request", "");
  }
};

const collections: Post = async (ctx, deps, _request, { account }, form) => {
  const { organise } = libraryServiceFor(ctx, deps, account.id);
  const log = logTo(ctx, deps, account.id);
  const query = backOf(form);
  const id = form.get("collection_id");
  const name = form.get("name");
  /** The filters the page was showing, which a smart collection keeps. */
  const { collection_id: _open, ...filter } = query.filter;
  const show = (collection: { id: string }, notice: NoticeCode) =>
    savedAt({ filter: { collection_id: collection.id }, view: query.view }, notice);
  const intent = form.get("intent");
  switch (intent) {
    case "create":
    case "create-smart": {
      const smart = intent === "create-smart" ? { filter } : {};
      const collection = await organise.createCollection({ name, ...smart });
      await log("library.collection_created", collection.id);
      // An empty one stays out of the way: the files to put in it are on this page.
      return intent === "create"
        ? savedAt(query, "collection-saved")
        : show(collection, "collection-saved");
    }
    case "rename":
    case "filter": {
      const change = intent === "rename" ? { name } : { filter };
      const collection = await organise.updateCollection(id, change);
      await log("library.collection_changed", collection.id);
      return show(collection, "collection-saved");
    }
    case "delete": {
      const collection = await organise.deleteCollection(id);
      await log("library.collection_deleted", collection.id);
      return savedAt({ ...query, filter }, "collection-deleted");
    }
    default:
      throw new LibraryError("bad_request", "");
  }
};

const shares: Post = async (ctx, deps, request, signedIn, form) => {
  const { sharing } = libraryServiceFor(ctx, deps, signedIn.account.id);
  const log = logTo(ctx, deps, signedIn.account.id);
  switch (form.get("intent")) {
    case "create": {
      const follow = form.get("follow") === "true";
      const created = await sharing.create({
        id: form.get("id"),
        // The form has the version it showed; a link that follows the file has none.
        version: follow ? undefined : form.get("version"),
        collection_id: form.get("collection_id"),
        title: form.get("title"),
        pinned: !follow,
        password: form.get("password"),
        expires_in_seconds: form.get("expires_in_seconds"),
      });
      await log("library.shared", created.share.id);
      return sharesResponse(ctx, deps, request, signedIn, { created, back: backOf(form) });
    }
    case "revoke": {
      const share = await sharing.revoke(form.get("share_id"));
      await log("library.unshared", share.id);
      return redirect(`${SHARES_PATH}?notice=share-revoked`);
    }
    default:
      throw new LibraryError("bad_request", "");
  }
};

const POSTS: Record<string, Post> = {
  [LIBRARY_UPLOAD_PATH]: upload,
  [EDIT_PATH]: edit,
  [VERSION_PATH]: version,
  [`${LIBRARY_PATH}/folders`]: folders,
  [`${LIBRARY_PATH}/projects`]: projects,
  [`${LIBRARY_PATH}/collections`]: collections,
  ...Object.fromEntries(
    Object.entries(COST_POSTS).map(([path, change]): [string, Post] => [
      path,
      (ctx, deps, _request, { account }, form) =>
        change(libraryServiceFor(ctx, deps, account.id), form, logTo(ctx, deps, account.id)),
    ]),
  ),
  ...Object.fromEntries(
    Object.keys(BACKUP_POSTS).map((path): [string, Post] => [
      path,
      (ctx, deps, request, signedIn, form) =>
        postBackups(ctx, deps, request, signedIn, form, logTo(ctx, deps, signedIn.account.id)),
    ]),
  ),
  ...Object.fromEntries(
    AI_POSTS.map((path): [string, Post] => [
      path,
      (ctx, deps, request, signedIn, form) =>
        postAi(ctx, deps, request, signedIn, form, logTo(ctx, deps, signedIn.account.id)),
    ]),
  ),
  [SEARCH_PATH]: searchResponse,
  [SHARES_PATH]: shares,
  [TRASH_PATH]: trashPost,
  [CLEANUP_PATH]: cleanupPost,
};

const wantsJson = (request: Request): boolean =>
  request.headers.get("accept") === "application/json";

/** `form` is null when an upload was refused for its size. */
export async function handleLibraryPost(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  form: FormData | null,
): Promise<Response> {
  const { pathname } = new URL(request.url);
  try {
    if (!form) throw new LibraryError("upload_too_large", "");
    return await (POSTS[pathname] as Post)(ctx, deps, request, signedIn, form);
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    if (wantsJson(request)) {
      const { lang } = resolvePreferences(request).prefs;
      return json(error.status, { error: messagesFor(lang).library.problems[error.code] });
    }
    if (Object.hasOwn(COST_POSTS, pathname)) {
      return costsResponse(ctx, deps, request, signedIn, error.code);
    }
    const query = form ? backOf(form) : readQuery(new URLSearchParams());
    return libraryResponse(ctx, deps, request, signedIn, query, { code: error.code });
  }
}
