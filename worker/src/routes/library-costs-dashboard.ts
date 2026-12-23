/**
 * The costs page of the media library, called by library-dashboard-routes.ts.
 *
 *   GET  /dashboard/library/costs         costs of a period, alerts, unused files
 *   POST /dashboard/library/costs/alerts  create or delete an alert
 *   POST /dashboard/library/costs/rate    what storage costs in the connected bucket
 */

import type { AppContext, AppDeps, SignedIn } from "../app-context.js";
import { html, redirect } from "../http-responses.js";
import { LibraryError, type LibraryErrorCode } from "../library/library-errors.js";
import { type LibraryService, libraryServiceFor } from "../library/library-service.js";
import { messagesFor } from "../pages/i18n.js";
import {
  ALERTS_PATH,
  COSTS_PATH,
  type CostsView,
  RATE_PATH,
  inGigabytes,
  libraryCostsPage,
} from "../pages/library-costs-page.js";
import type { NoticeCode } from "../pages/notice-codes.js";
import { withPreferenceCookies } from "../pages/preferences.js";
import { usagePageContext } from "./usage-dashboard-routes.js";

const UNUSED_SHOWN = 10;

async function viewOf(library: LibraryService, params: URLSearchParams): Promise<CostsView> {
  const query = Object.fromEntries(params);
  const [report, { alerts }, unused, { projects }, rate] = await Promise.all([
    library.costs.report({ from: query.from, to: query.to, by: query.by }),
    library.watch.alerts(),
    library.watch.unused({ limit: UNUSED_SHOWN }),
    library.organise.projects(),
    library.watch.storageRate(),
  ]);
  return { report, alerts, unused, projects, rate };
}

/** `problem`: what stopped a change on this page. */
export async function costsResponse(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  problem?: LibraryErrorCode,
): Promise<Response> {
  const { page, resolved } = await usagePageContext(ctx, request, signedIn);
  const { problems } = messagesFor(page.prefs.lang).library;
  const answer = (code: LibraryErrorCode | undefined, view: CostsView | null) =>
    html(
      code ? new LibraryError(code, "").status : 200,
      libraryCostsPage(code ? { ...page, notice: { warning: problems[code] } } : page, view),
      withPreferenceCookies(resolved),
    );
  try {
    const library = libraryServiceFor(ctx, deps, signedIn.account.id);
    const params = problem ? new URLSearchParams() : new URL(request.url).searchParams;
    try {
      return answer(problem, await viewOf(library, params));
    } catch (error) {
      if (!(error instanceof LibraryError) || error.code !== "bad_request") throw error;
      // A period nobody can show: say so above the usual one.
      return answer(error.code, await viewOf(library, new URLSearchParams()));
    }
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    return answer(error.code, null);
  }
}

const savedAt = (notice: NoticeCode, part = "") =>
  redirect(`${COSTS_PATH}?notice=${notice}${part}`);

type Log = (kind: string, target: string) => Promise<void>;

async function changeAlert({ watch }: LibraryService, form: FormData, log: Log) {
  if (form.get("intent") === "delete") {
    const { id } = await watch.deleteAlert(form.get("id"));
    await log("library.cost_alert_deleted", id);
    return savedAt("cost-alert-deleted", "#alerts");
  }
  const metric = String(form.get("metric") ?? "");
  const limit = Number(form.get("threshold"));
  const alert = await watch.saveAlert(null, {
    name: form.get("name"),
    metric,
    threshold: inGigabytes(metric) ? limit * 1e9 : limit,
    days: form.get("days"),
    project_id: form.get("project_id"),
  });
  await log("library.cost_alert_created", alert.id);
  return savedAt("cost-alert-saved", "#alerts");
}

async function changeRate({ watch }: LibraryService, form: FormData, log: Log) {
  const typed = String(form.get("usd_per_gb_month") ?? "").trim();
  const { bucket } = await watch.setStorageRate({
    usd_per_gb_month: typed === "" ? null : Number(typed),
  });
  await log("library.storage_rate_set", bucket);
  return savedAt("library-saved");
}

export const COST_POSTS: Record<
  string,
  (library: LibraryService, form: FormData, log: Log) => Promise<Response>
> = { [ALERTS_PATH]: changeAlert, [RATE_PATH]: changeRate };
