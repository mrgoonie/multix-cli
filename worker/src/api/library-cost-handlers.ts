/**
 * REST routes about what the files of the library cost and take up
 * (library/cost-report.ts, library/cost-watch.ts).
 *
 *   GET   /library/costs              costs of a period by file, project, media type, provider or model
 *   GET   /library/costs/unused       files with no use on record
 *   GET   /library/assets/{id}/costs  what one file cost to make
 *   GET, POST /library/cost-alerts    limits and where they stand, or a new one
 *   PATCH, DELETE /library/cost-alerts/{id}
 *   PUT   /library/storage-rate       what a gigabyte costs in the connected bucket
 *
 * Answers with the account's spending need the `usage` scope as well.
 */

import { json } from "../http-responses.js";
import type { LibraryService } from "../library/library-service.js";
import { type ApiCaller, logActivity } from "./account-api-handlers.js";
import { ApiError, readJsonObject } from "./api-http.js";

function requireUsage({ scopes }: ApiCaller): void {
  if (scopes.includes("usage")) return;
  throw new ApiError(403, "insufficient_scope", "This API key lacks the usage scope");
}

function allow(request: Request, ...methods: string[]): void {
  if (methods.includes(request.method)) return;
  throw new ApiError(405, "method_not_allowed", "Method not allowed", {
    allow: methods.join(", "),
  });
}

async function routeAlerts(
  { watch }: LibraryService,
  caller: ApiCaller,
  request: Request,
  id: string | undefined,
): Promise<Response> {
  if (!id) {
    allow(request, "GET", "POST");
    if (request.method === "GET") {
      requireUsage(caller);
      return json(200, await watch.alerts());
    }
    const alert = await watch.saveAlert(null, await readJsonObject(request));
    await logActivity(caller, "library.cost_alert_created", alert.id);
    return json(201, alert);
  }
  allow(request, "PATCH", "DELETE");
  if (request.method === "PATCH") {
    const alert = await watch.saveAlert(id, await readJsonObject(request));
    await logActivity(caller, "library.cost_alert_changed", alert.id);
    return json(200, alert);
  }
  const deleted = await watch.deleteAlert(id);
  await logActivity(caller, "library.cost_alert_deleted", deleted.id);
  return json(200, deleted);
}

/** The answer to a request about costs; undefined when the path is not one. */
export async function routeLibraryCosts(
  library: LibraryService,
  caller: ApiCaller,
  request: Request,
  [collection, id, action, ...rest]: string[],
  query: Record<string, string>,
): Promise<Response | undefined> {
  if (rest.length > 0) return undefined;
  if (collection === "assets" && id && action === "costs") {
    allow(request, "GET");
    return json(200, await library.costs.ofFile(id, query));
  }
  if (action) return undefined;
  if (collection === "costs" && !id) {
    allow(request, "GET");
    requireUsage(caller);
    return json(200, await library.costs.report(query));
  }
  if (collection === "costs" && id === "unused") {
    allow(request, "GET");
    return json(200, await library.watch.unused(query));
  }
  if (collection === "cost-alerts") return routeAlerts(library, caller, request, id);
  if (collection === "storage-rate" && !id) {
    allow(request, "PUT");
    const rate = await library.watch.setStorageRate(await readJsonObject(request));
    await logActivity(caller, "library.storage_rate_set", rate.bucket);
    return json(200, rate);
  }
  return undefined;
}
