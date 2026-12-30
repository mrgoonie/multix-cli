/**
 * REST routes about what videos show second by second
 * (library/library-analyses.ts):
 *
 *   PUT  /library/assets/{id}/analysis   keep the analysis of a video
 *   GET  /library/assets/{id}/analysis   the kept analysis
 *   GET  /library/segments               time ranges across the library
 */

import { json } from "../http-responses.js";
import type { LibraryService } from "../library/library-service.js";
import type { ApiCaller } from "./account-api-handlers.js";
import { logActivity } from "./account-api-handlers.js";
import { ApiError, readJsonObject } from "./api-http.js";

/** Room for the most ranges, issues and the longest prompt an analysis may hold. */
const MAX_ANALYSIS_BYTES = 8 * 1024 * 1024;

/** The answer to an analysis request; undefined when the path is not one. */
export async function routeAnalyses(
  library: LibraryService,
  caller: ApiCaller,
  request: Request,
  [collection, id, action, ...rest]: string[],
  query: Record<string, string>,
): Promise<Response | undefined> {
  if (rest.length > 0) return undefined;
  if (collection === "video-qa" && !id) {
    if (request.method !== "GET") throw notAllowed("GET");
    return json(200, await library.analyses.selectQa(query));
  }
  if (collection === "assets" && id && action === "qa") {
    if (request.method === "GET") return json(200, await library.analyses.history(id, query));
    if (request.method !== "PUT") throw notAllowed("GET, PUT");
    const saved = await library.analyses.saveQa(
      id,
      await readJsonObject(request, 256 * 1024),
      query.version,
    );
    await logActivity(caller, "library.qa_saved", saved.id);
    return json(200, saved);
  }
  if (collection === "segments" && !id) {
    if (request.method !== "GET") throw notAllowed("GET");
    return json(200, await library.analyses.search(query));
  }
  if (collection !== "assets" || !id || action !== "analysis") return undefined;
  if (request.method === "GET") {
    return json(200, await library.analyses.get(id, query.version));
  }
  if (request.method !== "PUT") throw notAllowed("GET, PUT");
  const body = await readJsonObject(request, MAX_ANALYSIS_BYTES);
  const saved = await library.analyses.save(id, body, query.version);
  await logActivity(caller, "library.analysis_saved", saved.id);
  return json(200, saved);
}

const notAllowed = (allow: string) =>
  new ApiError(405, "method_not_allowed", "Method not allowed", { allow });
