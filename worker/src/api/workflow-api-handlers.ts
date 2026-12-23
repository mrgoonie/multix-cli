/**
 * REST handlers for skill workflows (/api/v1/workflows,
 * /workflow-authorizations, /workflow-runs). They reuse WorkflowManager, the
 * code path of multix_workflow, and add the one thing MCP cannot do:
 * authorizing a workflow for the calling account.
 */

import { toolEnvFor } from "../accounts/account-store.js";
import type { AppContext, AppDeps } from "../app-context.js";
import { limitsFrom, serverSettings } from "../config.js";
import { json } from "../http-responses.js";
import { type JobCaller, jobsContextFor } from "../jobs/job-context.js";
import type { ProviderKeys } from "../provider-secret-names.js";
import { isValidSkillName } from "../skills/skill-frontmatter.js";
import { ACCOUNT_ID_RE } from "../skills/skill-types.js";
import { WorkflowManager } from "../skills/workflow-manager.js";
import { ApiError, readJsonObject } from "./api-http.js";
import { withIdempotencyHeader } from "./run-request.js";

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

function methodNotAllowed(allow: string): never {
  throw new ApiError(405, "method_not_allowed", "Method not allowed", { allow });
}

function bad(message: string): never {
  throw new ApiError(400, "bad_request", message);
}

export function workflowManager(
  app: AppContext,
  deps: AppDeps,
  userId: string,
  keys: ProviderKeys,
  caller?: JobCaller,
): WorkflowManager {
  const registries = deps.skills ?? app.env.MULTIX_SKILLS;
  if (!registries)
    throw new ApiError(503, "unavailable", "Skills are not available on this server");
  return new WorkflowManager({
    userId,
    registries,
    jobs: jobsContextFor(app.env, app, userId, keys, deps, caller),
    limits: limitsFrom(toolEnvFor(serverSettings(app.env), keys)),
  });
}

function uriOf(value: unknown): string {
  if (typeof value !== "string" || value.length > 512) {
    bad("uri must be a skill URI such as skill://private/<name>/SKILL.md");
  }
  return value;
}

function inputsOf({ inputs }: Record<string, unknown>): Record<string, unknown> | undefined {
  if (inputs !== undefined && (!inputs || typeof inputs !== "object" || Array.isArray(inputs))) {
    bad("inputs must be an object");
  }
  return inputs as Record<string, unknown> | undefined;
}

/** The cap and cost policy of an authorization, or of a plan made before one. */
function termsOf({ max_cost_usd: maxCost, cost_policy: policy }: Record<string, unknown>) {
  if (maxCost !== undefined && typeof maxCost !== "number") bad("max_cost_usd must be a number");
  if (policy !== undefined && typeof policy !== "string") bad("cost_policy must be a string");
  return { max_cost_usd: maxCost, cost_policy: policy };
}

/**
 * `GET /workflows?uri=`: the served workflow and whether the caller authorized
 * it. `POST /workflows/plan`: what a run would do and cost; starts nothing.
 */
export async function routeWorkflows(
  manager: WorkflowManager,
  request: Request,
  parts: string[],
  url: URL,
): Promise<Response> {
  if (parts.length === 1 && parts[0] === "plan") {
    if (request.method !== "POST") methodNotAllowed("POST");
    const body = await readJsonObject(request);
    return json(200, await manager.plan(uriOf(body.uri), inputsOf(body), termsOf(body)));
  }
  if (parts.length > 0) throw new ApiError(404, "not_found", "Not found");
  if (request.method !== "GET") methodNotAllowed("GET");
  return json(200, await manager.describe(uriOf(url.searchParams.get("uri") ?? undefined)));
}

/** `/workflow-authorizations[/<owner>/<skill>]`: list, grant and withdraw. */
export async function routeWorkflowAuthorizations(
  manager: WorkflowManager,
  request: Request,
  parts: string[],
): Promise<Response> {
  const method = request.method;
  const [ownerId, name, extra] = parts;
  if (!ownerId) {
    if (method === "GET") return json(200, await manager.authorizations());
    if (method !== "POST") methodNotAllowed("GET, POST");
    const body = await readJsonObject(request);
    const { revision, digest } = body;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
      bad("revision must be the revision number GET /workflows returns");
    }
    if (typeof digest !== "string" || !DIGEST_RE.test(digest)) {
      bad("digest must be the sha256 digest GET /workflows returns");
    }
    const result = await manager.authorize(uriOf(body.uri), {
      revision,
      digest,
      ...termsOf(body),
    });
    return json(201, result);
  }
  if (name && extra === undefined && ACCOUNT_ID_RE.test(ownerId) && isValidSkillName(name)) {
    if (method !== "DELETE") methodNotAllowed("DELETE");
    return json(200, await manager.revoke(`skill://team/${ownerId}/${name}/SKILL.md`));
  }
  throw new ApiError(404, "not_found", "Not found");
}

/** `/workflow-runs[/<id>[/cancel|/record]]`: list, start, read (advances the run), cancel, record. */
export async function routeWorkflowRuns(
  manager: WorkflowManager,
  request: Request,
  parts: string[],
): Promise<Response> {
  const method = request.method;
  const [runId, action, extra] = parts;
  if (!runId) {
    if (method === "GET") return json(200, await manager.list());
    if (method !== "POST") methodNotAllowed("GET, POST");
    const body = withIdempotencyHeader(request, await readJsonObject(request));
    const { idempotency_key: idempotencyKey, reuse } = body;
    if (idempotencyKey !== undefined && typeof idempotencyKey !== "string") {
      bad("idempotency_key must be a string");
    }
    if (reuse !== undefined && typeof reuse !== "boolean") bad("reuse must be true or false");
    const run = await manager.start(uriOf(body.uri), inputsOf(body), { idempotencyKey, reuse });
    return json("replayed" in run ? 200 : 201, run);
  }
  if (!action) {
    if (method !== "GET") methodNotAllowed("GET");
    return json(200, await manager.status(runId));
  }
  if (action === "cancel" && extra === undefined) {
    if (method !== "POST") methodNotAllowed("POST");
    return json(200, await manager.cancel(runId));
  }
  if (action === "record" && extra === undefined) {
    if (method !== "GET") methodNotAllowed("GET");
    return json(200, await manager.record(runId));
  }
  throw new ApiError(404, "not_found", "Not found");
}
