/**
 * REST handlers of provider routing: the same plans and runs as multix_route
 * and multix_route_run, from the same code (jobs/route-runner.ts).
 *
 *   GET  /routes        portable models and what each provider guarantees
 *   POST /routes/plan   compare the routes of one request; sends nothing
 *   POST /routes/run    run it on an approved route; 200 or 202 like POST /jobs
 */

import { z } from "zod";
import { routeModelsView } from "../../../src/routing/route-models-view.js";
import { json } from "../http-responses.js";
import type { JobToolsContext } from "../jobs/job-runner.js";
import { type RouteDeps, planRoute, planView, runRoute } from "../jobs/route-runner.js";
import { ROUTE_FIELDS, ROUTE_RUN_FIELDS } from "../jobs/route-tools.js";
import { ApiError, readJsonObject } from "./api-http.js";
import { jobResponse, requireJobs } from "./job-api-handlers.js";

const PLAN_BODY = z.strictObject(ROUTE_FIELDS);
const RUN_BODY = z.strictObject(ROUTE_RUN_FIELDS);

function check<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue?.path.join(".");
  throw new ApiError(400, "bad_request", `${where ? `${where}: ` : ""}${issue?.message}`);
}

export async function routeRoutes(
  deps: RouteDeps,
  jobs: JobToolsContext | undefined,
  request: Request,
  parts: readonly string[],
): Promise<Response> {
  const [action, extra] = parts;
  const allow = action ? "POST" : "GET";
  if (extra || (action && action !== "plan" && action !== "run")) {
    throw new ApiError(404, "not_found", "Not found");
  }
  if (request.method !== allow) {
    throw new ApiError(405, "method_not_allowed", "Method not allowed", { allow });
  }
  if (!action) return json(200, routeModelsView());
  const body = await readJsonObject(request);
  if (action === "plan") {
    const { plan } = await planRoute(check(PLAN_BODY, body), deps);
    return json(200, planView(plan, deps));
  }
  return jobResponse(await runRoute(check(RUN_BODY, body), requireJobs(jobs), deps));
}
