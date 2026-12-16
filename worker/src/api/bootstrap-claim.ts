/**
 * POST /api/v1/bootstrap/claim: a one-time, server-to-server owner claim for
 * a freshly deployed self-hosted server (for example a 1-click template whose
 * backend generated MULTIX_BOOTSTRAP_TOKEN and never showed it to anyone).
 *
 *   Authorization: Bearer <MULTIX_BOOTSTRAP_TOKEN>
 *   { "owner_email"?: string, "owner_external_id"?: string }   (at least one)
 *   → 200 { account_id, owner_email, owner_external_id, claimed_at,
 *           set_password_url, set_password_expires_at }
 *
 * The route exists only while MULTIX_LOCAL_AUTH is "true" and
 * MULTIX_BOOTSTRAP_TOKEN is at least MIN_BOOTSTRAP_TOKEN_LENGTH long; otherwise
 * it answers 404 like any unknown path (so the Cloudflare deployment, which
 * sets neither, is unaffected). A token the server generated and printed at
 * boot is not accepted here.
 *
 * The claim completes the same one-time bootstrap as /dashboard/setup
 * (accounts/local-auth.ts, `local-setup`): it creates the owner's local
 * account and closes setup, so the bootstrap token no longer opens
 * /dashboard/setup. Afterwards the token only replays the claim: the same
 * owner (identical email and external id) gets the same 200 body, anyone
 * else gets 409 already_claimed. A setup finished through the form is also
 * 409 already_claimed.
 *
 * While the owner has no password, every 200 carries a fresh one-time
 * `set_password_url` (accounts/password-link.ts) where the owner chooses a
 * username and password for local sign-in; it expires after
 * PASSWORD_LINK_TTL_SECONDS. Issuing a link invalidates the previous one, so
 * a replay never leaves more than one live link, and once the password is set
 * both fields are null: the bootstrap token can no longer reach the account.
 *
 * The token is compared in constant time and never logged; neither is the
 * owner's email or external id. Every attempt counts against
 * AUTH_RATE_LIMITER per client IP before the token is checked, so an address
 * over the limit gets 429 even with the right token. Claims and the form
 * setup run their check-and-write one at a time in this process
 * (serializedSetup), which makes them atomic on the Node server (one replica,
 * strongly consistent SQLite KV).
 */

import {
  type ClaimedOwner,
  type SetupRecord,
  configuredBootstrapToken,
  markBootstrapDone,
  newLocalAccountId,
  readSetupRecord,
  serializedSetup,
} from "../accounts/local-auth.js";
import {
  type IssuedPasswordLink,
  accountHasPassword,
  issuePasswordLink,
} from "../accounts/password-link.js";
import type { AppContext } from "../app-context.js";
import { tokensMatch } from "../http-guards.js";
import { json } from "../http-responses.js";
import { logEvent } from "../redaction.js";
import { ApiError, apiError, readJsonObject } from "./api-http.js";

export const BOOTSTRAP_CLAIM_PATH = "/api/v1/bootstrap/claim";

const BEARER_RE = /^Bearer\s+(\S+)$/i;
const MAX_EMAIL_CHARS = 254;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Printable ASCII without spaces, 1–256 characters. */
const EXTERNAL_ID_RE = /^[\x21-\x7e]{1,256}$/;
const MAX_CLAIM_BODY_BYTES = 4096;

function optionalString(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ApiError(400, "bad_request", `${name} must be a string`);
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** The owner named by the body, normalized (email lower-case), or a 400. */
export function parseClaimedOwner(body: Record<string, unknown>): ClaimedOwner {
  const rawEmail = optionalString(body, "owner_email");
  const externalId = optionalString(body, "owner_external_id");
  if (rawEmail === undefined && externalId === undefined) {
    throw new ApiError(400, "bad_request", "Send owner_email, owner_external_id or both");
  }
  const owner: ClaimedOwner = {};
  if (rawEmail !== undefined) {
    const email = rawEmail.toLowerCase();
    if (email.length > MAX_EMAIL_CHARS || !EMAIL_RE.test(email)) {
      throw new ApiError(400, "bad_request", "owner_email is not a valid email address");
    }
    owner.email = email;
  }
  if (externalId !== undefined) {
    if (!EXTERNAL_ID_RE.test(externalId)) {
      throw new ApiError(
        400,
        "bad_request",
        "owner_external_id must be 1-256 printable ASCII characters without spaces",
      );
    }
    owner.externalId = externalId;
  }
  return owner;
}

function sameOwner(a: ClaimedOwner | undefined, b: ClaimedOwner): boolean {
  return !!a && a.email === b.email && a.externalId === b.externalId;
}

function claimBody(
  record: SetupRecord & { owner: ClaimedOwner },
  link: IssuedPasswordLink | null,
): Record<string, unknown> {
  return {
    account_id: record.accountId,
    owner_email: record.owner.email ?? null,
    owner_external_id: record.owner.externalId ?? null,
    claimed_at: new Date(record.doneAt).toISOString(),
    set_password_url: link?.url ?? null,
    set_password_expires_at: link ? new Date(link.expiresAt).toISOString() : null,
  };
}

/** A fresh set-password link while the owner has no password, else null. */
async function linkFor(ctx: AppContext, accountId: string): Promise<IssuedPasswordLink | null> {
  const kv = ctx.env.ACCOUNTS_KV;
  const account = await ctx.accounts.get(accountId);
  if (!account || (await accountHasPassword(kv, account))) return null;
  return issuePasswordLink(kv, ctx.origin, accountId);
}

function alreadyClaimed(): Response {
  return apiError(409, "already_claimed", "This server already has an owner");
}

/** 429 when this client IP is over AUTH_RATE_LIMITER, else null. */
async function rateLimited(ctx: AppContext, request: Request): Promise<Response | null> {
  const limiter = ctx.env.AUTH_RATE_LIMITER;
  if (!limiter) return null;
  const key = request.headers.get("cf-connecting-ip") ?? "unknown";
  const { success } = await limiter.limit({ key });
  if (success) return null;
  logEvent("warn", "bootstrap_claim_rate_limited", {});
  return apiError(429, "rate_limited", "Too many requests", { "retry-after": "60" });
}

function rejectToken(): Response {
  logEvent("warn", "bootstrap_claim_rejected", {});
  return apiError(401, "unauthorized", "Send MULTIX_BOOTSTRAP_TOKEN as Authorization: Bearer", {
    "www-authenticate": 'Bearer realm="multix-bootstrap"',
  });
}

export async function handleBootstrapClaim(ctx: AppContext, request: Request): Promise<Response> {
  const expected = configuredBootstrapToken(ctx.env);
  if (!expected) return apiError(404, "not_found", "Not found");
  if (request.method !== "POST") {
    return apiError(405, "method_not_allowed", "Method not allowed", { allow: "POST" });
  }
  // Before the token check, so a limited address learns nothing about a guess.
  const limited = await rateLimited(ctx, request);
  if (limited) return limited;
  const presented = BEARER_RE.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  if (!presented || !(await tokensMatch(presented, expected))) return rejectToken();

  // Throws ApiError (400, 413, 415); the router turns it into the error response.
  const owner = parseClaimedOwner(await readJsonObject(request, MAX_CLAIM_BODY_BYTES));

  return serializedSetup(async () => {
    const kv = ctx.env.ACCOUNTS_KV;
    const existing = await readSetupRecord(kv);
    if (existing) {
      if (existing.owner && sameOwner(existing.owner, owner)) {
        const link = await linkFor(ctx, existing.accountId);
        return json(200, claimBody({ ...existing, owner: existing.owner }, link));
      }
      logEvent("warn", "bootstrap_claim_conflict", {});
      return alreadyClaimed();
    }
    const accountId = newLocalAccountId();
    const now = Date.now();
    await ctx.accounts.createClaimedOwner(accountId, owner.email, now);
    const record = await markBootstrapDone(kv, accountId, now, owner);
    logEvent("info", "bootstrap_owner_claimed", { user: accountId });
    return json(200, claimBody({ ...record, owner }, await linkFor(ctx, accountId)));
  });
}
