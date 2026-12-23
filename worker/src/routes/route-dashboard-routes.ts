/**
 * GET /dashboard/routes: compare provider routes for a signed-in account with
 * its own keys, ledger and this server's caps. It reads only, so it needs no
 * CSRF token; it also works on a server without a usage ledger.
 */

import { MultixError, ValidationError } from "../../../src/core/errors.js";
import { PORTABLE_MODELS } from "../../../src/routing/route-models.js";
import { ROUTE_POLICIES, ROUTE_TASKS } from "../../../src/routing/route-types.js";
import { toolEnvFor } from "../accounts/account-store.js";
import { type AppContext, type AppDeps, type SignedIn, usageLedgerFor } from "../app-context.js";
import { limitsFrom, serverSettings } from "../config.js";
import { type RouteInput, planRoute } from "../jobs/route-runner.js";
import { ROUTE_FORM_FIELDS, type RouteFormValues, routesPage } from "../pages/routes-page.js";
import { usageHtml, usagePageContext } from "./usage-dashboard-routes.js";

export const ROUTES_PATH = "/dashboard/routes";

function formValues(params: URLSearchParams): RouteFormValues {
  const out: RouteFormValues = {};
  for (const name of ROUTE_FORM_FIELDS) {
    const value = params.get(name)?.trim().slice(0, 64);
    if (value) out[name] = value;
  }
  return out;
}

function number(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const text = value.replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(text)) throw new ValidationError(`${name} must be a number`);
  return Number(text);
}

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[], fallback: T): T {
  return allowed.find((a) => a === value) ?? fallback;
}

/** The form in the planner's terms; the planner itself checks names and settings. */
function routeInput(v: RouteFormValues): RouteInput {
  const model = PORTABLE_MODELS.find((m) => m.id === v.model) ?? PORTABLE_MODELS[0];
  return {
    task: oneOf(v.task, ROUTE_TASKS, "video"),
    model: model?.id ?? "",
    duration_s: number(v.duration_s, "duration"),
    resolution: v.resolution,
    aspect_ratio: v.aspect_ratio,
    ...(v.audio === "on" || v.audio === "off" ? { audio: v.audio === "on" } : {}),
    policy: oneOf(v.policy, ROUTE_POLICIES, "price"),
    providers: v.providers?.split(","),
    max_cost_usd: number(v.max_cost_usd, "cap"),
    cost_policy: "estimate",
  };
}

export async function handleRoutesPage(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
): Promise<Response> {
  const values = formValues(new URL(request.url).searchParams);
  const base = await usagePageContext(ctx, request, signedIn);
  const { id } = signedIn.account;
  const keys = await ctx.accounts.providerKeys(id);
  const limits = limitsFrom(toolEnvFor(serverSettings(ctx.env), keys));
  const view = { values, fallback: limits.routeFallback };
  if (Object.keys(values).length === 0) return usageHtml(base, routesPage(base.page, view));
  try {
    const { plan } = await planRoute(routeInput(values), {
      keys,
      limits,
      usage: usageLedgerFor(ctx.env, deps, id),
    });
    return usageHtml(base, routesPage(base.page, { ...view, plan }));
  } catch (error) {
    if (!(error instanceof MultixError)) throw error;
    const page = { ...base.page, notice: { warning: error.message } };
    return usageHtml(base, routesPage(page, view), 400);
  }
}
