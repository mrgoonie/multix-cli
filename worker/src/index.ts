/**
 * multix remote MCP server for Cloudflare Workers, with OAuth and an account dashboard.
 *
 *   GET  /health                                    public, minimal: { ok: true }
 *   POST /mcp                                       MCP Streamable HTTP (2025 and 2026-07-28 with
 *                                                   MCP Events); OAuth access token required
 *   GET  /.well-known/oauth-protected-resource/mcp  RFC 9728 metadata (library)
 *   GET  /.well-known/oauth-authorization-server    RFC 8414 metadata (library)
 *   POST /oauth/register, /oauth/token              DCR and token endpoint (library)
 *   *    /oauth/authorize                           consent page (sign-in first)
 *   GET  /oauth/github/callback                     GitHub sign-in callback (404 without GitHub secrets)
 *   GET  /models, /models.json                     public model list with per-provider prices
 *   *    /share/…                                   public links to library files, no sign-in (routes/share-routes.ts)
 *   *    /dashboard[/…]                             account dashboard (provider keys, storage, API keys, clients),
 *                                                   GitHub or local sign-in (MULTIX_LOCAL_AUTH), one-time admin setup
 *   *    /api/v1/…                                  REST API; account API key required (api/api-router.ts)
 *                                                   (incl. /api/v1/events: job event webhooks, events/)
 *   GET  /api/docs                                  REST API reference (public)
 *
 * Each MCP request runs with the provider keys of the account that approved
 * the client, decrypted for that request only. The Worker itself never spawns
 * the CLI and never touches a file system: `multix_run` jobs run in a
 * per-job container owned by the MultixJobContainer Durable Object.
 */

import {
  OAuthProvider,
  type OAuthResourceAuth,
  insufficientScope,
} from "@cloudflare/workers-oauth-provider";
import { toolEnvFor } from "./accounts/account-store.js";
import { accountAllowed } from "./accounts/allowlist.js";
import { API_PREFIX, handleApi } from "./api/api-router.js";
import {
  type AppDeps,
  libraryIndexFor,
  publicOrigin,
  resolveAppContext,
  usageLedgerFor,
} from "./app-context.js";
import { type WorkerEnv, serverSettings } from "./config.js";
import { eventsContextFor } from "./events/events-context.js";
import { FAVICON_PATH, faviconResponse } from "./favicon.js";
import { html, json, text } from "./http-responses.js";
import { jobsContextFor } from "./jobs/job-context.js";
import { serverDiscovery } from "./jobs/server-discovery.js";
import { serverPriceFeed } from "./jobs/server-price-feed.js";
import { libraryServiceFor } from "./library/library-service.js";
import { handleMcpRequest } from "./mcp-api-handler.js";
import { apiDocsPage } from "./pages/api-docs-page.js";
import { resolvePreferences, withPreferenceCookies } from "./pages/preferences.js";
import { PresetStore } from "./presets/preset-store.js";
import { PromptService } from "./prompts/prompt-service.js";
import { logEvent } from "./redaction.js";
import { reviewsContextFor } from "./reviews/shared-review-service.js";
import { handleDashboard } from "./routes/dashboard-routes.js";
import { GITHUB_CALLBACK_PATH, finishGithubSignIn } from "./routes/github-sign-in-routes.js";
import { handleModels, isModelsPath } from "./routes/models-routes.js";
import {
  AUTHORIZE_PATH,
  type GrantProps,
  MCP_SCOPE,
  handleAuthorize,
} from "./routes/oauth-authorize-routes.js";
import { handleShare, isSharePath } from "./routes/share-routes.js";
import { recordActivity } from "./usage/record-activity.js";

const API_DOCS_PATH = "/api/docs";

function notConfigured(): Response {
  logEvent("error", "server_not_configured", {});
  return text(503, "Service Unavailable");
}

/** The library validated the token; it leaves checking the token's scope to the handler. */
function tokenAuth(ctx: ExecutionContext): OAuthResourceAuth | undefined {
  return (ctx as ExecutionContext & { auth?: OAuthResourceAuth }).auth;
}

function grantProps(ctx: ExecutionContext): GrantProps | undefined {
  const props = (ctx as ExecutionContext & { props?: unknown }).props as
    | Partial<GrantProps>
    | undefined;
  if (typeof props?.userId !== "string") return undefined;
  return { userId: props.userId, ...(props.share === true ? { share: true } : {}) };
}

/** /mcp with a valid token: load the account, enforce allowlist and rate limit, run the tools. */
async function handleAuthenticatedMcp(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionContext,
  deps: AppDeps,
): Promise<Response> {
  const auth = tokenAuth(ctx);
  if (!auth?.scope.includes(MCP_SCOPE)) {
    return auth ? insufficientScope(auth, [MCP_SCOPE]) : text(401, "Unauthorized");
  }
  const app = await resolveAppContext(env, deps);
  if (!app) return notConfigured();
  const props = grantProps(ctx);
  const account = props ? await app.accounts.get(props.userId) : null;
  if (!account || !(await accountAllowed(env, account))) {
    return text(403, "Forbidden");
  }
  if (env.MCP_RATE_LIMITER) {
    const { success } = await env.MCP_RATE_LIMITER.limit({ key: account.id });
    if (!success) return text(429, "Too Many Requests", { "retry-after": "60" });
  }
  const keys = await app.accounts.providerKeys(account.id);
  const toolEnv = toolEnvFor(serverSettings(env), keys);
  const jobs = jobsContextFor(env, app, account.id, keys, deps, {
    source: "mcp",
    clientId: `mcp:${auth.clientId}`,
  });
  const events = eventsContextFor(env, app, deps, account.id, auth.clientId);
  const registries = deps.skills ?? env.MULTIX_SKILLS;
  const skills = { userId: account.id, registries };
  const authoring = registries ? { userId: account.id, registries } : undefined;
  const reviews = reviewsContextFor(env, account, jobs, deps.reviews);
  const presets = new PresetStore(env.ACCOUNTS_KV, account.id);
  const library = libraryIndexFor(env, deps, account.id) && {
    library: libraryServiceFor(app, deps, account.id, keys),
    maySharePublicly: props?.share === true,
    record: (kind: string, target: string) =>
      recordActivity(usageLedgerFor(env, deps, account.id), {
        actor: `mcp:${auth.clientId}`,
        kind,
        target,
      }),
  };
  const index = libraryIndexFor(env, deps, account.id);
  return handleMcpRequest(request, toolEnv, {
    prompts: index && new PromptService(index),
    jobs,
    events,
    skills,
    authoring,
    reviews,
    presets,
    library,
    discovery: serverDiscovery(env, app.fetch as typeof fetch),
    priceFeed: serverPriceFeed(env, app.fetch as typeof fetch),
  });
}

/** Everything that is not the protected /mcp resource or a library-owned OAuth endpoint. */
async function handleDefault(request: Request, env: WorkerEnv, deps: AppDeps): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/health") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return text(405, "Method Not Allowed", { allow: "GET, HEAD" });
    }
    return json(200, { ok: true });
  }
  if (pathname === FAVICON_PATH) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return text(405, "Method Not Allowed", { allow: "GET, HEAD" });
    }
    return faviconResponse();
  }
  const isDashboard = pathname === "/dashboard" || pathname.startsWith("/dashboard/");
  const isApi = pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`);
  if (isModelsPath(pathname)) return handleModels(request, env, deps);
  if (pathname === API_DOCS_PATH) {
    const origin = publicOrigin(env);
    if (!origin) return notConfigured();
    if (request.method !== "GET" && request.method !== "HEAD") {
      return text(405, "Method Not Allowed", { allow: "GET, HEAD" });
    }
    const preferences = resolvePreferences(request);
    return html(200, apiDocsPage(origin, preferences.prefs), withPreferenceCookies(preferences));
  }
  const isShare = isSharePath(pathname);
  const isAuthorize = pathname === AUTHORIZE_PATH;
  if (!isAuthorize && pathname !== GITHUB_CALLBACK_PATH && !isDashboard && !isApi && !isShare) {
    return text(404, "Not Found");
  }
  const app = await resolveAppContext(env, deps);
  if (!app) return notConfigured();
  if (isApi) return handleApi(app, deps, request);
  if (isShare) return handleShare(app, deps, request);
  if (isAuthorize) return handleAuthorize(app, request, deps);
  if (pathname === GITHUB_CALLBACK_PATH) {
    if (!app.githubEnabled) return text(404, "Not Found");
    if (request.method !== "GET") return text(405, "Method Not Allowed", { allow: "GET" });
    return finishGithubSignIn(app, request, deps);
  }
  return handleDashboard(app, request, deps);
}

function createOAuthProvider(origin: string, deps: AppDeps): OAuthProvider<WorkerEnv> {
  return new OAuthProvider<WorkerEnv>({
    apiRoute: "/mcp",
    apiHandler: {
      fetch: (request, env, ctx) => handleAuthenticatedMcp(request, env as WorkerEnv, ctx, deps),
    },
    defaultHandler: {
      fetch: (request, env) => handleDefault(request as Request, env as WorkerEnv, deps),
    },
    authorizeEndpoint: AUTHORIZE_PATH,
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: [MCP_SCOPE],
    requiredScopes: [MCP_SCOPE],
    // URL client ids (MCP Client ID Metadata Documents); needs global_fetch_strictly_public.
    clientIdMetadataDocumentEnabled: true,
    resourceMetadata: {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      resource_name: "multix MCP",
    },
  });
}

/**
 * Paths that start a sign-in, may fetch a client metadata document, or change
 * state; rate limited per IP when AUTH_RATE_LIMITER is bound.
 */
function isAuthRequest(request: Request, pathname: string): boolean {
  if (
    pathname === "/dashboard/login" ||
    pathname === "/dashboard/login/github" ||
    pathname === "/dashboard/setup" ||
    pathname === "/dashboard/set-password" ||
    pathname === GITHUB_CALLBACK_PATH ||
    pathname === AUTHORIZE_PATH
  ) {
    return true;
  }
  return (
    request.method === "POST" &&
    (pathname.startsWith("/oauth/") || pathname.startsWith("/dashboard") || isSharePath(pathname))
  );
}

export function createWorker(deps: AppDeps = {}): ExportedHandler<WorkerEnv> {
  const providers = new Map<string, OAuthProvider<WorkerEnv>>();
  return {
    async fetch(request, env, ctx) {
      const req = request as unknown as Request;
      const { pathname } = new URL(req.url);
      if (pathname === "/health") return handleDefault(req, env, deps);
      const origin = publicOrigin(env);
      if (!origin || !env.OAUTH_KV) return notConfigured();

      if (env.AUTH_RATE_LIMITER && isAuthRequest(req, pathname)) {
        const key = req.headers.get("cf-connecting-ip") ?? "unknown";
        const { success } = await env.AUTH_RATE_LIMITER.limit({ key });
        if (!success) return text(429, "Too Many Requests", { "retry-after": "60" });
      }

      let provider = providers.get(origin);
      if (!provider) {
        provider = createOAuthProvider(origin, deps);
        providers.set(origin, provider);
      }
      return provider.fetch(request, env, ctx);
    },
  };
}

export { AccountEvents } from "./events/account-events.js";
export { AccountJobQuota } from "./jobs/account-job-quota.js";
export { MultixJobContainer } from "./jobs/multix-job-container.js";
export { AccountLibrary } from "./library/account-library.js";
export { CatalogReviews } from "./reviews/catalog-reviews.js";
export { AccountSkills } from "./skills/account-skills.js";
export { AccountUsage } from "./usage/account-usage.js";

export default createWorker();
