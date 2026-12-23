/**
 * REST routes about how files were made (library/library-lineage.ts) and
 * about making one again (jobs/rerun.ts).
 *
 *   GET  /library/assets/{id}/versions       every version, newest first
 *   GET  /library/assets/{id}/lineage        the runs it was made by and used in
 *   GET  /library/assets/{id}/uses           the runs that read it
 *   POST /library/assets/{id}/rerun-preview  what a rerun would send and cost
 *   POST /library/assets/{id}/rerun          make it again as a new version
 *   GET  /library/compare?a=&b=              two files or versions side by side
 *   GET  /library/runs/{id}                  one run
 */

import type { Limits } from "../config.js";
import { json } from "../http-responses.js";
import type { JobToolsContext } from "../jobs/job-runner.js";
import { previewRerun, rerunChanges, startRerun } from "../jobs/rerun.js";
import type { LibraryService } from "../library/library-service.js";
import type { ApiCaller } from "./account-api-handlers.js";
import { ApiError, readJsonObject } from "./api-http.js";
import { jobResponse, requireJobs } from "./job-api-handlers.js";
import { runFields, withIdempotencyHeader } from "./run-request.js";

/** What it takes to run something for the caller; built only when a request needs it. */
export type RunContext = () => { jobs: JobToolsContext | undefined; limits: Limits };

const FILE_ACTIONS = ["versions", "lineage", "uses", "rerun-preview", "rerun"];

function expect(request: Request, method: string): void {
  if (request.method === method) return;
  throw new ApiError(405, "method_not_allowed", "Method not allowed", { allow: method });
}

/** The answer to a lineage request; undefined when the path is not one. */
export async function routeLineage(
  library: LibraryService,
  caller: ApiCaller,
  request: Request,
  [collection, id, action, ...rest]: string[],
  query: Record<string, string>,
  runs: RunContext,
): Promise<Response | undefined> {
  const { lineage } = library;
  if (rest.length > 0) return undefined;
  if (collection === "compare" && !id) {
    expect(request, "GET");
    return json(200, await lineage.compare(query));
  }
  if (collection === "runs" && id && !action) {
    expect(request, "GET");
    return json(200, await lineage.run(id));
  }
  if (collection !== "assets" || !id || !action || !FILE_ACTIONS.includes(action)) return undefined;
  if (action === "rerun" || action === "rerun-preview") {
    expect(request, "POST");
    return rerun(library, caller, request, id, action === "rerun-preview", runs);
  }
  expect(request, "GET");
  if (action === "versions") return json(200, await lineage.versions(id));
  if (action === "uses") return json(200, await lineage.uses(id, query));
  return json(200, await lineage.graph(id, query));
}

async function rerun(
  library: LibraryService,
  { scopes }: ApiCaller,
  request: Request,
  id: string,
  preview: boolean,
  runs: RunContext,
): Promise<Response> {
  const body = withIdempotencyHeader(request, await readJsonObject(request));
  const { request: _checked, preset: _none, ...fields } = runFields(body);
  const changes = rerunChanges(body);
  const { jobs, limits } = runs();
  if (preview) {
    return json(200, await previewRerun(requireJobs(jobs), library, limits, id, changes, fields));
  }
  const missing = (["jobs", "library:read"] as const).find((scope) => !scopes.includes(scope));
  if (missing) {
    throw new ApiError(403, "insufficient_scope", `This API key lacks the ${missing} scope`);
  }
  return jobResponse(await startRerun(requireJobs(jobs), library, limits, id, changes, fields));
}
