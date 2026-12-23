/**
 * Usage dashboard tabs, called by dashboard-routes.ts for a signed-in session.
 *
 *   GET  /dashboard/overview                      last 30 days: KPIs, daily cost, budgets, balances
 *   GET  /dashboard/usage                         filters, KPIs, series, breakdowns, runs
 *   GET  /dashboard/usage/export?format=csv|json  the filtered runs as a download
 *   GET  /dashboard/budgets                       budgets, debug capture
 *   GET  /dashboard/traces                        list of runs
 *   GET  /dashboard/traces/{id}                   one run: timeline, facts, adjustments
 *   GET  /dashboard/activities                    activity log (verify=1 checks the chain)
 *   and the POSTs of usage-dashboard-posts.ts
 *
 * The ledger lives in the account's own Durable Object, so a run id from
 * another account is simply not found. POSTs arrive here after the Origin,
 * session and CSRF checks.
 */

import { type AppContext, type AppDeps, type SignedIn, usageLedgerFor } from "../app-context.js";
import { csrfToken } from "../auth/signed-cookies.js";
import { html, json, text } from "../http-responses.js";
import { ACTIVITY_KIND_PREFIXES, activitiesPage } from "../pages/activities-page.js";
import { type BudgetsView, budgetsPage } from "../pages/budgets-page.js";
import { messagesFor } from "../pages/i18n.js";
import { isNoticeCode } from "../pages/notice-codes.js";
import {
  type ResolvedPreferences,
  resolvePreferences,
  selfPath,
  withPreferenceCookies,
} from "../pages/preferences.js";
import { type TraceView, traceNotFoundPage, tracePage } from "../pages/trace-page.js";
import {
  type FilterView,
  RANGE_PRESETS,
  type Range,
  type RangePreset,
} from "../pages/usage-components.js";
import { usageOverviewPage } from "../pages/usage-overview-page.js";
import { tracesPage, usagePage } from "../pages/usage-page.js";
import {
  type UsageNotice,
  type UsagePageContext,
  type UsageTab,
  usageShell,
} from "../pages/usage-shell.js";
import { logEvent } from "../redaction.js";
import type { AccountUsageStub } from "../usage/account-usage.js";
import { FilterError, MAX_TZ_OFFSET, parseUsageFilter, toCsv } from "../usage/usage-queries.js";
import type { UsageFilter } from "../usage/usage-types.js";

const DAY = 86_400_000;
export const RUN_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const RANGE_MS: Record<RangePreset, number> = {
  "24h": DAY,
  "7d": 7 * DAY,
  "30d": 30 * DAY,
  "90d": 90 * DAY,
};

const USAGE_GET_PATHS = new Set([
  "/dashboard/overview",
  "/dashboard/usage",
  "/dashboard/usage/export",
  "/dashboard/budgets",
  "/dashboard/traces",
  "/dashboard/activities",
]);
const TRACE_PATH_RE = /^\/dashboard\/traces\/([^/]+)$/;

export function isUsageDashboardGet(pathname: string): boolean {
  return USAGE_GET_PATHS.has(pathname) || TRACE_PATH_RE.test(pathname);
}

/** One signed-in request to a usage tab: who asks, their ledger, how to render. */
export interface UsageRequest {
  usage: AccountUsageStub;
  actor: string;
  page: UsagePageContext;
  /** Preference cookies to store with the HTML response. */
  resolved: ResolvedPreferences;
}

/** An HTML response that also stores a language or theme just chosen. */
export function usageHtml(r: Pick<UsageRequest, "resolved">, body: string, status = 200): Response {
  return html(status, body, withPreferenceCookies(r.resolved));
}

/** The parts of a request every usage page needs; `here` only for a page a reload can show again. */
export async function usagePageContext(
  ctx: AppContext,
  request: Request,
  signedIn: SignedIn,
): Promise<{ page: UsagePageContext; resolved: ResolvedPreferences }> {
  const resolved = resolvePreferences(request);
  const code = new URL(request.url).searchParams.get("notice") ?? "";
  return {
    resolved,
    page: {
      prefs: resolved.prefs,
      here: request.method === "POST" ? undefined : selfPath(request),
      login: signedIn.account.login,
      avatarUrl: signedIn.account.avatarUrl,
      csrf: await csrfToken(ctx.sessionSecret, signedIn.session),
      notice: isNoticeCode(code) ? { code } : undefined,
    },
  };
}

export function tabOf(pathname: string): UsageTab {
  const segment = pathname.split("/")[2] ?? "";
  if (segment === "usage" || segment === "traces" || segment === "activities") return segment;
  return segment === "budgets" || segment === "debug-capture" ? "budgets" : "overview";
}

/** A tab with only its heading and why it has no data (no ledger, or the ledger failed). */
export function emptyTab(
  r: Pick<UsageRequest, "page" | "resolved">,
  tab: UsageTab,
  reason: "missing" | "unavailable",
  status = 200,
): Response {
  const t = messagesFor(r.page.prefs.lang).usage;
  return usageHtml(
    r,
    usageShell({ ...r.page, notice: { warning: t[reason] } }, tab, { title: t.nav[tab] }, ""),
    status,
  );
}

export function traceNotFound(r: UsageRequest): Response {
  return usageHtml(r, traceNotFoundPage(r.page), 404);
}

/** Minutes east of UTC from `tz`; 0 (UTC) without a usable value. */
function zoneFrom(params: URLSearchParams): number {
  const raw = params.get("tz") ?? "";
  const minutes = /^-?\d{1,3}$/.test(raw) ? Number(raw) : 0;
  return Math.abs(minutes) <= MAX_TZ_OFFSET ? minutes : 0;
}

/** Filters from the query; a `range` preset replaces from/to. Throws FilterError. */
function parseView(params: URLSearchParams, now: number): FilterView {
  const p = new URLSearchParams(params);
  const tz = zoneFrom(p);
  const preset = RANGE_PRESETS.find((r) => r === p.get("range"));
  if (preset) {
    p.set("from", String(now - RANGE_MS[preset]));
    p.set("to", String(now));
  }
  const range: Range = preset ?? (p.get("from") || p.get("to") ? "custom" : "30d");
  return { filter: parseUsageFilter(p, now, tz), range, tz };
}

/** Like parseView, but bad input falls back to the last 30 days and says why. */
function readView(params: URLSearchParams, now: number): { view: FilterView; error?: string } {
  try {
    return { view: parseView(params, now) };
  } catch (error) {
    if (!(error instanceof FilterError)) throw error;
    const filter = parseUsageFilter(new URLSearchParams(), now);
    return { view: { filter, range: "30d", tz: zoneFrom(params) }, error: error.message };
  }
}

async function eventPage(usage: AccountUsageStub, filter: UsageFilter, params: URLSearchParams) {
  const cursor = params.get("cursor") || null;
  const result = await usage.events(filter, cursor, 50);
  if (result.ok) return { events: { ...result.value, cursor } };
  const first = await usage.events(filter, null, 50);
  return {
    events: first.ok ? { ...first.value, cursor: null } : { items: [], next: null, cursor: null },
    error: result.error,
  };
}

async function exportResponse(
  { usage, actor }: UsageRequest,
  params: URLSearchParams,
  now: number,
): Promise<Response> {
  const format = params.get("format");
  if (format !== "csv" && format !== "json") return text(400, "format must be csv or json");
  let view: FilterView;
  try {
    view = parseView(params, now);
  } catch (error) {
    if (error instanceof FilterError) return text(400, error.message);
    throw error;
  }
  const { filter, tz } = view;
  const { items, truncated } = await usage.exportEvents(filter, actor, format);
  const day = (ms: number) => new Date(ms + tz * 60_000).toISOString().slice(0, 10);
  const filename = `multix-usage-${day(filter.from)}-to-${day(filter.to - 1)}.${format}`;
  const headers = {
    "content-disposition": `attachment; filename="${filename}"`,
    "x-multix-export-truncated": String(truncated),
  };
  if (format === "json") return json(200, { filter, truncated, items }, headers);
  return text(200, toCsv(items), { ...headers, "content-type": "text/csv; charset=utf-8" });
}

function activityQuery(params: URLSearchParams) {
  const kindParam = params.get("kind") ?? "";
  const kind = ACTIVITY_KIND_PREFIXES.find((k) => k === kindParam) ?? "";
  const q = (params.get("q") ?? "").trim().slice(0, 100);
  const day = (name: string) => {
    const raw = params.get(name) ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return undefined;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : undefined;
  };
  const toDay = day("to");
  const beforeRaw = params.get("before") ?? "";
  return {
    kind,
    q,
    from: day("from"),
    to: toDay === undefined ? undefined : toDay + DAY,
    before: /^\d{1,15}$/.test(beforeRaw) ? Number(beforeRaw) : undefined,
  };
}

export async function budgetsResponse(
  r: UsageRequest,
  extra: { status?: number; notice?: UsageNotice; draft?: BudgetsView["draft"] } = {},
): Promise<Response> {
  const [statuses, debugUntil] = await Promise.all([
    r.usage.budgets(),
    r.usage.debugCaptureUntil(),
  ]);
  const page = { ...r.page, notice: extra.notice ?? r.page.notice };
  return usageHtml(
    r,
    budgetsPage(page, { statuses, debugUntil, now: Date.now(), draft: extra.draft }),
    extra.status,
  );
}

export async function traceResponse(
  r: UsageRequest,
  id: string,
  extra: { status?: number; notice?: UsageNotice; tz?: number } & Pick<TraceView, "debugLog"> = {},
): Promise<Response> {
  const detail = RUN_ID_RE.test(id) ? await r.usage.event(id) : null;
  if (!detail) return traceNotFound(r);
  const page = { ...r.page, notice: extra.notice ?? r.page.notice };
  return usageHtml(
    r,
    tracePage(page, { detail, tz: extra.tz ?? 0, debugLog: extra.debugLog }),
    extra.status,
  );
}

async function renderGet(r: UsageRequest, url: URL): Promise<Response> {
  const now = Date.now();
  const { usage, page } = r;
  const { pathname, searchParams: params } = url;

  if (pathname === "/dashboard/overview") {
    const [summary, budgets, balances, ingestion] = await Promise.all([
      usage.summary({ from: now - 30 * DAY, to: now }, 0),
      usage.budgets(),
      usage.balances(),
      usage.ingestion(),
    ]);
    return usageHtml(r, usageOverviewPage(page, { summary, budgets, balances, ingestion }));
  }

  if (pathname === "/dashboard/usage/export") return exportResponse(r, params, now);

  if (pathname === "/dashboard/usage" || pathname === "/dashboard/traces") {
    const f = messagesFor(page.prefs.lang).usage.filter;
    const { view, error } = readView(params, now);
    const { events, error: pageError } = await eventPage(usage, view.filter, params);
    const warning = error ? f.error(error) : pageError ? f.pageError(pageError) : undefined;
    const context = warning ? { ...page, notice: { warning } } : page;
    if (pathname === "/dashboard/traces") {
      return usageHtml(r, tracesPage(context, { ...view, events }));
    }
    const summary = await usage.summary(view.filter, view.tz);
    return usageHtml(r, usagePage(context, { ...view, summary, events }));
  }

  if (pathname === "/dashboard/budgets") return budgetsResponse(r);

  if (pathname === "/dashboard/activities") {
    const query = activityQuery(params);
    const [list, verify] = await Promise.all([
      usage.activities({
        ...query,
        kind: query.kind || undefined,
        q: query.q || undefined,
        limit: 50,
      }),
      params.get("verify") === "1" ? usage.verifyActivities() : Promise.resolve(undefined),
    ]);
    return usageHtml(
      r,
      activitiesPage(page, {
        query,
        items: list.items,
        next: list.next,
        before: query.before,
        verify,
      }),
    );
  }

  return traceResponse(r, TRACE_PATH_RE.exec(pathname)?.[1] ?? "", { tz: zoneFrom(params) });
}

export async function handleUsageDashboardGet(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
): Promise<Response> {
  const url = new URL(request.url);
  const tab = tabOf(url.pathname);
  const { account } = signedIn;
  const usage = usageLedgerFor(ctx.env, deps, account.id);
  const base = await usagePageContext(ctx, request, signedIn);
  if (!usage) {
    if (url.pathname === "/dashboard/usage/export") {
      return text(503, "The usage ledger is not configured on this server.");
    }
    return emptyTab(base, tab, "missing");
  }
  try {
    return await renderGet({ ...base, usage, actor: `dashboard:${account.id}` }, url);
  } catch (error) {
    logEvent("error", "usage_dashboard_failed", {
      user: account.id,
      tab,
      error: error instanceof Error ? error.name : "unknown",
    });
    return emptyTab(base, tab, "unavailable", 503);
  }
}
