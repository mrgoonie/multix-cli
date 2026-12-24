/**
 * Media library tab, called by dashboard-routes.ts for a signed-in session.
 *
 *   GET  /dashboard/library                files, folders and, with ?file=, one file's details
 *   GET  /dashboard/library?part=…         `items` or `file` alone as JSON, for the page's script
 *   GET  /dashboard/library/{id}/open      redirect to a fresh link of one file
 *   GET  /dashboard/library/{id}/preview   the file itself or a part of it, for this page to show
 *   GET  /dashboard/library/{id}/history   its versions, the runs that made it and that used it
 *   GET  /dashboard/library/shares         the public links
 *   GET  /dashboard/library/trash, …/cleanup  see library-trash-routes.ts
 *   GET  /dashboard/library/compare?a=&b=  two files or versions side by side
 *   GET  /dashboard/library/costs          what files cost (library-costs-dashboard.ts)
 *   GET  /dashboard/library/backups        see library-backups-dashboard.ts
 *   GET  /dashboard/library/ai             see library-ai-dashboard.ts
 *   GET  /dashboard/library/search         see library-search-dashboard.ts
 *
 * Same service and error codes as /api/v1/library; the page says what a code
 * means in the visitor's language. Changes are in library-dashboard-posts.ts.
 */

import type { AppContext, AppDeps, SignedIn } from "../app-context.js";
import { html, json, redirect } from "../http-responses.js";
import { LibraryError, type LibraryErrorCode } from "../library/library-errors.js";
import { type LibraryService, libraryServiceFor } from "../library/library-service.js";
import { CLIENT_ASSET_PATH, VIEWER_FRAME_PATH } from "../pages/client-assets.js";
import { COMPARE_PATH, comparePage, historyPage } from "../pages/history-pages.js";
import { messagesFor } from "../pages/i18n.js";
import { AI_PATH } from "../pages/library-ai-page.js";
import { BACKUPS_PATH } from "../pages/library-backups-page.js";
import { COSTS_PATH } from "../pages/library-costs-page.js";
import { detailHtml } from "../pages/library-detail.js";
import type { LibraryPlaces } from "../pages/library-groups.js";
import { type LibraryPageView, itemsPart, libraryPage } from "../pages/library-page.js";
import { LIBRARY_PATH, type LibraryQuery, readQuery } from "../pages/library-query.js";
import { SEARCH_PATH } from "../pages/library-search-page.js";
import { SHARES_PATH, type SharesView, sharesPage } from "../pages/library-shares.js";
import { CLEANUP_PATH, TRASH_PATH } from "../pages/library-trash.js";
import { withPreferenceCookies } from "../pages/preferences.js";
import { type UsageNotice, usageShell } from "../pages/usage-shell.js";
import { logEvent } from "../redaction.js";
import { aiResponse } from "./library-ai-dashboard.js";
import { backupsResponse } from "./library-backups-dashboard.js";
import { costsResponse } from "./library-costs-dashboard.js";
import { previewResponse } from "./library-preview.js";
import { searchResponse } from "./library-search-dashboard.js";
import { cleanupResponse, trashResponse } from "./library-trash-routes.js";
import { usagePageContext } from "./usage-dashboard-routes.js";

const FILE_RE = /^\/dashboard\/library\/([^/]+)\/(open|preview|history)$/;

export function isLibraryGet(pathname: string): boolean {
  const pages = [LIBRARY_PATH, COMPARE_PATH, SHARES_PATH, TRASH_PATH, CLEANUP_PATH];
  const more = [COSTS_PATH, BACKUPS_PATH, AI_PATH, SEARCH_PATH];
  return [...pages, ...more].includes(pathname) || FILE_RE.test(pathname);
}

/** What the page shows instead of plain success. */
export interface PageProblem {
  code?: LibraryErrorCode;
  message?: string;
  /** Files that were not changed, by id. */
  files?: ReadonlyMap<string, string>;
}

async function placesOf({ organise }: LibraryService): Promise<LibraryPlaces> {
  const [{ folders }, { projects }, { collections }] = await Promise.all([
    organise.folders(),
    organise.projects(),
    organise.collections(),
  ]);
  return { folders, projects, collections };
}

async function pageView(library: LibraryService, query: LibraryQuery): Promise<LibraryPageView> {
  const [status, page, places, { tags }, detail] = await Promise.all([
    library.status(),
    library.list({ ...query.filter, cursor: query.cursor }),
    placesOf(library),
    library.organise.tags(),
    query.file ? library.get(query.file) : null,
  ]);
  return {
    query,
    assets: page.assets,
    next: page.next_cursor,
    places,
    tags: tags.map(({ tag }) => tag),
    detail,
    problems: new Map(),
    storageConfigured: status.storage.configured,
    originalsPublic: status.storage.public,
    pendingJobs: status.indexing.pending_jobs,
  };
}

/** The page, or only the reason when the library itself cannot be read. */
export async function libraryResponse(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  query: LibraryQuery,
  problem: PageProblem = {},
): Promise<Response> {
  const { page, resolved } = await usagePageContext(ctx, request, signedIn);
  const m = messagesFor(page.prefs.lang).library;
  const warning = (code: LibraryErrorCode): UsageNotice => ({ warning: m.problems[code] });
  const headers = withPreferenceCookies(resolved);
  let { code } = problem;
  const status = code ? new LibraryError(code, "").status : 200;
  try {
    const library = libraryServiceFor(ctx, deps, signedIn.account.id);
    let view: LibraryPageView;
    try {
      view = await pageView(library, query);
    } catch (error) {
      // A filter nobody can apply, or details of a file that is gone: show the rest.
      const { code: found } = error instanceof LibraryError ? error : { code: undefined };
      const gone = found === "not_found" && query.file;
      if (found !== "bad_request" && found !== "collection_not_found" && !gone) throw error;
      code ??= found;
      const rest = found === "not_found" ? query.filter : {};
      view = await pageView(library, { filter: rest, view: query.view });
    }
    if (problem.files) view.problems = problem.files;
    const notice = problem.message
      ? { warning: problem.message }
      : code
        ? warning(code)
        : page.notice;
    return html(status, libraryPage({ ...page, notice }, view), headers, {
      "script-src": `${ctx.origin}${CLIENT_ASSET_PATH}`,
      "img-src": "'self'",
      "media-src": "'self'",
      "frame-src": `${ctx.origin}${VIEWER_FRAME_PATH}`,
      "connect-src": "'self'",
    });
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

/** Parts of the page for its script, as the same markup in JSON. */
async function partResponse(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  query: LibraryQuery,
  part: string,
): Promise<Response> {
  const { page } = await usagePageContext(ctx, request, signedIn);
  const { prefs, csrf } = page;
  const m = messagesFor(prefs.lang).library;
  try {
    const library = libraryServiceFor(ctx, deps, signedIn.account.id);
    if (part === "file") {
      const [asset, places] = await Promise.all([library.get(query.file), placesOf(library)]);
      return json(200, { html: detailHtml(asset, { query, places, csrf, m, lang: prefs.lang }) });
    }
    const list = await library.list({ ...query.filter, cursor: query.cursor });
    const view = { query, assets: list.assets, next: list.next_cursor, problems: new Map() };
    return json(200, itemsPart(view, prefs));
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    return json(error.status, { error: m.problems[error.code] });
  }
}

/** The history of a file, or two files side by side when there is no `id`. */
async function historyResponse(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  id: string | undefined,
): Promise<Response> {
  const { page, resolved } = await usagePageContext(ctx, request, signedIn);
  const params = new URL(request.url).searchParams;
  const { lineage, costs } = libraryServiceFor(ctx, deps, signedIn.account.id);
  try {
    let body: string;
    if (id) {
      const version = params.get("version") ?? undefined;
      const [graph, versions, cost] = await Promise.all([
        lineage.graph(id, { version }),
        lineage.versions(id),
        // The history itself does not depend on the usage records.
        costs
          .ofFile(id, { version })
          .catch(() => null),
      ]);
      body = historyPage(page, { graph, versions, cost });
    } else {
      const [a, b] = [params.get("a")?.trim(), params.get("b")?.trim()];
      body = comparePage(page, await lineage.compare({ a, b }));
    }
    return html(200, body, withPreferenceCookies(resolved), {
      "img-src": "'self'",
      "media-src": "'self'",
    });
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    const m = messagesFor(page.prefs.lang).library;
    const notice = { warning: m.problems[error.code] };
    const body = usageShell({ ...page, notice }, "library", { title: m.title }, "");
    return html(error.status, body, withPreferenceCookies(resolved));
  }
}

/** The public links; `created` shows a new one, which no later request can do again. */
export async function sharesResponse(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  view: Omit<SharesView, "shares"> = {},
): Promise<Response> {
  const { page, resolved } = await usagePageContext(ctx, request, signedIn);
  const { shares } = await libraryServiceFor(ctx, deps, signedIn.account.id).sharing.list();
  // Reloading the page of a new link would lose it, so that page has no switches.
  const shown = view.created ? { ...page, here: undefined } : page;
  return html(200, sharesPage(shown, { ...view, shares }), withPreferenceCookies(resolved));
}

export async function handleLibraryGet(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const [, id, action] = FILE_RE.exec(pathname) ?? [];
  const query = readQuery(searchParams);
  if (pathname === AI_PATH) return aiResponse(ctx, deps, request, signedIn);
  if (pathname === SEARCH_PATH) return searchResponse(ctx, deps, request, signedIn);
  if (pathname === BACKUPS_PATH) return backupsResponse(ctx, deps, request, signedIn);
  if (pathname === COSTS_PATH) return costsResponse(ctx, deps, request, signedIn);
  if (pathname === COMPARE_PATH || action === "history") {
    return historyResponse(ctx, deps, request, signedIn, id);
  }
  if ([SHARES_PATH, TRASH_PATH, CLEANUP_PATH].includes(pathname)) {
    try {
      if (pathname === TRASH_PATH) return await trashResponse([ctx, deps, request, signedIn]);
      if (pathname === CLEANUP_PATH) return await cleanupResponse([ctx, deps, request, signedIn]);
      return await sharesResponse(ctx, deps, request, signedIn);
    } catch (error) {
      if (!(error instanceof LibraryError)) throw error;
      return libraryResponse(ctx, deps, request, signedIn, query, { code: error.code });
    }
  }
  if (!id) {
    const part = searchParams.get("part");
    return part
      ? partResponse(ctx, deps, request, signedIn, query, part)
      : libraryResponse(ctx, deps, request, signedIn, query);
  }
  try {
    const library = libraryServiceFor(ctx, deps, signedIn.account.id);
    if (action === "preview") return await previewResponse(library, id, request);
    const { url: link } = await library.download(id, {
      version: searchParams.get("version") ?? undefined,
    });
    return redirect(link, { "referrer-policy": "no-referrer" });
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    if (action === "preview") return json(error.status, { error: error.code });
    const { code } = error;
    return libraryResponse(ctx, deps, request, signedIn, readQuery(new URLSearchParams()), {
      code,
    });
  }
}
