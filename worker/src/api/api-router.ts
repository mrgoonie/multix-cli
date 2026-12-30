/**
 * REST API for scripts and CI, authenticated with account API keys created in
 * /dashboard (`Authorization: Bearer mxk_…`).
 *
 *   GET    /api/v1/openapi.json                public: OpenAPI 3.1 document
 *   POST   /api/v1/bootstrap/claim             one-time owner claim with MULTIX_BOOTSTRAP_TOKEN
 *                                              (self-hosted with local sign-in only; bootstrap-claim.ts)
 *   GET    /api/v1/me                          the calling account
 *   GET    /api/v1/provider-keys               which provider keys are set (never values)
 *   PATCH  /api/v1/provider-keys               set and remove several keys at once
 *   PUT    /api/v1/provider-keys/{name}        set one key
 *   DELETE /api/v1/provider-keys/{name}        remove one key
 *   GET    /api/v1/storage                     R2 settings without credentials
 *   PUT    /api/v1/storage                     check access, then save R2 settings
 *   DELETE /api/v1/storage                     remove R2 settings
 *   GET    /api/v1/catalog[?group=&task=&model=] CLI commands, task routes, verified models
 *   GET    /api/v1/model-catalog[?view=&task=…]  offerings, prices per configuration, comparisons,
 *                                       team/public reviews, recommendations, usage
 *   GET    /api/v1/model-discovery[?view=&task=…] models providers list now, their schemas, changes
 *   POST   /api/v1/model-discovery/validate     check an input against a listed model's schema (free)
 *   POST   /api/v1/model-reviews                save a team or public review (yours per offering + use case)
 *   PATCH|DELETE /api/v1/model-reviews/{id}     change or remove your own review
 *   POST   /api/v1/model-notes                  add a team or public use-case note
 *   PATCH|DELETE /api/v1/model-notes/{id}       change or remove your own note
 *   GET|PATCH /api/v1/model-presets            your model presets; PATCH sets the default
 *   GET|PUT|DELETE /api/v1/model-presets/{name} one preset (same store as multix_presets)
 *   GET|POST /api/v1/prompts                   search your prompt library, or save a recipe or
 *                                              a finished "prompt extract" job (prompt-api-handlers.ts)
 *   GET|PATCH|DELETE /api/v1/prompts/{id}      one entry
 *   POST   /api/v1/jobs                        run a CLI command (same input as multix_run)
 *   GET    /api/v1/jobs/{id}                   job status and outputs
 *   POST   /api/v1/jobs/{id}/cancel            stop a job
 *   GET    /api/v1/routes                      portable models and provider guarantees for routing
 *   POST   /api/v1/routes/plan                 compare the provider routes of one request (free)
 *   POST   /api/v1/routes/run                  run it on an approved route (same as multix_route_run)
 *   GET    /api/v1/events                      job events the server publishes
 *   GET    /api/v1/events/subscriptions        the account's webhook subscriptions (no secrets)
 *   POST   /api/v1/events/subscriptions        subscribe a callback URL (secret shown once)
 *   GET    /api/v1/events/subscriptions/{id}   one subscription
 *   DELETE /api/v1/events/subscriptions/{id}   revoke a subscription
 *   GET    /api/v1/events/dead-letters         deliveries that were given up
 *   GET    /api/v1/events/audit                subscription audit log
 *   GET    /api/v1/skills                      own skills, drafts and listed shared skills
 *   GET|PATCH|DELETE /api/v1/skills/{name}      one skill: view, settings, delete
 *   GET|PUT|DELETE   /api/v1/skills/{name}/draft  the draft: view, patch files, discard
 *   GET    /api/v1/skills/{name}/files?path=[&revision=] one draft or revision file
 *   POST   /api/v1/skills/{name}/publish        publish the draft as the next revision
 *   GET    /api/v1/skills/{name}/revisions[/{n}] stored revisions; DELETE one
 *   POST   /api/v1/skills/{name}/current        serve another revision (rollback)
 *   POST   /api/v1/skills/{name}/unpublish      stop serving the skill
 *   GET    /api/v1/skills/{name}/grants         team grants; PUT|DELETE /grants/{account}
 *   GET|POST /api/v1/skill-shares              list or add a team skill shared with you
 *   DELETE /api/v1/skill-shares/{owner}/{name} stop listing it
 *   GET    /api/v1/workflows?uri=              a skill's workflow and whether you authorized it
 *   POST   /api/v1/workflows/plan              what a run would do and cost; starts nothing
 *   GET|POST /api/v1/workflow-authorizations    list or authorize a workflow revision
 *   DELETE /api/v1/workflow-authorizations/{owner}/{name} withdraw an authorization
 *   GET|POST /api/v1/workflow-runs              list runs or start one
 *   GET    /api/v1/workflow-runs/{id}          read a run (advances it)
 *   POST   /api/v1/workflow-runs/{id}/cancel   stop a run
 *   GET    /api/v1/workflow-runs/{id}/record   what the run did, for keeping
 *   GET    /api/v1/api-keys                    the account's API keys (no values)
 *   DELETE /api/v1/api-keys/{id}               revoke an API key
 *   GET    /api/v1/usage/summary               KPIs, time series and breakdowns
 *   GET    /api/v1/usage/events                usage events, newest first (cursor paging)
 *   GET    /api/v1/usage/events/{id}           one event with its adjustments
 *   POST   /api/v1/usage/events/{id}/adjustments  record a refund, correction or billed amount
 *   GET    /api/v1/usage/runs                  runs as `multix catalog usage` counts them
 *   GET    /api/v1/usage/export                CSV or JSON export
 *   POST   /api/v1/usage/import                import `multix history sync` entries
 *   DELETE /api/v1/usage?confirm=delete-all-usage  delete every usage record
 *   GET    /api/v1/budgets                     budgets with their current status
 *   POST   /api/v1/budgets                     create a budget
 *   PATCH  /api/v1/budgets/{id}                change a budget
 *   DELETE /api/v1/budgets/{id}                delete a budget
 *   GET    /api/v1/activities                  account activity log
 *   GET    /api/v1/activities/verify           check the activity log's hash chain
 *   GET    /api/v1/usage/balances              last known provider balances
 *   POST   /api/v1/usage/balances/refresh      read live balances with the saved keys
 *   *      /api/v1/library[/…]                 media library (library-api-handlers.ts)
 *
 * Every authenticated request checks the key, the per-account rate limit
 * shared with /mcp, the sign-in allowlist and then the key's scopes
 * (accounts/api-key-scopes.ts): POST /workflow-authorizations needs
 * `workflows:authorize`, the usage ledger and the library their own scopes, which no key
 * holds unless they were chosen at creation. Failed authentication is rate
 * limited per IP.
 */

import { toolEnvFor } from "../accounts/account-store.js";
import { accountAllowed } from "../accounts/allowlist.js";
import {
  UNMAPPED_RESOURCE_SCOPE,
  USAGE_RESOURCES,
  alsoRequiredScope,
  requiredScope,
} from "../accounts/api-key-scopes.js";
import { ApiKeyStore } from "../accounts/api-key-store.js";
import { type AppContext, type AppDeps, libraryIndexFor, usageLedgerFor } from "../app-context.js";
import { limitsFrom, secretValues, serverSettings } from "../config.js";
import { json } from "../http-responses.js";
import { jobsContextFor } from "../jobs/job-context.js";
import { serverDiscovery } from "../jobs/server-discovery.js";
import { serverPriceFeed } from "../jobs/server-price-feed.js";
import { libraryServiceFor } from "../library/library-service.js";
import { PresetStore } from "../presets/preset-store.js";
import type { ProviderKeys } from "../provider-secret-names.js";
import { type ReviewsContext, reviewsContextFor } from "../reviews/shared-review-service.js";
import {
  type ApiCaller,
  deleteProviderKey,
  deleteStorage,
  getMe,
  getStorage,
  listApiKeys,
  listProviderKeys,
  patchProviderKeys,
  putProviderKey,
  putStorage,
  revokeApiKey,
} from "./account-api-handlers.js";
import { ApiError, apiError, errorResponse } from "./api-http.js";
import { BOOTSTRAP_CLAIM_PATH, handleBootstrapClaim } from "./bootstrap-claim.js";
import { routeModelDiscovery } from "./discovery-api-handlers.js";
import {
  createSubscription,
  deleteSubscription,
  eventsHub,
  getEventCatalog,
  getSubscription,
  listAudit,
  listDeadLetters,
  listSubscriptions,
} from "./event-api-handlers.js";
import { cancelJob, getCatalog, getJob, getModelCatalog, postJob } from "./job-api-handlers.js";
import { routeLibrary } from "./library-api-handlers.js";
import { openApiDocument } from "./openapi-document.js";
import { routeModelPresets } from "./preset-api-handlers.js";
import { routePrompts } from "./prompt-api-handlers.js";
import { routeModelNotes, routeModelReviews } from "./review-api-handlers.js";
import { routeRoutes } from "./route-api-handlers.js";
import { routeSkillShares, routeSkills, skillManager } from "./skill-api-handlers.js";
import {
  createBudget,
  deleteBudget,
  deleteUsage,
  exportUsage,
  getUsageEvent,
  getUsageSummary,
  importUsage,
  listActivities,
  listBalances,
  listBudgets,
  listUsageEvents,
  listUsageRuns,
  postAdjustment,
  refreshBalances,
  updateBudget,
  usageLedger,
  verifyActivities,
} from "./usage-api-handlers.js";
import {
  routeWorkflowAuthorizations,
  routeWorkflowRuns,
  routeWorkflows,
  workflowManager,
} from "./workflow-api-handlers.js";

export const API_PREFIX = "/api/v1";

const BEARER_RE = /^Bearer\s+(\S+)$/i;
const SEGMENT_RE = /^[A-Za-z0-9_-]{1,128}$/;

function methodNotAllowed(allow: string): never {
  throw new ApiError(405, "method_not_allowed", "Method not allowed", { allow });
}

async function authenticate(app: AppContext, request: Request): Promise<ApiCaller | Response> {
  const match = BEARER_RE.exec(request.headers.get("authorization") ?? "");
  const presented = match?.[1];
  const owner = presented ? await new ApiKeyStore(app.env.ACCOUNTS_KV).verify(presented) : null;
  if (!owner) {
    const limiter = app.env.AUTH_RATE_LIMITER;
    if (limiter) {
      const key = request.headers.get("cf-connecting-ip") ?? "unknown";
      const { success } = await limiter.limit({ key });
      if (!success) {
        return apiError(429, "rate_limited", "Too many requests", { "retry-after": "60" });
      }
    }
    return apiError(
      401,
      "unauthorized",
      "Send an API key from /dashboard as Authorization: Bearer <key>",
      { "www-authenticate": 'Bearer realm="multix"' },
    );
  }
  // Per-account limit before the allowlist, so a key of a removed account is limited too.
  const limiter = app.env.MCP_RATE_LIMITER;
  if (limiter) {
    const { success } = await limiter.limit({ key: owner.userId });
    if (!success) {
      return apiError(429, "rate_limited", "Too many requests", { "retry-after": "60" });
    }
  }
  const account = await app.accounts.get(owner.userId);
  if (!account || !(await accountAllowed(app.env, account))) {
    return apiError(403, "forbidden", "This account may not use the API");
  }
  return { account, keyId: owner.keyId, scopes: owner.scopes };
}

/** The caller's shared reviews context; job verification uses the job records and status. */
function reviewsFor(
  app: AppContext,
  deps: AppDeps,
  caller: ApiCaller,
  keys: ProviderKeys,
): ReviewsContext | undefined {
  const jobs = jobsContextFor(app.env, app, caller.account.id, keys, deps);
  return reviewsContextFor(app.env, caller.account, jobs, deps.reviews);
}

/** Split `/api/v1/a/b/c` into validated segments after the prefix. */
function segments(pathname: string): string[] {
  const rest = pathname.slice(API_PREFIX.length).replace(/^\/+|\/+$/g, "");
  const parts = rest ? rest.split("/") : [];
  if (parts.some((p) => !SEGMENT_RE.test(p))) throw new ApiError(404, "not_found", "Not found");
  return parts;
}

function filmCommand(parts: string[]) {
  switch (parts.join("/")) {
    case "decisions":
      return "gemini decide";
    case "video/judge":
      return "video judge";
    case "video/defects":
      return "video defects";
    default:
      return undefined;
  }
}
async function route(
  app: AppContext,
  deps: AppDeps,
  caller: ApiCaller,
  keys: ProviderKeys,
  request: Request,
  parts: string[],
  url: URL,
): Promise<Response> {
  const method = request.method;
  const [resource, id, action] = parts;
  const userId = caller.account.id;

  if (resource === "me" && !id) {
    if (method !== "GET") methodNotAllowed("GET");
    return getMe(caller);
  }

  if (resource === "provider-keys" && !action) {
    if (!id) {
      if (method === "GET") return listProviderKeys(app, caller);
      if (method === "PATCH") return patchProviderKeys(app, caller, request);
      methodNotAllowed("GET, PATCH");
    }
    if (method === "PUT") return putProviderKey(app, caller, id, request);
    if (method === "DELETE") return deleteProviderKey(app, caller, id);
    methodNotAllowed("PUT, DELETE");
  }

  if (resource === "storage" && !id) {
    if (method === "GET") return getStorage(app, caller);
    if (method === "PUT") return putStorage(app, caller, request);
    if (method === "DELETE") return deleteStorage(app, caller);
    methodNotAllowed("GET, PUT, DELETE");
  }

  if (resource === "api-keys" && !action) {
    if (!id) {
      if (method !== "GET") methodNotAllowed("GET");
      return listApiKeys(app, caller);
    }
    if (method !== "DELETE") methodNotAllowed("DELETE");
    return revokeApiKey(app, caller, id);
  }

  if (resource === "catalog" && !id) {
    if (method !== "GET") methodNotAllowed("GET");
    return getCatalog(keys, url);
  }

  if (resource === "model-catalog" && !id) {
    if (method !== "GET") methodNotAllowed("GET");
    // Reading usage takes its own scope; the rest of the catalogue does not.
    const usage = caller.scopes.includes("usage") ? caller.usage : undefined;
    return getModelCatalog(keys, url, {
      reviews: reviewsFor(app, deps, caller, keys),
      feed: serverPriceFeed(app.env, app.fetch as typeof fetch),
      usage,
    });
  }

  if (resource === "model-discovery") {
    const discovery = serverDiscovery(app.env, app.fetch as typeof fetch);
    if (!discovery) throw new ApiError(503, "unavailable", "Discovery is not available");
    return routeModelDiscovery(discovery, request, parts.slice(1), url);
  }

  if (resource === "model-reviews") {
    return routeModelReviews(reviewsFor(app, deps, caller, keys), request, parts.slice(1));
  }

  if (resource === "model-notes") {
    return routeModelNotes(reviewsFor(app, deps, caller, keys), request, parts.slice(1));
  }

  if (resource === "model-presets") {
    return routeModelPresets(new PresetStore(app.env.ACCOUNTS_KV, userId), request, parts.slice(1));
  }

  if (resource === "prompts") {
    return routePrompts(
      libraryIndexFor(app.env, deps, userId),
      caller,
      request,
      parts.slice(1),
      url,
      () =>
        jobsContextFor(app.env, app, userId, keys, deps, {
          source: "rest",
          clientId: `api_key:${caller.keyId}`,
          scopes: caller.scopes,
        }),
    );
  }

  const command = filmCommand(parts);
  if (resource === "jobs" || command) {
    const jobs = jobsContextFor(app.env, app, userId, keys, deps, {
      source: "rest",
      clientId: `api_key:${caller.keyId}`,
      scopes: caller.scopes,
    });
    if (command || !id) {
      if (method !== "POST") methodNotAllowed("POST");
      const limits = limitsFrom(toolEnvFor(serverSettings(app.env), keys));
      return postJob(jobs, limits, request, new PresetStore(app.env.ACCOUNTS_KV, userId), command);
    }
    if (!action) {
      if (method !== "GET") methodNotAllowed("GET");
      return getJob(jobs, id);
    }
    if (action === "cancel" && parts.length === 3) {
      if (method !== "POST") methodNotAllowed("POST");
      return cancelJob(jobs, id);
    }
  }

  if (resource === "routes") {
    const jobs = jobsContextFor(app.env, app, userId, keys, deps, {
      source: "rest",
      clientId: `api_key:${caller.keyId}`,
      scopes: caller.scopes,
    });
    const routeDeps = {
      keys,
      limits: limitsFrom(toolEnvFor(serverSettings(app.env), keys)),
      // Success rates and costs are usage data, so a key without that scope gets none.
      ...(caller.scopes.includes("usage")
        ? { usage: usageLedgerFor(app.env, deps, userId) }
        : { noEvidence: "this API key lacks the usage scope" }),
      reviews: reviewsFor(app, deps, caller, keys),
    };
    return routeRoutes(routeDeps, jobs, request, parts.slice(1));
  }

  if (resource === "events") {
    return routeEvents(app, deps, caller, request, parts.slice(1));
  }

  if (resource === "skills") {
    return routeSkills(skillManager(app, deps, userId), request, parts.slice(1), url);
  }

  if (resource === "skill-shares") {
    return routeSkillShares(skillManager(app, deps, userId), request, parts.slice(1));
  }

  if (resource === "workflows") {
    // A plan reads library files, which the key has to be allowed to.
    const manager = workflowManager(app, deps, userId, keys, {
      source: "unknown",
      scopes: caller.scopes,
    });
    return routeWorkflows(manager, request, parts.slice(1), url);
  }

  if (resource === "workflow-authorizations") {
    return routeWorkflowAuthorizations(
      workflowManager(app, deps, userId, keys),
      request,
      parts.slice(1),
    );
  }

  if (resource === "workflow-runs") {
    const manager = workflowManager(app, deps, userId, keys, {
      source: "unknown",
      scopes: caller.scopes,
    });
    return routeWorkflowRuns(manager, request, parts.slice(1));
  }

  if (resource === "library") {
    return routeLibrary(
      libraryServiceFor(app, deps, userId, keys),
      caller,
      request,
      parts.slice(1),
      url,
      () => ({
        jobs: jobsContextFor(app.env, app, userId, keys, deps, {
          source: "rest",
          clientId: `api_key:${caller.keyId}`,
          scopes: caller.scopes,
        }),
        limits: limitsFrom(toolEnvFor(serverSettings(app.env), keys)),
      }),
    );
  }

  if (resource && USAGE_RESOURCES.has(resource)) {
    return routeUsage(app, deps, caller, request, parts, url);
  }

  throw new ApiError(404, "not_found", "Not found");
}

async function routeUsage(
  app: AppContext,
  deps: AppDeps,
  caller: ApiCaller,
  request: Request,
  parts: string[],
  url: URL,
): Promise<Response> {
  const method = request.method;
  const [resource, first, second, third] = parts;
  const usage = usageLedger(app, deps, caller.account.id);

  if (resource === "usage") {
    if (!first) {
      if (method !== "DELETE") methodNotAllowed("DELETE");
      return deleteUsage(usage, caller, url);
    }
    if ((first === "summary" || first === "export") && !second) {
      if (method !== "GET") methodNotAllowed("GET");
      return first === "summary" ? getUsageSummary(usage, url) : exportUsage(usage, caller, url);
    }
    if (first === "runs" && !second) {
      if (method !== "GET") methodNotAllowed("GET");
      return listUsageRuns(usage, url);
    }
    if (first === "balances" && (!second || (second === "refresh" && !third))) {
      if (second) {
        if (method !== "POST") methodNotAllowed("POST");
        return refreshBalances(app, usage, caller);
      }
      if (method !== "GET") methodNotAllowed("GET");
      return listBalances(usage);
    }
    if (first === "import" && !second) {
      if (method !== "POST") methodNotAllowed("POST");
      return importUsage(usage, caller, request);
    }
    if (first === "events") {
      if (!second) {
        if (method !== "GET") methodNotAllowed("GET");
        return listUsageEvents(usage, url);
      }
      if (!third) {
        if (method !== "GET") methodNotAllowed("GET");
        return getUsageEvent(usage, second);
      }
      if (third === "adjustments" && parts.length === 4) {
        if (method !== "POST") methodNotAllowed("POST");
        return postAdjustment(usage, caller, second, request);
      }
    }
  }

  if (resource === "budgets" && !second) {
    if (!first) {
      if (method === "GET") return listBudgets(usage);
      if (method === "POST") return createBudget(usage, caller, request);
      methodNotAllowed("GET, POST");
    }
    if (method === "PATCH") return updateBudget(usage, caller, first, request);
    if (method === "DELETE") return deleteBudget(usage, caller, first);
    methodNotAllowed("PATCH, DELETE");
  }

  if (resource === "activities" && !second && (!first || first === "verify")) {
    if (method !== "GET") methodNotAllowed("GET");
    return first ? verifyActivities(usage) : listActivities(usage, url);
  }

  throw new ApiError(404, "not_found", "Not found");
}

async function routeEvents(
  app: AppContext,
  deps: AppDeps,
  caller: ApiCaller,
  request: Request,
  parts: string[],
): Promise<Response> {
  const method = request.method;
  const [collection, id, extra] = parts;
  if (!collection) {
    if (method !== "GET") methodNotAllowed("GET");
    return getEventCatalog();
  }
  const hub = () => eventsHub(app, deps, caller.account.id);
  if (collection === "subscriptions" && !extra) {
    if (!id) {
      if (method === "GET") return listSubscriptions(hub());
      if (method === "POST") return createSubscription(app, hub(), caller, request);
      methodNotAllowed("GET, POST");
    }
    if (method === "GET") return getSubscription(hub(), id);
    if (method === "DELETE") return deleteSubscription(hub(), caller, id);
    methodNotAllowed("GET, DELETE");
  }
  if ((collection === "dead-letters" || collection === "audit") && !id) {
    if (method !== "GET") methodNotAllowed("GET");
    return collection === "audit" ? listAudit(hub()) : listDeadLetters(hub());
  }
  throw new ApiError(404, "not_found", "Not found");
}

export async function handleApi(
  app: AppContext,
  deps: AppDeps,
  request: Request,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === `${API_PREFIX}/openapi.json`) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return apiError(405, "method_not_allowed", "Method not allowed", { allow: "GET" });
    }
    return json(200, openApiDocument(app.origin), { "access-control-allow-origin": "*" });
  }
  // Authenticated with the bootstrap token, not an API key.
  if (url.pathname === BOOTSTRAP_CLAIM_PATH) {
    try {
      return await handleBootstrapClaim(app, request);
    } catch (error) {
      return errorResponse(error, "bootstrap", []);
    }
  }
  let routeName = "unknown";
  let secrets: string[] = [];
  try {
    const parts = segments(url.pathname);
    routeName = parts[0] ?? "root";
    const authenticated = await authenticate(app, request);
    if (authenticated instanceof Response) return authenticated;
    const caller: ApiCaller = {
      ...authenticated,
      usage: usageLedgerFor(app.env, deps, authenticated.account.id),
    };
    const scope = requiredScope(parts, request.method, caller.keyId);
    // A resource without a scope is open to no key; it answers like any unknown path.
    if (scope === UNMAPPED_RESOURCE_SCOPE) throw new ApiError(404, "not_found", "Not found");
    for (const needed of [scope, alsoRequiredScope(parts, request.method)]) {
      if (!needed || caller.scopes.includes(needed)) continue;
      return apiError(403, "insufficient_scope", `This API key lacks the ${needed} scope`, {
        "www-authenticate": `Bearer realm="multix", error="insufficient_scope", scope="${needed}"`,
      });
    }
    // Only the catalogs, jobs, routes, workflow plans and runs, and file actions use the decrypted keys; the other routes
    // must keep working (e.g. to revoke an API key) even if a stored key cannot be decrypted.
    const needsKeys =
      routeName === "catalog" ||
      routeName === "model-catalog" ||
      routeName === "jobs" ||
      // Saving a job scrubs its output with the account's keys.
      (routeName === "prompts" && request.method === "POST") ||
      !!filmCommand(parts) ||
      routeName === "routes" ||
      routeName === "workflow-runs" ||
      (routeName === "workflows" && parts[3] === "plan") ||
      // Which commands can take a file now depends on the keys that are saved.
      (routeName === "library" && /^(?:actions|rerun|rerun-preview)$/.test(parts[3] ?? ""));
    const keys: ProviderKeys = needsKeys ? await app.accounts.providerKeys(caller.account.id) : {};
    // Scrub the caller's own key values from any error message that echoes CLI output.
    secrets = secretValues(keys);
    return await route(app, deps, caller, keys, request, parts, url);
  } catch (error) {
    return errorResponse(error, routeName, secrets);
  }
}
