/**
 * Changes made on the media library tab, called by dashboard-routes.ts after
 * the session, Origin and CSRF checks.
 *
 *   POST /dashboard/library/upload    add a small file
 *   POST /dashboard/library/edit      change one or more files
 *   POST /dashboard/library/folders   create, rename or remove a folder
 *
 * A form gets a redirect, or the page with what went wrong. The page's script
 * asks for JSON and gets the changed files as markup.
 */

import { type AppContext, type AppDeps, type SignedIn, usageLedgerFor } from "../app-context.js";
import { json, redirect } from "../http-responses.js";
import { LibraryError } from "../library/library-errors.js";
import { editTarget } from "../library/library-organiser.js";
import { libraryServiceFor } from "../library/library-service.js";
import { MAX_DIRECT_UPLOAD_BYTES } from "../library/upload-input.js";
import { messagesFor } from "../pages/i18n.js";
import { itemHtml } from "../pages/library-items.js";
import { LIBRARY_PATH, type LibraryQuery, libraryHref, readQuery } from "../pages/library-query.js";
import type { NoticeCode } from "../pages/notice-codes.js";
import { resolvePreferences } from "../pages/preferences.js";
import { recordActivity } from "../usage/record-activity.js";
import { libraryResponse } from "./library-dashboard-routes.js";

export const LIBRARY_UPLOAD_PATH = `${LIBRARY_PATH}/upload`;
const EDIT_PATH = `${LIBRARY_PATH}/edit`;
const FOLDERS_PATH = `${LIBRARY_PATH}/folders`;
/** Room for the other form fields and the multipart framing around the file. */
const FORM_OVERHEAD_BYTES = 64 * 1024;

export const isLibraryPost = (pathname: string): boolean =>
  [LIBRARY_UPLOAD_PATH, EDIT_PATH, FOLDERS_PATH].includes(pathname);

/** A form that declares more than the file limit is refused without reading it. */
export function uploadTooLarge(request: Request): boolean {
  const declared = Number(request.headers.get("content-length") ?? Number.NaN);
  return !(declared <= MAX_DIRECT_UPLOAD_BYTES + FORM_OVERHEAD_BYTES);
}

/** The list the form was sent from. */
const backOf = (form: FormData): LibraryQuery =>
  readQuery(new URLSearchParams(String(form.get("back") ?? "")));

function savedAt(query: LibraryQuery, notice: NoticeCode): Response {
  const href = libraryHref(query);
  return redirect(`${href}${href.includes("?") ? "&" : "?"}notice=${notice}`);
}

type Post = (
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  form: FormData,
) => Promise<Response>;

function logTo(ctx: AppContext, deps: AppDeps, id: string) {
  return (kind: string, target: string) =>
    recordActivity(usageLedgerFor(ctx.env, deps, id), { actor: `dashboard:${id}`, kind, target });
}

const upload: Post = async (ctx, deps, _request, { account }, form) => {
  // Typed as text by the Workers types without the formdata_parser flag; a file field is a File.
  const file = form.get("file") as unknown;
  if (!(file instanceof File) || file.size === 0) throw new LibraryError("bad_request", "");
  const asset = await libraryServiceFor(ctx, deps, account.id).uploadFile(
    { name: file.name, ...(file.type ? { mime: file.type } : {}), source: "uploaded" },
    new Uint8Array(await file.arrayBuffer()),
  );
  await logTo(ctx, deps, account.id)("library.uploaded", asset.id);
  return redirect(`${LIBRARY_PATH}?notice=library-added`);
};

/** Fields a form may change. An empty one is left alone, but an empty list of tags clears them. */
const EDIT_FIELDS = [
  "name",
  "favorite",
  "rating",
  "color",
  "review",
  "folder_id",
  "tags",
  "add_tags",
  "remove_tags",
];

function changesOf(form: FormData): Record<string, string> {
  const quick = /^(favorite|review|rating):(\w+)$/.exec(String(form.get("quick") ?? ""));
  if (quick) return { [quick[1] as string]: quick[2] as string };
  const changes: Record<string, string> = {};
  for (const name of EDIT_FIELDS) {
    // A checkbox follows a hidden field with its unchecked value: the last one counts.
    const value = form.getAll(name).at(-1);
    if (typeof value === "string" && (value !== "" || name === "tags")) changes[name] = value;
  }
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

const folders: Post = async (ctx, deps, _request, { account }, form) => {
  const { organise } = libraryServiceFor(ctx, deps, account.id);
  const log = logTo(ctx, deps, account.id);
  const query = backOf(form);
  const id = form.get("folder_id");
  const name = form.get("name");
  switch (form.get("intent")) {
    case "create": {
      const folder = await organise.createFolder({ name, parent_id: form.get("parent_id") });
      await log("library.folder_created", folder.id);
      return savedAt(query, "folder-saved");
    }
    case "rename": {
      const folder = await organise.renameFolder(id, { name });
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
    const post = pathname === EDIT_PATH ? edit : pathname === FOLDERS_PATH ? folders : upload;
    return await post(ctx, deps, request, signedIn, form);
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    if (wantsJson(request)) {
      const { lang } = resolvePreferences(request).prefs;
      return json(error.status, { error: messagesFor(lang).library.problems[error.code] });
    }
    const query = form ? backOf(form) : readQuery(new URLSearchParams());
    return libraryResponse(ctx, deps, request, signedIn, query, { code: error.code });
  }
}
