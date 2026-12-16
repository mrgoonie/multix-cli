/**
 * One-time set-password links for the owner created by POST
 * /api/v1/bootstrap/claim (api/bootstrap-claim.ts). That owner has a local
 * account but no password, so the claim returns a link to
 * /dashboard/set-password where the owner picks a username and password.
 *
 * ACCOUNTS_KV entry `local-password-link`: `{ hash, accountId, expiresAt }`,
 * the base64url SHA-256 of the link's token (the token itself is never
 * stored or logged). There is one entry, so issuing a link replaces (and
 * invalidates) the previous one: replaying the claim never leaves more than
 * one live link. Using the link deletes the entry, and once the owner has a
 * password the claim issues no link at all. Links expire after
 * PASSWORD_LINK_TTL_SECONDS.
 *
 * Web Crypto only (runs in the Worker and the Node server).
 */

import { tokensMatch } from "../http-guards.js";
import { randomBase64Url } from "./base64.js";
import { normalizeUsername, readLocalCredential, sha256Base64Url } from "./local-auth.js";

export const PASSWORD_LINK_PATH = "/dashboard/set-password";
export const PASSWORD_LINK_TTL_SECONDS = 15 * 60;

const LINK_KEY = "local-password-link";
const TOKEN_BYTES = 32;
/** base64url of TOKEN_BYTES random bytes. */
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

interface PasswordLinkRecord {
  hash: string;
  accountId: string;
  expiresAt: number;
}

export interface IssuedPasswordLink {
  /** Absolute URL carrying the token; return it once, never log it. */
  url: string;
  expiresAt: number;
}

/** Issue a fresh link for `accountId`, replacing any earlier one. */
export async function issuePasswordLink(
  kv: KVNamespace,
  origin: string,
  accountId: string,
  now = Date.now(),
): Promise<IssuedPasswordLink> {
  const token = randomBase64Url(TOKEN_BYTES);
  const expiresAt = now + PASSWORD_LINK_TTL_SECONDS * 1000;
  const record: PasswordLinkRecord = { hash: await sha256Base64Url(token), accountId, expiresAt };
  await kv.put(LINK_KEY, JSON.stringify(record), { expirationTtl: PASSWORD_LINK_TTL_SECONDS });
  return { url: `${origin}${PASSWORD_LINK_PATH}?token=${token}`, expiresAt };
}

/**
 * The account id the link `token` was issued for, or null when the token is
 * malformed, unknown, replaced or expired. The comparison is constant-time.
 */
export async function passwordLinkAccount(
  kv: KVNamespace,
  token: string,
  now = Date.now(),
): Promise<string | null> {
  if (!TOKEN_RE.test(token)) return null;
  const record = await kv.get<PasswordLinkRecord>(LINK_KEY, { type: "json" });
  if (!record || typeof record.hash !== "string" || typeof record.accountId !== "string") {
    return null;
  }
  if (!(typeof record.expiresAt === "number" && now < record.expiresAt)) return null;
  return (await tokensMatch(await sha256Base64Url(token), record.hash)) ? record.accountId : null;
}

/** Use up the current link (after a password was set). */
export async function deletePasswordLink(kv: KVNamespace): Promise<void> {
  await kv.delete(LINK_KEY);
}

/** Whether the local account already has a password (a credential under its login points at it). */
export async function accountHasPassword(
  kv: KVNamespace,
  account: { id: string; login: string },
): Promise<boolean> {
  const username = normalizeUsername(account.login);
  if (!username) return false;
  return (await readLocalCredential(kv, username))?.accountId === account.id;
}
