/**
 * The secret part of a public link: `/share/<secret><sealed account id>`.
 *
 * The secret is 256 random bits; the library keeps only its hash. A visitor
 * is nobody, so the link itself has to say whose library to ask: the account
 * id follows the secret, encrypted with the server's key and bound to the
 * secret. A made-up link fails that check before any library is asked.
 */

import { base64UrlToBytes, bytesToBase64Url, randomBase64Url } from "../accounts/base64.js";
import { sha256Hex } from "./storage-binding.js";

export const SHARE_PATH = "/share";
const SECRET_BYTES = 32;
const SECRET_CHARS = 43;
const IV_BYTES = 12;
export const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{80,512}$/;

const encoder = new TextEncoder();
const boundTo = (secret: string) => encoder.encode(`multix-share-link:v1:${secret}`);
const hashOf = (secret: string) => sha256Hex(`multix-share:v1:${secret}`);

export interface ShareToken {
  /** Goes into the link and nowhere else. */
  token: string;
  tokenHash: string;
}

export async function newShareToken(key: CryptoKey, userId: string): Promise<ShareToken> {
  const secret = randomBase64Url(SECRET_BYTES);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: boundTo(secret) },
      key,
      encoder.encode(userId),
    ),
  );
  const tail = new Uint8Array(IV_BYTES + sealed.length);
  tail.set(iv);
  tail.set(sealed, IV_BYTES);
  return { token: `${secret}${bytesToBase64Url(tail)}`, tokenHash: await hashOf(secret) };
}

/** Whose library a link leads to and the hash to ask it for; null for anything this server did not make. */
export async function readShareToken(
  key: CryptoKey,
  token: string,
): Promise<{ userId: string; tokenHash: string } | null> {
  if (!SHARE_TOKEN_RE.test(token)) return null;
  const secret = token.slice(0, SECRET_CHARS);
  try {
    const tail = base64UrlToBytes(token.slice(SECRET_CHARS));
    const userId = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: tail.slice(0, IV_BYTES), additionalData: boundTo(secret) },
      key,
      tail.slice(IV_BYTES),
    );
    return { userId: new TextDecoder().decode(userId), tokenHash: await hashOf(secret) };
  } catch {
    return null;
  }
}
