/**
 * Media library tab, called by dashboard-routes.ts for a signed-in session.
 *
 *   GET  /dashboard/library                files, newest first, with filters
 *   GET  /dashboard/library/{id}/open      redirect to a fresh link of one file
 *   POST /dashboard/library/upload         add a small file (after the Origin and CSRF checks)
 *
 * Same service and error codes as /api/v1/library; the page says what a code
 * means in the visitor's language.
 */

import { type AppContext, type AppDeps, type SignedIn, usageLedgerFor } from "../app-context.js";
import { html, redirect } from "../http-responses.js";
import { LibraryError, type LibraryErrorCode } from "../library/library-errors.js";
import { type LibraryService, libraryServiceFor } from "../library/library-service.js";
import { MAX_DIRECT_UPLOAD_BYTES } from "../library/upload-input.js";
import { messagesFor } from "../pages/i18n.js";
import {
  LIBRARY_FILTERS,
  LIBRARY_PATH,
  type LibraryPageView,
  libraryPage,
} from "../pages/library-page.js";
import { withPreferenceCookies } from "../pages/preferences.js";
import { type UsageNotice, usageShell } from "../pages/usage-shell.js";
import { logEvent } from "../redaction.js";
import { recordActivity } from "../usage/record-activity.js";
import { usagePageContext } from "./usage-dashboard-routes.js";

export const LIBRARY_UPLOAD_PATH = `${LIBRARY_PATH}/upload`;
const OPEN_RE = /^\/dashboard\/library\/([^/]+)\/open$/;
/** Room for the other form fields and the multipart framing around the file. */
const FORM_OVERHEAD_BYTES = 64 * 1024;

export function isLibraryGet(pathname: string): boolean {
  return pathname === LIBRARY_PATH || OPEN_RE.test(pathname);
}

/** A form that declares more than the file limit is refused without reading it. */
export function uploadTooLarge(request: Request): boolean {
  const declared = Number(request.headers.get("content-length") ?? Number.NaN);
  return !(declared <= MAX_DIRECT_UPLOAD_BYTES + FORM_OVERHEAD_BYTES);
}

async function pageView(library: LibraryService, params: URLSearchParams) {
  const filter: LibraryPageView["filter"] = {};
  for (const name of LIBRARY_FILTERS) {
    const value = params.get(name)?.trim();
    if (value) filter[name] = value;
  }
  const cursor = params.get("cursor") ?? undefined;
  const [status, page] = await Promise.all([library.status(), library.list({ ...filter, cursor })]);
  return {
    filter,
    assets: page.assets,
    next: page.next_cursor,
    paged: cursor !== undefined,
    storageConfigured: status.storage.configured,
    pendingJobs: status.indexing.pending_jobs,
  };
}

/** The list, or only the reason when the library itself cannot be read. */
async function listResponse(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  params: URLSearchParams,
  problem?: LibraryErrorCode,
): Promise<Response> {
  const { page, resolved } = await usagePageContext(ctx, request, signedIn);
  const m = messagesFor(page.prefs.lang).library;
  const warning = (code: LibraryErrorCode): UsageNotice => ({ warning: m.problems[code] });
  const status = problem ? new LibraryError(problem, "").status : 200;
  const headers = withPreferenceCookies(resolved);
  try {
    const library = libraryServiceFor(ctx, deps, signedIn.account.id);
    let view: LibraryPageView;
    let shown = problem;
    try {
      view = await pageView(library, params);
    } catch (error) {
      if (!(error instanceof LibraryError) || error.code !== "bad_request") throw error;
      shown = error.code;
      view = await pageView(library, new URLSearchParams());
    }
    const notice = shown ? warning(shown) : page.notice;
    return html(status, libraryPage({ ...page, notice }, view), headers);
  } catch (error) {
    if (!(error instanceof LibraryError)) {
      logEvent("error", "library_dashboard_failed", {
        user: signedIn.account.id,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    const known = error instanceof LibraryError ? error : new LibraryError("unavailable", "");
    const body = usageShell(
      { ...page, notice: warning(known.code) },
      "library",
      { title: m.title },
      "",
    );
    return html(known.status, body, headers);
  }
}

export async function handleLibraryGet(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
): Promise<Response> {
  const url = new URL(request.url);
  const id = OPEN_RE.exec(url.pathname)?.[1];
  if (!id) return listResponse(ctx, deps, request, signedIn, url.searchParams);
  try {
    const { url: link } = await libraryServiceFor(ctx, deps, signedIn.account.id).download(id);
    return redirect(link, { "referrer-policy": "no-referrer" });
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    return listResponse(ctx, deps, request, signedIn, new URLSearchParams(), error.code);
  }
}

/** `form` is null when the request was refused for its size. */
export async function handleLibraryUpload(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  form: FormData | null,
): Promise<Response> {
  const { id } = signedIn.account;
  try {
    const library = libraryServiceFor(ctx, deps, id);
    if (!form) throw new LibraryError("upload_too_large", "");
    // Typed as text by the Workers types without the formdata_parser flag; a file field is a File.
    const file = form.get("file") as unknown;
    if (!(file instanceof File) || file.size === 0) throw new LibraryError("bad_request", "");
    const asset = await library.uploadFile(
      { name: file.name, ...(file.type ? { mime: file.type } : {}), source: "uploaded" },
      new Uint8Array(await file.arrayBuffer()),
    );
    await recordActivity(usageLedgerFor(ctx.env, deps, id), {
      actor: `dashboard:${id}`,
      kind: "library.uploaded",
      target: asset.id,
    });
    return redirect(`${LIBRARY_PATH}?notice=library-added`);
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    return listResponse(ctx, deps, request, signedIn, new URLSearchParams(), error.code);
  }
}
