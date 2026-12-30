/**
 * Account dashboard.
 *
 *   GET  /dashboard                       sign-in landing, or the account view
 *   GET  /dashboard/login                 start GitHub sign-in, or the local sign-in form
 *   GET  /dashboard/login/github          start GitHub sign-in (when configured)
 *   POST /dashboard/login                 local sign-in (MULTIX_LOCAL_AUTH=true)
 *   GET/POST /dashboard/setup             create the bootstrap admin once (local sign-in)
 *   POST /dashboard/secrets               save or remove one provider key
 *   POST /dashboard/storage               check and save, or remove, the account's R2 settings
 *   POST /dashboard/api-keys              create, edit scopes or revoke a REST API key
 *   POST /dashboard/connections/revoke    disconnect one MCP client (revoke its grant)
 *   POST /dashboard/logout                end every dashboard session of the account
 *   …/library[/…]                         media library: library-dashboard-routes.ts, -posts.ts
 *   …/prompts[/…]                         prompt library: prompt-dashboard.ts
 *   …/library/run[/…]                     runs with library files: run-dashboard-routes.ts
 *   …/overview, /usage, /budgets, /traces, /activities: usage-dashboard-routes.ts, -posts.ts
 *
 * Every POST needs a same-origin Origin header, a valid session and the
 * account's CSRF token (local sign-in and setup: same-origin only, see
 * local-sign-in-routes.ts). Values are validated but never echoed back.
 */

import { isProviderSecretName, isValidSecretValue } from "../accounts/account-store.js";
import type { Account } from "../accounts/account-store.js";
import { parseApiKeyScopes } from "../accounts/api-key-scopes.js";
import { API_KEY_NAME_RE, ApiKeyStore, TooManyApiKeysError } from "../accounts/api-key-store.js";
import { linkExpirySeconds, r2Prefix } from "../accounts/r2-settings.js";
import {
  type AppContext,
  type AppDeps,
  oauthHelpers,
  sameOriginPost,
  signedInSession,
  usageLedgerFor,
} from "../app-context.js";
import { SESSION_COOKIE, clearCookie, csrfToken, csrfValid } from "../auth/signed-cookies.js";
import { outputLinkMaxSecondsFrom } from "../config.js";
import { html, redirect, text } from "../http-responses.js";
import type { NewApiKey } from "../pages/api-keys-card.js";
import { type ConnectedClient, dashboardPage, signInPage } from "../pages/dashboard-page.js";
import { isNoticeCode } from "../pages/notice-codes.js";
import { resolvePreferences, withPreferenceCookies } from "../pages/preferences.js";
import { RUN_PATH } from "../pages/run-pages.js";
import { logEvent } from "../redaction.js";
import { recordActivity } from "../usage/record-activity.js";
import { clientAssetResponse, isClientAsset } from "./client-asset-routes.js";
import { startGithubSignIn } from "./github-sign-in-routes.js";
import {
  LIBRARY_UPLOAD_PATH,
  handleLibraryPost,
  isLibraryPost,
  uploadTooLarge,
} from "./library-dashboard-posts.js";
import { handleLibraryGet, isLibraryGet } from "./library-dashboard-routes.js";
import {
  LOCAL_LOGIN_PATH,
  SETUP_PATH,
  SET_PASSWORD_PATH,
  finishLocalLogin,
  finishSetPassword,
  finishSetup,
  showLocalLogin,
  showSetPassword,
  showSetup,
} from "./local-sign-in-routes.js";
import { isPromptPath, promptResponse } from "./prompt-dashboard.js";
import { handleR2SettingsPost } from "./r2-settings-routes.js";
import { ROUTES_PATH, handleRoutesPage } from "./route-dashboard-routes.js";
import { handleRunGet, handleRunPost, isRunPath } from "./run-dashboard-routes.js";
import { handleUsageDashboardPost, isUsageDashboardPost } from "./usage-dashboard-posts.js";
import { handleUsageDashboardGet, isUsageDashboardGet } from "./usage-dashboard-routes.js";

/** The parts of an OAuth grant summary the revoke needs. */
interface Grant {
  id: string;
  clientId: string;
}

/**
 * A disconnected client's MCP Events subscriptions go with it, unless the
 * account keeps another grant for the same client. Runs before the grant is
 * revoked: if it fails, the connection is still listed and can be retried.
 */
async function removeClientSubscriptions(
  ctx: AppContext,
  deps: AppDeps,
  userId: string,
  grants: Grant[],
  revoked: Grant,
): Promise<number> {
  const events = deps.events ?? ctx.env.MULTIX_EVENTS;
  if (!events) return 0;
  if (grants.some((g) => g.clientId === revoked.clientId && g.id !== revoked.id)) return 0;
  return events.getByName(userId).removeByClient(revoked.clientId, `dashboard:${userId}`);
}

async function connectedClients(ctx: AppContext, account: Account): Promise<ConnectedClient[]> {
  const oauth = oauthHelpers(ctx.env);
  const grants = await oauth.listUserGrants(account.id);
  return Promise.all(
    grants.items.map(async (grant) => {
      const client = await oauth.lookupClient(grant.clientId).catch(() => null);
      return {
        grantId: grant.id,
        clientName: client?.clientName || grant.clientId,
        createdAt: grant.createdAt * 1000,
      };
    }),
  );
}

/** Signed-out visitors of a dashboard tab go to the sign-in landing. */
async function showTab(ctx: AppContext, deps: AppDeps, request: Request): Promise<Response> {
  const signedIn = await signedInSession(ctx, request);
  if (!signedIn) return redirect("/dashboard");
  const { pathname } = new URL(request.url);
  const handle = isRunPath(pathname)
    ? handleRunGet
    : isLibraryGet(pathname)
      ? handleLibraryGet
      : handleUsageDashboardGet;
  return handle(ctx, deps, request, signedIn);
}

async function showDashboard(
  ctx: AppContext,
  request: Request,
  newApiKey?: NewApiKey,
): Promise<Response> {
  const preferences = resolvePreferences(request);
  const headers = withPreferenceCookies(preferences);
  const signedIn = await signedInSession(ctx, request);
  if (!signedIn) {
    // A cookie that no longer maps to an allowed account is dropped.
    if (request.headers.get("cookie")?.includes(SESSION_COOKIE)) {
      headers.append("set-cookie", clearCookie(SESSION_COOKIE));
    }
    if (ctx.localAuth) return showLocalLogin(ctx, request, "/dashboard", headers);
    return html(200, signInPage(preferences.prefs), headers);
  }
  const { account, session } = signedIn;
  const noticeKey = new URL(request.url).searchParams.get("notice") ?? "";
  const r2 = await ctx.accounts.r2Settings(account.id);
  return html(
    200,
    dashboardPage({
      account,
      secrets: await ctx.accounts.secrets(account.id),
      r2: r2
        ? {
            bucket: r2.bucket,
            publicBaseUrl: r2.publicBaseUrl,
            prefix: r2Prefix(r2),
            endpointHost: r2.endpoint ? new URL(r2.endpoint).host : undefined,
            linkExpirySeconds: linkExpirySeconds(r2, outputLinkMaxSecondsFrom(ctx.env)),
            savedLinkExpirySeconds: r2.linkExpirySeconds,
          }
        : null,
      csrf: await csrfToken(ctx.sessionSecret, session),
      origin: ctx.origin,
      mcpUrl: `${ctx.origin}/mcp`,
      apiKeys: await new ApiKeyStore(ctx.env.ACCOUNTS_KV).list(account.id),
      newApiKey,
      clients: await connectedClients(ctx, account),
      notice: !newApiKey && isNoticeCode(noticeKey) ? noticeKey : undefined,
      prefs: preferences.prefs,
    }),
    headers,
  );
}

async function handlePost(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  pathname: string,
): Promise<Response> {
  if (!sameOriginPost(ctx, request)) return text(403, "Forbidden");
  const signedIn = await signedInSession(ctx, request);
  if (!signedIn) return redirect("/dashboard");
  const { account, session } = signedIn;
  if (pathname === LIBRARY_UPLOAD_PATH && uploadTooLarge(request)) {
    return handleLibraryPost(ctx, deps, request, signedIn, null);
  }
  const form = await request.formData();
  if (!(await csrfValid(ctx.sessionSecret, session, form.get("csrf")))) {
    return text(403, "Forbidden");
  }
  if (isLibraryPost(pathname)) return handleLibraryPost(ctx, deps, request, signedIn, form);
  if (isPromptPath(pathname)) return promptResponse(ctx, deps, request, signedIn, form);
  if (pathname === RUN_PATH) return handleRunPost(ctx, deps, request, signedIn, form);
  if (isUsageDashboardPost(pathname)) {
    return handleUsageDashboardPost(ctx, deps, request, signedIn, form);
  }
  const usage = usageLedgerFor(ctx.env, deps, account.id);
  const actor = `dashboard:${account.id}`;

  if (pathname === "/dashboard/logout") {
    await ctx.accounts.endSessions(account.id);
    await recordActivity(usage, { actor, kind: "auth.sign_out" });
    return redirect("/dashboard", { "set-cookie": clearCookie(SESSION_COOKIE) });
  }

  if (pathname === "/dashboard/secrets") {
    const name = String(form.get("name") ?? "");
    if (!isProviderSecretName(name)) return text(400, "Unknown provider key");
    if (form.get("intent") === "delete") {
      await ctx.accounts.deleteSecret(account.id, name);
      logEvent("info", "provider_key_removed", { user: account.id, name });
      await recordActivity(usage, { actor, kind: "provider_key.removed", target: name });
      return redirect("/dashboard?notice=removed");
    }
    const value = String(form.get("value") ?? "").trim();
    if (!isValidSecretValue(value)) {
      return redirect("/dashboard?notice=invalid");
    }
    await ctx.accounts.setSecret(account.id, name, value);
    logEvent("info", "provider_key_saved", { user: account.id, name });
    await recordActivity(usage, { actor, kind: "provider_key.saved", target: name });
    return redirect("/dashboard?notice=saved");
  }

  if (pathname === "/dashboard/storage") return handleR2SettingsPost(ctx, account, form, usage);

  if (pathname === "/dashboard/api-keys") {
    const store = new ApiKeyStore(ctx.env.ACCOUNTS_KV);
    if (form.get("intent") === "revoke") {
      const id = String(form.get("id") ?? "");
      const revoked = /^[A-Za-z0-9_-]{1,128}$/.test(id) && (await store.revoke(account.id, id));
      if (!revoked) return redirect("/dashboard?notice=api-key-not-found");
      logEvent("info", "api_key_revoked", { user: account.id });
      await recordActivity(usage, { actor, kind: "api_key.revoked", target: id });
      return redirect("/dashboard?notice=api-key-revoked");
    }
    if (form.get("intent") === "update-scopes") {
      const id = String(form.get("id") ?? "");
      const original = form.get("original_scopes");
      const scopes = parseApiKeyScopes(form.getAll("scope"));
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id))
        return redirect("/dashboard?notice=api-key-not-found");
      if (!scopes || typeof original !== "string")
        return redirect("/dashboard?notice=api-key-invalid-scopes");
      const result = await store.updateScopes(account.id, id, original, scopes);
      if (result === "not-found") return redirect("/dashboard?notice=api-key-not-found");
      if (result === "stale") return redirect("/dashboard?notice=api-key-scopes-stale");
      logEvent("info", "api_key_scopes_updated", { user: account.id, scopes: scopes.join(",") });
      await recordActivity(usage, {
        actor,
        kind: "api_key.scopes_updated",
        target: id,
        meta: { previous: original, scopes: scopes.join(",") },
      });
      return redirect("/dashboard?notice=api-key-scopes-updated");
    }
    const name = String(form.get("name") ?? "").trim();
    if (!API_KEY_NAME_RE.test(name)) return redirect("/dashboard?notice=api-key-invalid-name");
    const scopes = parseApiKeyScopes(form.getAll("scope"));
    if (!scopes) return redirect("/dashboard?notice=api-key-invalid-scopes");
    try {
      const { key, record } = await store.create(account.id, name, scopes);
      logEvent("info", "api_key_created", { user: account.id, scopes: scopes.join(",") });
      await recordActivity(usage, {
        actor,
        kind: "api_key.created",
        target: record.id,
        meta: { name, scopes: scopes.join(",") },
      });
      // Rendered in this response only: never stored, never put in a URL.
      return showDashboard(ctx, request, { name, key });
    } catch (error) {
      if (error instanceof TooManyApiKeysError) return redirect("/dashboard?notice=api-key-limit");
      throw error;
    }
  }

  if (pathname === "/dashboard/connections/revoke") {
    const grantId = String(form.get("grant_id") ?? "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(grantId)) return text(400, "Invalid connection");
    const oauth = oauthHelpers(ctx.env);
    const grants = (await oauth.listUserGrants(account.id)).items;
    const grant = grants.find((g) => g.id === grantId);
    const removed = grant
      ? await removeClientSubscriptions(ctx, deps, account.id, grants, grant)
      : 0;
    // revokeGrant is scoped to the account id, so another user's grant id does nothing.
    await oauth.revokeGrant(grantId, account.id);
    logEvent("info", "mcp_client_disconnected", { user: account.id, subscriptions: removed });
    if (grant) {
      await recordActivity(usage, {
        actor,
        kind: "client.disconnected",
        target: grant.clientId,
        meta: { subscriptions: removed },
      });
    }
    return redirect("/dashboard?notice=disconnected");
  }

  return text(404, "Not Found");
}

export async function handleDashboard(
  ctx: AppContext,
  request: Request,
  deps: AppDeps = {},
): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  if (request.method === "GET" || request.method === "HEAD") {
    if (pathname === "/dashboard" || pathname === "/dashboard/") return showDashboard(ctx, request);
    const returnTo = url.searchParams.get("return_to");
    if (pathname === LOCAL_LOGIN_PATH) {
      if (ctx.localAuth) return showLocalLogin(ctx, request, returnTo);
      return startGithubSignIn(ctx, returnTo ?? "/dashboard");
    }
    if (pathname === `${LOCAL_LOGIN_PATH}/github` && ctx.githubEnabled) {
      return startGithubSignIn(ctx, returnTo ?? "/dashboard");
    }
    if (pathname === SETUP_PATH && ctx.localAuth) return showSetup(ctx, request);
    if (pathname === SET_PASSWORD_PATH && ctx.localAuth) {
      return showSetPassword(ctx, request, url.searchParams.get("token") ?? "");
    }
    if (pathname === ROUTES_PATH) {
      const signedIn = await signedInSession(ctx, request);
      return signedIn ? handleRoutesPage(ctx, deps, request, signedIn) : redirect("/dashboard");
    }
    if (isPromptPath(pathname)) {
      const signedIn = await signedInSession(ctx, request);
      return signedIn ? promptResponse(ctx, deps, request, signedIn) : redirect("/dashboard");
    }
    if (isClientAsset(pathname)) return clientAssetResponse(url, ctx.origin);
    if (isLibraryGet(pathname) || isRunPath(pathname) || isUsageDashboardGet(pathname)) {
      return showTab(ctx, deps, request);
    }
    return text(404, "Not Found");
  }
  if (request.method === "POST") {
    if (ctx.localAuth && pathname === LOCAL_LOGIN_PATH) return finishLocalLogin(ctx, deps, request);
    if (ctx.localAuth && pathname === SETUP_PATH) return finishSetup(ctx, deps, request);
    if (ctx.localAuth && pathname === SET_PASSWORD_PATH)
      return finishSetPassword(ctx, deps, request);
    return handlePost(ctx, deps, request, pathname);
  }
  return text(405, "Method Not Allowed", { allow: "GET, POST" });
}
