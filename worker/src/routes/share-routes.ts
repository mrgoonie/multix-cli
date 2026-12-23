/**
 * Public links, for visitors who are not signed in.
 *
 *   GET  /share/{link}              the files, or a form for the password
 *   POST /share/{link}              the password; opens the link in this browser
 *   GET  /share/{link}/{file}       one file or a part of it; `?download=1` to save it
 *
 * Every request, for a page or for a part of a video, asks the account's
 * library whether the link still works before anything is read from the
 * bucket. Nothing may be stored in a cache, conditional requests get the full
 * answer, and bytes come from this server: no answer has an address of the
 * bucket. A link that never existed, expired or was revoked gets the same 404.
 */

import { accountAllowed } from "../accounts/allowlist.js";
import { type AppContext, type AppDeps, libraryIndexFor, sameOriginPost } from "../app-context.js";
import { readCookie, setCookie, sign, verify } from "../auth/signed-cookies.js";
import { BodyTooLargeError, readBodyLimited } from "../http-guards.js";
import { html, redirect, text } from "../http-responses.js";
import type { AccountLibraryStub } from "../library/account-library.js";
import { LibraryError } from "../library/library-errors.js";
import type { ConnectedStorage } from "../library/library-reconciler.js";
import { accountStorage, libraryServiceFor } from "../library/library-service.js";
import { MAX_SHARE_PASSWORD_CHARS } from "../library/library-sharing.js";
import { type AssetView, assetView } from "../library/library-views.js";
import { MAX_PREVIEW_BYTES, previewOf } from "../library/preview-types.js";
import { SHARE_PATH, readShareToken } from "../library/share-link.js";
import type { SharedPage } from "../library/share-types.js";
import {
  type ResolvedPreferences,
  resolvePreferences,
  selfPath,
  withPreferenceCookies,
} from "../pages/preferences.js";
import { shareGonePage, shareLockedPage, sharePage } from "../pages/share-page.js";
import { logEvent } from "../redaction.js";
import { attachmentHeader } from "../storage/r2-client.js";
import { storedFileResponse } from "./stored-file-response.js";

const PATH_RE = /^\/share\/([A-Za-z0-9_-]+)(?:\/([0-9a-f]{16}))?$/;
/** How long a browser keeps a password-protected link open. */
const UNLOCKED_SECONDS = 12 * 3600;
const MAX_FORM_BYTES = 4_096;
const MAX_PAGE = 1_000_000;
/** On every answer: links are secrets, so no search engine and no cache may keep them. */
const SHARE_HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };

export const isSharePath = (pathname: string): boolean => pathname.startsWith(`${SHARE_PATH}/`);

interface Visit {
  userId: string;
  tokenHash: string;
  index: AccountLibraryStub;
  /** The link this browser gave the password of; the library checks that it is this one. */
  unlocked: string | null;
  cookie: string;
}

/** Null when no account of this server has such a link to look up. */
async function visitOf(
  app: AppContext,
  deps: AppDeps,
  request: Request,
  token: string,
): Promise<Visit | null> {
  const link = await readShareToken(app.encryptionKey, token);
  if (!link) return null;
  const account = await app.accounts.get(link.userId);
  if (!account || !(await accountAllowed(app.env, account))) return null;
  const index = libraryIndexFor(app.env, deps, link.userId);
  if (!index) return null;
  const cookie = `__Host-multix-share-${link.tokenHash.slice(0, 16)}`;
  const opened = await verify<{ id: string }>(
    app.sessionSecret,
    "share",
    readCookie(request, cookie),
  );
  return { ...link, index, cookie, unlocked: opened?.id ?? null };
}

const page = (
  status: number,
  body: string,
  resolved: ResolvedPreferences,
  headers: Record<string, string> = {},
): Response => {
  const all = withPreferenceCookies(resolved, { ...SHARE_HEADERS, ...headers });
  return html(status, body, all, { "img-src": "'self'", "media-src": "'self'" });
};
const plain = (status: number, body: string, headers: Record<string, string> = {}) =>
  text(status, body, { ...SHARE_HEADERS, ...headers });
const gone = () => plain(404, "Not Found");

function filesPage(
  shown: Extract<SharedPage, { state: "open" }>,
  storage: ConnectedStorage | null,
  resolved: ResolvedPreferences,
  request: Request,
  number: number,
): Response {
  const { pathname } = new URL(request.url);
  const at = (n: number) => (n === 1 ? pathname : `${pathname}?page=${n}`);
  const view = {
    title: shown.title,
    files: shown.files.map(({ item, asset }) => ({
      href: `${pathname}/${item}`,
      file: assetView(asset, storage),
    })),
    previous: number > 1 ? at(number - 1) : null,
    next: shown.more ? at(number + 1) : null,
  };
  return page(200, sharePage(view, resolved.prefs, selfPath(request)), resolved);
}

async function visitPage(
  app: AppContext,
  visit: Visit | null,
  request: Request,
): Promise<Response> {
  const resolved = resolvePreferences(request);
  const { pathname, searchParams } = new URL(request.url);
  const asked = searchParams.get("page") ?? "1";
  const number = /^[1-9]\d{0,6}$/.test(asked) ? Math.min(Number(asked), MAX_PAGE) : 1;
  const shown = visit
    ? await visit.index.sharedPage(visit.tokenHash, visit.unlocked, number)
    : ({ state: "gone" } as const);
  if (shown.state === "gone") {
    return page(404, shareGonePage(resolved.prefs, selfPath(request)), resolved);
  }
  if (shown.state === "locked") {
    return page(401, shareLockedPage(pathname, resolved.prefs), resolved);
  }
  const storage = await accountStorage(app, (visit as Visit).userId);
  return filesPage(shown, storage, resolved, request, number);
}

async function visitFile(
  app: AppContext,
  deps: AppDeps,
  visit: Visit | null,
  request: Request,
  item: string,
): Promise<Response> {
  if (!visit) return gone();
  const found = await visit.index.sharedItem(visit.tokenHash, visit.unlocked, item);
  if (found.state === "gone") return gone();
  if (found.state === "locked") return plain(401, "Password needed");
  const library = libraryServiceFor(app, deps, visit.userId);
  const file: AssetView = assetView(found.file.asset, await accountStorage(app, visit.userId));
  if (file.status !== "ready") return plain(410, "This file is not available right now");
  const preview = previewOf(file);
  const save = !preview || new URL(request.url).searchParams.has("download");
  const response = await storedFileResponse(request, {
    // A type that is not on the list could run code here, so it is only ever saved.
    type: preview?.type ?? "application/octet-stream",
    bytes: file.bytes,
    limit: preview ? MAX_PREVIEW_BYTES[preview.family] : Number.POSITIVE_INFINITY,
    disposition: save ? attachmentHeader(file.name) : "inline",
    cacheControl: SHARE_HEADERS["cache-control"],
    read: async (range) => (await library.read(file.id, range, file.version)).body,
  });
  response.headers.set("x-robots-tag", SHARE_HEADERS["x-robots-tag"]);
  return response;
}

async function openWithPassword(
  app: AppContext,
  visit: Visit | null,
  request: Request,
): Promise<Response> {
  if (!sameOriginPost(app, request)) return plain(403, "Forbidden");
  const { pathname } = new URL(request.url);
  const form = new URLSearchParams(await readBodyLimited(request, MAX_FORM_BYTES));
  const password = (form.get("password") ?? "").slice(0, MAX_SHARE_PASSWORD_CHARS + 1);
  const resolved = resolvePreferences(request);
  const answer = visit
    ? await visit.index.unlockShare(visit.tokenHash, password)
    : ({ state: "gone" } as const);
  switch (answer.state) {
    case "gone":
      return page(404, shareGonePage(resolved.prefs, pathname), resolved);
    case "wrong":
      return page(401, shareLockedPage(pathname, resolved.prefs, { wrong: true }), resolved);
    case "busy": {
      const seconds = Math.max(1, Math.ceil((answer.retryAt - Date.now()) / 1000));
      const problem = { busyMinutes: Math.ceil(seconds / 60) };
      return page(429, shareLockedPage(pathname, resolved.prefs, problem), resolved, {
        "retry-after": String(seconds),
      });
    }
    case "open": {
      const value = await sign(app.sessionSecret, "share", { id: answer.id }, UNLOCKED_SECONDS);
      const { cookie } = visit as Visit;
      return redirect(pathname, { "set-cookie": setCookie(cookie, value, UNLOCKED_SECONDS) });
    }
  }
}

export async function handleShare(
  app: AppContext,
  deps: AppDeps,
  request: Request,
): Promise<Response> {
  const [, token, item] = PATH_RE.exec(new URL(request.url).pathname) ?? [];
  const read = request.method === "GET" || request.method === "HEAD";
  if (!read && (request.method !== "POST" || item)) {
    return plain(405, "Method Not Allowed", { allow: item ? "GET, HEAD" : "GET, HEAD, POST" });
  }
  const visit = token ? await visitOf(app, deps, request, token) : null;
  try {
    if (!read) return await openWithPassword(app, visit, request);
    if (item) return await visitFile(app, deps, visit, request, item);
    return await visitPage(app, visit, request);
  } catch (error) {
    if (error instanceof BodyTooLargeError) return plain(413, "Payload Too Large");
    // What went wrong with the owner's bucket is not for visitors.
    if (error instanceof LibraryError) {
      if (error.code === "not_found" || error.code === "version_not_found") return gone();
      const status = error.code === "file_missing" ? 410 : 502;
      return plain(status, "This file is not available right now");
    }
    logEvent("error", "share_failed", { error: error instanceof Error ? error.name : "unknown" });
    return plain(500, "Something went wrong");
  }
}
