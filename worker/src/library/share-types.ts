/**
 * Public links to files of the library ("shares"). A link names one file or
 * one collection and is found only by the hash of its secret, so nothing that
 * is stored, listed or backed up can open it.
 */

import type { Asset, CollectionProblem } from "./library-types.js";

export const SHARE_ID_RE = /^shr_[0-9a-f]{32}$/;
/** Links of one account that work at the same time. */
export const MAX_ACTIVE_SHARES = 500;
/** Files a link to a collection can pin. */
export const MAX_SHARED_FILES = 5_000;
/** Files on one page of a public link. */
export const SHARED_PAGE = 60;
/** Wrong passwords a link takes within PASSWORD_WINDOW_MS before it asks to wait. */
export const MAX_PASSWORD_ATTEMPTS = 10;
export const PASSWORD_WINDOW_MS = 15 * 60_000;
/** How long links that stopped working stay in the list. */
export const ENDED_SHARES_KEPT_MS = 30 * 86_400_000;

export const SHARE_KINDS = ["asset", "collection"] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];
export const SHARE_STATES = ["active", "expired", "revoked"] as const;
export type ShareState = (typeof SHARE_STATES)[number];

/** A password as it is kept: PBKDF2-SHA256, salt and hash in base64url. */
export interface SharePassword {
  hash: string;
  salt: string;
  iterations: number;
}

export interface ShareRequest {
  /** SHA-256 of the secret in the link; the secret itself never gets here. */
  tokenHash: string;
  target: { assetId: string; version: number } | { collectionId: string };
  title: string;
  /** False: the link shows whatever the file or the collection is when it is opened. */
  pinned: boolean;
  password: SharePassword | null;
  /** Milliseconds it works for; null: until it is revoked. */
  lifetime: number | null;
}

export interface Share {
  id: string;
  kind: ShareKind;
  assetId: string | null;
  collectionId: string | null;
  title: string;
  pinned: boolean;
  /** Files it was made with; null when it follows its collection. */
  files: number | null;
  password: boolean;
  state: ShareState;
  expiresAt: number | null;
  revokedAt: number | null;
  createdAt: number;
}

export type ShareProblem =
  | "not_found"
  | "share_not_found"
  | "share_empty"
  | "share_too_large"
  | "limit_reached"
  | Extract<CollectionProblem, "collection_not_found">;
export type ShareResult = { share: Share } | { problem: ShareProblem };

/** A file as a link names it: `item` means nothing outside that link. */
export interface SharedFile {
  item: string;
  asset: Asset;
}

/**
 * What a visitor may see. `gone` is the one answer for a link that never
 * existed, expired or was revoked; `locked` for one whose password is missing.
 */
export type SharedPage =
  | { state: "gone" }
  | { state: "locked"; id: string }
  | { state: "open"; id: string; title: string; files: SharedFile[]; more: boolean };
export type SharedItem =
  | { state: "gone" }
  | { state: "locked"; id: string }
  | { state: "open"; file: SharedFile };
export type PasswordCheck =
  | { state: "gone" }
  | { state: "open"; id: string }
  | { state: "wrong" }
  /** Too many wrong ones: nobody can try again before `retryAt`. */
  | { state: "busy"; retryAt: number };
