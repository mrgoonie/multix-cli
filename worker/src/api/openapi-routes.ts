/** OpenAPI paths of provider routing; the bodies come from the schemas the handlers check. */

import { z } from "zod";
import { ROUTE_FIELDS, ROUTE_RUN_FIELDS } from "../jobs/route-tools.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";

function bodySchema(shape: z.ZodRawShape): Json {
  const { $schema: _draft, ...schema } = z.toJSONSchema(z.strictObject(shape)) as Json;
  return schema;
}

const REQUEST = {
  task: "video",
  model: "kling-v3-pro",
  prompt: "a paper boat on a rainy street",
  duration_s: 5,
  audio: false,
  policy: "price",
  providers: ["fal", "atlas"],
  max_cost_usd: 1,
};
const UNAVAILABLE: Json = { "503": { $ref: "#/components/responses/Unavailable" } };

export const ROUTE_PATHS: Record<string, Json> = {
  "/routes": {
    get: {
      summary: "Models that can be routed",
      description:
        "The portable models (`multix.route-models/v1`): one model version and tier that several providers serve, with the settings they share, and `conformance`: what each provider documents about refusals, charges, cancellation and repeated submits.",
      operationId: "listRouteModels",
      responses: { ...ok("Portable models", { type: "object" }), ...ERRORS },
    },
  },
  "/routes/plan": {
    post: {
      summary: "Compare provider routes",
      description:
        "Which providers can serve one exact request (`multix.route/v1`), the price of each (proven or estimated), what your own runs of it showed (only with the `usage` scope) and why each is ranked, not ranked or excluded. `selected` is what POST /routes/run would use. Sends nothing to a provider and costs nothing. Unknown values are null, never 0.",
      operationId: "planRoute",
      requestBody: jsonBody(bodySchema(ROUTE_FIELDS), REQUEST),
      responses: { ...ok("Route plan", { type: "object" }), ...ERRORS, ...BODY_ERRORS },
    },
  },
  "/routes/run": {
    post: {
      summary: "Run on an approved provider route",
      description:
        "Runs the request on the route your policy selects among `providers`; no other provider, model, tier or setting is ever used. Answers like POST /jobs (the last attempt's job; 202 while it runs) plus `plan`, `trace_id` and `routing` (`multix.route-run/v1`: every attempt with its receipt and why the run stopped). `fallback: true` needs `max_cost_usd` and a server that allows it; it tries another route only after a refusal that proves nothing was bought and only while this call waits. A timeout, an accepted job that failed or an unknown charge always stops. If the call itself is lost, read the trace before you send it again: a repeated call is a new request.",
      operationId: "runRoute",
      requestBody: jsonBody(bodySchema(ROUTE_RUN_FIELDS), { ...REQUEST, wait_seconds: 30 }),
      responses: {
        ...ok("Job ended", ref("Job")),
        ...ok("Job still running", ref("Job"), "202"),
        ...UNAVAILABLE,
        ...ERRORS,
        ...BODY_ERRORS,
      },
    },
  },
};
