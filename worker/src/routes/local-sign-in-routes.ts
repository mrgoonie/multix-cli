/**
 * Local sign-in (only when MULTIX_LOCAL_AUTH=true; see accounts/local-auth.ts).
 *
 *   GET  /dashboard/login?return_to=…         username/password form (+ GitHub link when configured)
 *   POST /dashboard/login                     check the password, start a dashboard session
 *   GET  /dashboard/setup                     one-time form for the bootstrap admin
 *   POST /dashboard/setup                     check the bootstrap token, create the admin, sign in
 *   GET  /dashboard/set-password?token=…      form behind a one-time link from the owner claim
 *   POST /dashboard/set-password              use the link: set username and password, sign in
 *
 * Every failed sign-in gets the same message whether the username exists or
 * not, and an unknown username still costs one PBKDF2 derivation. Passwords,
 * tokens, set-password links and usernames of failed attempts are never logged. The routes sit
 * under /dashboard, so AUTH_RATE_LIMITER (per IP) covers them.
 */

import {
  MAX_PASSWORD_CHARS,
  bootstrapTokenValid,
  hashPassword,
  isAcceptablePassword,
  isBootstrapDone,
  markBootstrapDone,
  newLocalAccountId,
  normalizeUsername,
  readLocalCredential,
  serializedSetup,
  verifyPassword,
  writeLocalCredential,
} from "../accounts/local-auth.js";
import {
  PASSWORD_LINK_PATH,
  accountHasPassword,
  deletePasswordLink,
  passwordLinkAccount,
} from "../accounts/password-link.js";
import { type AppContext, type AppDeps, sameOriginPost, usageLedgerFor } from "../app-context.js";
import { sessionCookie } from "../auth/signed-cookies.js";
import { html, redirect, text } from "../http-responses.js";
import { messagesFor } from "../pages/i18n.js";
import { localLoginPage, setPasswordPage, setupPage } from "../pages/local-auth-pages.js";
import { messagePage } from "../pages/page-layout.js";
import { resolvePreferences, withPreferenceCookies } from "../pages/preferences.js";
import { logEvent } from "../redaction.js";
import { recordActivity } from "../usage/record-activity.js";
import { safeReturnTo } from "./github-sign-in-routes.js";

export const LOCAL_LOGIN_PATH = "/dashboard/login";
export const SETUP_PATH = "/dashboard/setup";
export const SET_PASSWORD_PATH = PASSWORD_LINK_PATH;

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

/** Start the dashboard session of an account that just proved itself, and log it in Activities. */
async function signInAs(
  ctx: AppContext,
  deps: AppDeps,
  accountId: string,
  login: string,
  returnTo = "/dashboard",
): Promise<Response> {
  await recordActivity(usageLedgerFor(ctx.env, deps, accountId), {
    actor: `dashboard:${accountId}`,
    kind: "auth.sign_in",
    meta: { login },
  });
  return redirect(returnTo, { "set-cookie": await sessionCookie(ctx.sessionSecret, accountId) });
}

async function renderLogin(
  ctx: AppContext,
  request: Request,
  status: number,
  returnTo: string,
  extra: { username?: string; error?: string } = {},
  headers?: Headers,
): Promise<Response> {
  const preferences = resolvePreferences(request);
  const setupOpen = !(await isBootstrapDone(ctx.env.ACCOUNTS_KV));
  return html(
    status,
    localLoginPage({
      prefs: preferences.prefs,
      returnTo: safeReturnTo(returnTo),
      githubEnabled: ctx.githubEnabled,
      setupOpen,
      ...extra,
    }),
    headers ?? withPreferenceCookies(preferences),
  );
}

/**
 * The sign-in form; also the signed-out /dashboard landing when local sign-in
 * is on (`headers` then carries that page's preference and cookie changes).
 */
export function showLocalLogin(
  ctx: AppContext,
  request: Request,
  returnTo: string | null,
  headers?: Headers,
): Promise<Response> {
  return renderLogin(ctx, request, 200, safeReturnTo(returnTo), {}, headers);
}

export async function finishLocalLogin(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
): Promise<Response> {
  if (!sameOriginPost(ctx, request)) return text(403, "Forbidden");
  const form = await request.formData();
  const returnTo = safeReturnTo(field(form, "return_to"));
  const rawUsername = field(form, "username");
  const password = field(form, "password");
  const username = normalizeUsername(rawUsername);

  const credential =
    username && password.length <= MAX_PASSWORD_CHARS
      ? await readLocalCredential(ctx.env.ACCOUNTS_KV, username)
      : null;
  const passwordOk = await verifyPassword(credential, password.slice(0, MAX_PASSWORD_CHARS));
  const account = passwordOk && credential ? await ctx.accounts.get(credential.accountId) : null;
  if (!username || !credential || !account || !passwordOk) {
    logEvent("warn", "local_sign_in_failed", {});
    const m = messagesFor(resolvePreferences(request).prefs.lang).localAuth;
    return renderLogin(ctx, request, 401, returnTo, {
      username: rawUsername.trim().slice(0, 32),
      error: m.invalidCredentials,
    });
  }
  await ctx.accounts.upsertLocal(account.id, username);
  logEvent("info", "local_sign_in", { user: account.id });
  return signInAs(ctx, deps, account.id, username, returnTo);
}

export async function showSetup(ctx: AppContext, request: Request): Promise<Response> {
  if (await isBootstrapDone(ctx.env.ACCOUNTS_KV)) return text(404, "Not Found");
  const preferences = resolvePreferences(request);
  return html(200, setupPage({ prefs: preferences.prefs }), withPreferenceCookies(preferences));
}

export async function finishSetup(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
): Promise<Response> {
  if (!sameOriginPost(ctx, request)) return text(403, "Forbidden");
  const kv = ctx.env.ACCOUNTS_KV;
  if (await isBootstrapDone(kv)) return text(404, "Not Found");
  const form = await request.formData();
  const preferences = resolvePreferences(request);
  const m = messagesFor(preferences.prefs.lang).localAuth;
  const rawUsername = field(form, "username");
  const reject = (status: number, error: string) =>
    html(
      status,
      setupPage({ prefs: preferences.prefs, username: rawUsername.trim().slice(0, 32), error }),
      withPreferenceCookies(preferences),
    );

  if (!(await bootstrapTokenValid(ctx.env, kv, field(form, "token")))) {
    logEvent("warn", "bootstrap_token_rejected", {});
    return reject(403, m.badToken);
  }
  const username = normalizeUsername(rawUsername);
  if (!username) return reject(400, m.badUsername);
  const password = field(form, "password");
  if (!isAcceptablePassword(password)) return reject(400, m.badPassword);
  if (password !== field(form, "confirm")) return reject(400, m.passwordMismatch);

  const accountId = newLocalAccountId();
  const credential = await hashPassword(password, accountId);
  // KV has no transactions: re-check and write in the queue the owner claim
  // shares, so the form and a claim cannot both create the owner (local-auth.ts).
  const createdId = await serializedSetup(async () => {
    if (await isBootstrapDone(kv)) return null;
    const account = await ctx.accounts.upsertLocal(accountId, username);
    await writeLocalCredential(kv, username, credential);
    await markBootstrapDone(kv, account.id);
    return account.id;
  });
  if (!createdId) return text(404, "Not Found");
  logEvent("info", "bootstrap_admin_created", { user: createdId });
  return signInAs(ctx, deps, createdId, username);
}

function invalidLink(request: Request): Response {
  const preferences = resolvePreferences(request);
  const m = messagesFor(preferences.prefs.lang).localAuth;
  logEvent("warn", "password_link_rejected", {});
  return html(
    404,
    messagePage(m.linkInvalidTitle, m.linkInvalid, undefined, preferences.prefs),
    withPreferenceCookies(preferences),
  );
}

/** The form behind a set-password link; the link is checked but not used up. */
export async function showSetPassword(
  ctx: AppContext,
  request: Request,
  token: string,
): Promise<Response> {
  const kv = ctx.env.ACCOUNTS_KV;
  const accountId = await passwordLinkAccount(kv, token);
  const account = accountId ? await ctx.accounts.get(accountId) : null;
  if (!account || (await accountHasPassword(kv, account))) return invalidLink(request);
  const preferences = resolvePreferences(request);
  return html(
    200,
    setPasswordPage({ prefs: preferences.prefs, token, username: account.login }),
    withPreferenceCookies(preferences),
  );
}

/**
 * Use a set-password link: give its account a username and password and sign
 * in. A rejected form keeps the link valid; a successful one deletes it.
 */
export async function finishSetPassword(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
): Promise<Response> {
  if (!sameOriginPost(ctx, request)) return text(403, "Forbidden");
  const kv = ctx.env.ACCOUNTS_KV;
  const form = await request.formData();
  const token = field(form, "token");
  if (!(await passwordLinkAccount(kv, token))) return invalidLink(request);

  const preferences = resolvePreferences(request);
  const m = messagesFor(preferences.prefs.lang).localAuth;
  const rawUsername = field(form, "username");
  const reject = (status: number, error: string) =>
    html(
      status,
      setPasswordPage({
        prefs: preferences.prefs,
        token,
        username: rawUsername.trim().slice(0, 32),
        error,
      }),
      withPreferenceCookies(preferences),
    );
  const username = normalizeUsername(rawUsername);
  if (!username) return reject(400, m.badUsername);
  const password = field(form, "password");
  if (!isAcceptablePassword(password)) return reject(400, m.badPassword);
  if (password !== field(form, "confirm")) return reject(400, m.passwordMismatch);

  // Re-check and use the link in the setup queue, so two submissions of the
  // same link cannot both set a password (KV has no transactions).
  const outcome = await serializedSetup(async (): Promise<"invalid" | "taken" | string> => {
    const accountId = await passwordLinkAccount(kv, token);
    const account = accountId ? await ctx.accounts.get(accountId) : null;
    if (!account || (await accountHasPassword(kv, account))) return "invalid";
    const existing = await readLocalCredential(kv, username);
    if (existing && existing.accountId !== account.id) return "taken";
    await writeLocalCredential(kv, username, await hashPassword(password, account.id));
    await ctx.accounts.upsertLocal(account.id, username);
    await deletePasswordLink(kv);
    return account.id;
  });
  if (outcome === "invalid") return invalidLink(request);
  if (outcome === "taken") return reject(409, m.usernameTaken);
  logEvent("info", "owner_password_set", { user: outcome });
  return signInAs(ctx, deps, outcome, username);
}
