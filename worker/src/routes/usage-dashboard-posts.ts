/**
 * The usage dashboard's form POSTs, after the Origin, session and CSRF checks
 * of dashboard-routes.ts. A rejected form comes back with the ledger's
 * reason; an accepted one redirects with a notice code.
 *
 *   POST /dashboard/balances/refresh          read provider balances with the saved keys
 *   POST /dashboard/budgets                   create, update or delete a budget
 *   POST /dashboard/debug-capture             turn stderr capture on or off
 *   POST /dashboard/usage/delete              delete every usage record (confirm=1)
 *   POST /dashboard/traces/{id}/adjustments   add a refund, correction or billed amount
 *   POST /dashboard/traces/{id}/debug-log     show a captured stderr tail (logged)
 */

import { type AppContext, type AppDeps, type SignedIn, usageLedgerFor } from "../app-context.js";
import { redirect, text } from "../http-responses.js";
import { BUDGET_FORM_FIELDS, type BudgetFormValues } from "../pages/budgets-page.js";
import { messagesFor } from "../pages/i18n.js";
import type { NoticeCode } from "../pages/notice-codes.js";
import { logEvent } from "../redaction.js";
import { fetchProviderBalances } from "../usage/provider-balances.js";
import {
  RUN_ID_RE,
  type UsageRequest,
  budgetsResponse,
  emptyTab,
  tabOf,
  traceNotFound,
  traceResponse,
  usagePageContext,
} from "./usage-dashboard-routes.js";

const DAY = 86_400_000;
const BUDGET_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const USAGE_POST_PATHS = new Set([
  "/dashboard/balances/refresh",
  "/dashboard/budgets",
  "/dashboard/debug-capture",
  "/dashboard/usage/delete",
]);
const TRACE_POST_RE = /^\/dashboard\/traces\/([^/]+)\/(adjustments|debug-log)$/;

export function isUsageDashboardPost(pathname: string): boolean {
  return USAGE_POST_PATHS.has(pathname) || TRACE_POST_RE.test(pathname);
}

const back = (tab: string, notice: NoticeCode) => redirect(`/dashboard/${tab}?notice=${notice}`);

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/** Budget form fields as the ledger's budget input (validation happens in the ledger). */
function budgetInput(form: FormData): Record<string, unknown> {
  const period = field(form, "period");
  const reserve = field(form, "reserve_usd");
  const thresholds = field(form, "thresholds");
  const limit = field(form, "limit_usd");
  const unknownPrice = field(form, "unknown_price");
  const day = (name: string, plus = 0) => {
    const raw = field(form, name);
    return period === "custom" && /^\d{4}-\d{2}-\d{2}$/.test(raw)
      ? Date.parse(raw) + plus
      : undefined;
  };
  return {
    name: field(form, "name"),
    scope: field(form, "scope"),
    scopeValue: field(form, "scope_value") || undefined,
    period,
    windowStart: day("window_start"),
    windowEnd: day("window_end", DAY),
    limitUsd: limit === "" ? undefined : Number(limit),
    mode: field(form, "mode") || undefined,
    reserveUsd: reserve === "" ? null : Number(reserve),
    // Left to the ledger's default for the mode unless chosen.
    unknownPrice: unknownPrice === "" || unknownPrice === "auto" ? undefined : unknownPrice,
    thresholds:
      thresholds === ""
        ? undefined
        : thresholds
            .split(/[\s,;%]+/)
            .filter(Boolean)
            .map(Number),
  };
}

function budgetDraft(form: FormData): BudgetFormValues {
  const draft: BudgetFormValues = {};
  for (const name of BUDGET_FORM_FIELDS) draft[name] = field(form, name).slice(0, 200);
  return draft;
}

async function budgetPost(r: UsageRequest, form: FormData): Promise<Response> {
  const { usage, actor } = r;
  const m = messagesFor(r.page.prefs.lang).usage.budgets;
  const intent = field(form, "intent");
  if (intent === "create") {
    const created = await usage.createBudget(budgetInput(form), actor);
    if (created.ok) return back("budgets", "budget-created");
    return budgetsResponse(r, {
      status: 400,
      notice: { warning: m.notCreated(created.error) },
      draft: { values: budgetDraft(form) },
    });
  }
  if (intent !== "delete" && intent !== "update") return text(400, "Unknown budget action");
  const id = field(form, "id");
  if (!BUDGET_ID_RE.test(id)) return back("budgets", "budget-not-found");
  if (intent === "delete") {
    const removed = await usage.deleteBudget(id, actor);
    return back("budgets", removed ? "budget-deleted" : "budget-not-found");
  }
  const updated = await usage.updateBudget(id, budgetInput(form), actor);
  if (updated.ok) return back("budgets", updated.value ? "budget-updated" : "budget-not-found");
  return budgetsResponse(r, {
    status: 400,
    notice: { warning: m.notSaved(updated.error) },
    draft: { id, values: budgetDraft(form) },
  });
}

async function balancesPost(
  ctx: AppContext,
  { usage, actor }: UsageRequest,
  accountId: string,
): Promise<Response> {
  try {
    const keys = await ctx.accounts.providerKeys(accountId);
    const balances = await fetchProviderBalances(keys, ctx.fetch, Date.now());
    await usage.saveBalances(balances, actor);
    return back("overview", "balances-refreshed");
  } catch (error) {
    logEvent("warn", "balances_refresh_failed", {
      user: accountId,
      error: error instanceof Error ? error.name : "unknown",
    });
    return back("overview", "balances-failed");
  }
}

async function tracePost(
  r: UsageRequest,
  form: FormData,
  id: string,
  action: string,
): Promise<Response> {
  const { usage, actor } = r;
  if (!RUN_ID_RE.test(id)) return traceNotFound(r);
  if (action === "debug-log") {
    return traceResponse(r, id, { debugLog: await usage.readDebugLog(id, actor) });
  }
  const amount = field(form, "amount_usd");
  const result = await usage.adjust(
    id,
    {
      kind: field(form, "kind"),
      amountUsd: amount === "" ? undefined : Number(amount),
      reason: field(form, "reason"),
    },
    actor,
  );
  if (!result.ok) {
    const warning = messagesFor(r.page.prefs.lang).usage.trace.notAdjusted(result.error);
    return traceResponse(r, id, { status: 400, notice: { warning } });
  }
  return result.value ? back(`traces/${id}`, "adjusted") : traceNotFound(r);
}

export async function handleUsageDashboardPost(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  form: FormData,
): Promise<Response> {
  const { account } = signedIn;
  const { pathname } = new URL(request.url);
  const tab = tabOf(pathname);
  const usage = usageLedgerFor(ctx.env, deps, account.id);
  const base = await usagePageContext(ctx, request, signedIn);
  if (!usage) return emptyTab(base, tab, "missing", 503);
  const r: UsageRequest = { ...base, usage, actor: `dashboard:${account.id}` };
  try {
    switch (pathname) {
      case "/dashboard/balances/refresh":
        return await balancesPost(ctx, r, account.id);
      case "/dashboard/budgets":
        return await budgetPost(r, form);
      case "/dashboard/debug-capture": {
        const enabled = field(form, "enabled") === "1";
        await usage.setDebugCapture(enabled, r.actor);
        return back("budgets", enabled ? "debug-on" : "debug-off");
      }
      case "/dashboard/usage/delete":
        if (field(form, "confirm") !== "1") return back("usage", "usage-not-confirmed");
        await usage.deleteUsage(r.actor);
        return back("usage", "usage-deleted");
    }
    const trace = TRACE_POST_RE.exec(pathname);
    return await tracePost(r, form, trace?.[1] ?? "", trace?.[2] ?? "");
  } catch (error) {
    logEvent("error", "usage_dashboard_post_failed", {
      user: account.id,
      tab,
      error: error instanceof Error ? error.name : "unknown",
    });
    return emptyTab(base, tab, "unavailable", 503);
  }
}
