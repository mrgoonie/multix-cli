/** What the pages about runs share: the signed-in account, its services and how a page or a problem is shown. */

import { toolEnvFor } from "../accounts/account-store.js";
import { errorResponse } from "../api/api-http.js";
import { workflowManager } from "../api/workflow-api-handlers.js";
import { type AppContext, type AppDeps, type SignedIn, usageLedgerFor } from "../app-context.js";
import { limitsFrom, secretValues, serverSettings } from "../config.js";
import { html, redirect } from "../http-responses.js";
import { type JobCaller, jobsContextFor } from "../jobs/job-context.js";
import type { JobOutput, JobStatus } from "../jobs/job-protocol.js";
import { LibraryError } from "../library/library-errors.js";
import { libraryServiceFor } from "../library/library-service.js";
import { CLIENT_ASSET_PATH } from "../pages/client-assets.js";
import { messagesFor } from "../pages/i18n.js";
import { withPreferenceCookies } from "../pages/preferences.js";
import type { FieldValues } from "../pages/run-fields.js";
import { RUN_PATH, type StateView, statePage } from "../pages/run-pages.js";
import { money } from "../pages/usage-format.js";
import { type UsagePageContext, usageShell } from "../pages/usage-shell.js";
import type { ProviderKeys } from "../provider-secret-names.js";
import { recordActivity } from "../usage/record-activity.js";
import { usagePageContext } from "./usage-dashboard-routes.js";

const CALLER: JobCaller = { source: "dashboard", clientId: "dashboard" };

export interface RunPage {
  ctx: AppContext;
  deps: AppDeps;
  request: Request;
  userId: string;
  keys: ProviderKeys;
  page: UsagePageContext;
  headers: Headers;
}

export async function openRunPage(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
): Promise<RunPage> {
  const { page, resolved } = await usagePageContext(ctx, request, signedIn);
  const userId = signedIn.account.id;
  return {
    ctx,
    deps,
    request,
    userId,
    keys: await ctx.accounts.providerKeys(userId),
    page,
    headers: withPreferenceCookies(resolved),
  };
}

export const jobsOf = (r: RunPage) =>
  jobsContextFor(r.ctx.env, r.ctx, r.userId, r.keys, r.deps, CALLER);
export const libraryOf = (r: RunPage) => libraryServiceFor(r.ctx, r.deps, r.userId, r.keys);
export const workflowsOf = (r: RunPage) => workflowManager(r.ctx, r.deps, r.userId, r.keys, CALLER);

export const show = (r: RunPage, body: string, status = 200) =>
  html(status, body, r.headers, {
    "script-src": `${r.ctx.origin}${CLIENT_ASSET_PATH}`,
    "img-src": "'self'",
    "media-src": "'self'",
    "connect-src": "'self'",
  });

/** The status and safe message the API would answer with; library problems in the reader's language. */
export async function problemOf(
  r: RunPage,
  error: unknown,
): Promise<{ status: number; text: string }> {
  const response = errorResponse(error, "dashboard_run", secretValues(r.keys));
  if (error instanceof LibraryError && error.code !== "bad_request") {
    const m = messagesFor(r.page.prefs.lang).library;
    return { status: response.status, text: m.problems[error.code] };
  }
  const { error: found } = (await response.json()) as { error: { message: string } };
  return { status: response.status, text: found.message };
}

/** Names to show beside references; one that leads nowhere is left to the run to refuse. */
export async function namesOf(r: RunPage, values: FieldValues): Promise<Record<string, string>> {
  const refs = Object.entries(values)
    .filter(([key]) => /^[iow]\./.test(key))
    .flatMap(([, value]) => value.split("\n").map((line) => line.trim()))
    .filter((ref) => ref.startsWith("multix://media/") || /^@\S+\/\S+$/.test(ref));
  const library = libraryOf(r);
  const found = await Promise.all(
    [...new Set(refs)].slice(0, 20).map((ref) =>
      library.get(ref).then(
        ({ name }): [string, string] => [ref, name],
        () => null,
      ),
    ),
  );
  return Object.fromEntries(found.filter((entry) => entry !== null));
}

/** Only what went wrong; the navigation leads back. */
export function problemPage({ page }: RunPage, warning: string): string {
  const { title } = messagesFor(page.prefs.lang).library;
  return usageShell({ ...page, notice: { warning } }, "library", { title }, "");
}

export const limitsOf = ({ ctx, keys }: RunPage) =>
  limitsFrom(toolEnvFor(serverSettings(ctx.env), keys));

/** The price range of an estimate, as clients get it. */
export function priceOf(estimate: unknown): { low: number | null; high: number | null } {
  const { low_usd: low, high_usd: high } = estimate as Record<
    "low_usd" | "high_usd",
    number | null
  >;
  return { low, high };
}

export const logRun = ({ ctx, deps, userId }: RunPage, kind: string, target: string) =>
  recordActivity(usageLedgerFor(ctx.env, deps, userId), {
    actor: `dashboard:${userId}`,
    kind,
    target,
  });

export const jobState = (payload: Record<string, unknown>): StateView => ({
  id: String(payload.job_id),
  status: payload.status as JobStatus,
  outputs: payload.outputs as JobOutput[],
  stdout: String(payload.stdout ?? ""),
  ...(payload.error || payload.status === "failed"
    ? // A command that ended by itself says why on its last lines.
      { error: String(payload.error || payload.stderr_tail) }
    : {}),
  ...(payload.note ? { note: String(payload.note) } : {}),
});

/** On to the page of a run that was started; an earlier result that was handed out is shown at once. */
export async function startedResponse(
  r: RunPage,
  answer: Record<string, unknown>,
): Promise<Response> {
  const reuse = answer.reuse as Record<string, unknown> | undefined;
  if (!reuse?.hit) {
    await logRun(r, "library.run_started", String(answer.job_id));
    return redirect(
      `${RUN_PATH}/${String(answer.job_id)}${reuse ? "?notice=library-not-reused" : ""}`,
    );
  }
  await logRun(r, "library.result_reused", String(answer.job_id));
  const { history: t } = messagesFor(r.page.prefs.lang);
  const usd = reuse.original_cost_usd as number | null;
  const cost = usd === null ? t.costUnknown : t.cost(money(usd), !!reuse.original_cost_estimated);
  return show(r, statePage(r.page, { ...jobState(answer), note: t.reuseHit(cost) }));
}
