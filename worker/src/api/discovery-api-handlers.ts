/**
 * REST handlers of provider discovery: the same payloads as
 * multix_model_discovery and `multix catalog discover|schema|validate|changes`.
 *
 *   GET  /model-discovery?view=models|schema|changes|sources
 *   POST /model-discovery/validate   {"model": "<provider>:<model>", "input": {…}}
 */

import {
  type DiscoveryQuery,
  discoveryQuery,
} from "../../../src/catalog/discovery/discovery-query.js";
import type { DiscoveryDeps } from "../../../src/catalog/discovery/discovery-service.js";
import { ProviderError } from "../../../src/core/errors.js";
import { json } from "../http-responses.js";
import { ApiError, readJsonObject } from "./api-http.js";

/** Longest value of each text parameter; the views check the values themselves. */
const TEXT_PARAMS = {
  provider: 40,
  task: 40,
  output: 20,
  category: 60,
  q: 100,
  run: 20,
  sort: 20,
  model: 250,
  kind: 20,
  since: 40,
} as const;

async function answer(q: DiscoveryQuery, discovery: DiscoveryDeps): Promise<Response> {
  try {
    return json(200, await discoveryQuery(q, discovery));
  } catch (error) {
    if (error instanceof ProviderError) throw new ApiError(503, "unavailable", error.message);
    throw error;
  }
}

function queryOf(url: URL): DiscoveryQuery {
  const p = url.searchParams;
  const q: Record<string, unknown> = { view: p.get("view") ?? "models" };
  for (const [name, max] of Object.entries(TEXT_PARAMS)) {
    const value = p.get(name);
    if (value === null) continue;
    if (value.length > max) {
      throw new ApiError(400, "bad_request", `${name} is longer than ${max} characters`);
    }
    q[name === "q" ? "query" : name] = value;
  }
  for (const name of ["limit", "offset"]) {
    const value = p.get(name);
    if (value === null) continue;
    if (!/^\d{1,6}$/.test(value)) {
      throw new ApiError(400, "bad_request", `${name} must be a whole number`);
    }
    q[name] = Number(value);
  }
  return q as unknown as DiscoveryQuery;
}

export async function routeModelDiscovery(
  discovery: DiscoveryDeps,
  request: Request,
  parts: readonly string[],
  url: URL,
): Promise<Response> {
  const [action, extra] = parts;
  if (!action) {
    if (request.method !== "GET") {
      throw new ApiError(405, "method_not_allowed", "Method not allowed", { allow: "GET" });
    }
    const q = queryOf(url);
    if ((q.view as string) === "validate") {
      throw new ApiError(
        400,
        "bad_request",
        "Use POST /model-discovery/validate to check an input",
      );
    }
    return answer(q, discovery);
  }
  if (action !== "validate" || extra) throw new ApiError(404, "not_found", "Not found");
  if (request.method !== "POST") {
    throw new ApiError(405, "method_not_allowed", "Method not allowed", { allow: "POST" });
  }
  const { model, input, ...rest } = await readJsonObject(request);
  if (typeof model !== "string" || model.length > TEXT_PARAMS.model) {
    throw new ApiError(400, "bad_request", "model is required, e.g. fal:fal-ai/flux/schnell");
  }
  const unknown = Object.keys(rest);
  if (unknown.length) {
    throw new ApiError(400, "bad_request", `Unknown field: ${unknown[0]?.slice(0, 40)}`);
  }
  return answer({ view: "validate", model, input: input as Record<string, unknown> }, discovery);
}
