/**
 * Making, listing and ending public links to files. Part of LibraryService,
 * with the same rules: it checks input, shapes answers and raises
 * LibraryError. What visitors get is in routes/share-routes.ts.
 */

import { bytesToBase64Url } from "../accounts/base64.js";
import { PBKDF2_ITERATIONS, pbkdf2 } from "../accounts/local-auth.js";
import type { AccountLibraryStub } from "./account-library.js";
import { bad, flag, isEmpty, text, wholeNumber } from "./input-checks.js";
import { LibraryError } from "./library-errors.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import type { Asset } from "./library-types.js";
import { parseAssetRef } from "./library-views.js";
import { parseCollectionId } from "./organise-input.js";
import type { ShareToken } from "./share-link.js";
import {
  MAX_ACTIVE_SHARES,
  MAX_SHARED_FILES,
  SHARE_ID_RE,
  type Share,
  type SharePassword,
  type ShareProblem,
  type ShareRequest,
  type ShareResult,
} from "./share-types.js";

export const MIN_SHARE_PASSWORD_CHARS = 8;
export const MAX_SHARE_PASSWORD_CHARS = 128;
export const MIN_SHARE_SECONDS = 60;
export const MAX_SHARE_SECONDS = 365 * 86_400;
export const MAX_SHARE_TITLE_CHARS = 200;

const PROBLEMS: Record<ShareProblem, string> = {
  not_found: "File not found",
  collection_not_found: "Collection not found",
  share_not_found: "Public link not found",
  share_empty:
    "This collection has no files to keep in the link: add some first, or make a link that follows the collection (pinned: false)",
  share_too_large: `A link can keep at most ${MAX_SHARED_FILES} files: make one that follows the collection (pinned: false), or share a smaller collection`,
  limit_reached: `At most ${MAX_ACTIVE_SHARES} public links can work at a time: revoke one first`,
};

const iso = (time: number | null): string | null =>
  time === null ? null : new Date(time).toISOString();

function shareView(share: Share, storage: ConnectedStorage | null) {
  return {
    id: share.id,
    kind: share.kind,
    asset_id: share.assetId,
    collection_id: share.collectionId,
    /** Visitors see it as the heading. */
    title: share.title,
    /** false: it shows the current version of the file, or whatever is in the collection when it is opened. */
    pinned: share.pinned,
    /** Files it was made with; null when it follows its collection or was revoked. */
    files: share.files,
    password: share.password,
    state: share.state,
    expires_at: iso(share.expiresAt),
    revoked_at: iso(share.revokedAt),
    created_at: iso(share.createdAt) as string,
    /**
     * The bucket is also served at a public URL, so whoever knows the address of a file there
     * opens it without this link and after it ended. null: no bucket is connected.
     */
    originals_public: storage ? Boolean(storage.settings.publicBaseUrl) : null,
  };
}
export type ShareView = ReturnType<typeof shareView>;

export interface ShareInput {
  id?: unknown;
  version?: unknown;
  collection_id?: unknown;
  title?: unknown;
  pinned?: unknown;
  password?: unknown;
  expires_in_seconds?: unknown;
}

function shareOf(result: ShareResult): Share {
  if ("share" in result) return result.share;
  throw new LibraryError(result.problem, PROBLEMS[result.problem]);
}

async function passwordOf(value: unknown): Promise<SharePassword | null> {
  if (isEmpty(value)) return null;
  const fits =
    typeof value === "string" &&
    value.length >= MIN_SHARE_PASSWORD_CHARS &&
    value.length <= MAX_SHARE_PASSWORD_CHARS;
  if (!fits) {
    bad(`password must be ${MIN_SHARE_PASSWORD_CHARS} to ${MAX_SHARE_PASSWORD_CHARS} characters`);
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return {
    hash: await pbkdf2(value as string, salt, PBKDF2_ITERATIONS),
    salt: bytesToBase64Url(salt),
    iterations: PBKDF2_ITERATIONS,
  };
}

interface StorageAccess {
  connected(): Promise<ConnectedStorage | null>;
  /** Fails when there is none. */
  required(): Promise<ConnectedStorage>;
}

export interface ShareLinks {
  newToken(): Promise<ShareToken>;
  urlOf(token: string): string;
}

export class LibrarySharing {
  constructor(
    private readonly index: AccountLibraryStub,
    private readonly storage: StorageAccess,
    private readonly find: (id: unknown, version?: unknown) => Promise<Asset>,
    private readonly links: ShareLinks,
    private readonly now: () => number,
  ) {}

  private async targetOf(
    input: ShareInput,
    pinned: boolean,
    storage: ConnectedStorage,
  ): Promise<{ target: ShareRequest["target"]; name: string }> {
    if (!isEmpty(input.collection_id)) {
      if (!isEmpty(input.version)) bad("version belongs to a file, not to a collection");
      const id = parseCollectionId(input.collection_id);
      const collection = await this.index.collection(id);
      if (!collection) throw new LibraryError("collection_not_found", "Collection not found");
      return { target: { collectionId: id }, name: collection.name };
    }
    const named = !isEmpty(input.version) || Boolean(parseAssetRef(input.id)?.version);
    if (!pinned && named) bad("A link to one version cannot follow the file: leave out pinned");
    const { id, version, name, bindingId, missingAt } = await this.find(input.id, input.version);
    if (bindingId !== storage.binding.id) {
      throw new LibraryError(
        "storage_disconnected",
        "This file is in a bucket that is no longer connected: connect that bucket again to share it",
      );
    }
    if (missingAt !== null) {
      throw new LibraryError("file_missing", "The bucket no longer has this file");
    }
    return { target: { assetId: id, version }, name };
  }

  /** The answer has the only copy of the link: it cannot be read again. */
  async create(input: ShareInput) {
    if (isEmpty(input.id) === isEmpty(input.collection_id)) {
      bad("Name what to share: id for a file, or collection_id for a collection");
    }
    const pinned = isEmpty(input.pinned) ? true : flag(input.pinned, "pinned");
    const title = text(input.title, "title", MAX_SHARE_TITLE_CHARS)?.trim();
    const seconds = isEmpty(input.expires_in_seconds)
      ? null
      : wholeNumber(
          input.expires_in_seconds,
          "expires_in_seconds",
          MIN_SHARE_SECONDS,
          MAX_SHARE_SECONDS,
        );
    const storage = await this.storage.required();
    const { target, name } = await this.targetOf(input, pinned, storage);
    const [password, { token, tokenHash }] = await Promise.all([
      passwordOf(input.password),
      this.links.newToken(),
    ]);
    const share = shareOf(
      await this.index.createShare({
        tokenHash,
        target,
        title: title || name,
        pinned,
        password,
        expiresAt: seconds === null ? null : this.now() + seconds * 1000,
      }),
    );
    return { share: shareView(share, storage), url: this.links.urlOf(token) };
  }

  /** Newest first; those that ended stay for 30 days. */
  async list() {
    const [shares, storage] = await Promise.all([this.index.shares(), this.storage.connected()]);
    return { shares: shares.map((share) => shareView(share, storage)) };
  }

  async get(id: unknown): Promise<ShareView> {
    const { shares } = await this.list();
    const share = shares.find((one) => one.id === id);
    if (!share) throw new LibraryError("share_not_found", PROBLEMS.share_not_found);
    return share;
  }

  /** The link stops working at once, for people who opened it before too. Safe to repeat. */
  async revoke(id: unknown): Promise<ShareView> {
    if (typeof id !== "string" || !SHARE_ID_RE.test(id)) {
      throw new LibraryError("share_not_found", PROBLEMS.share_not_found);
    }
    const result = await this.index.revokeShare(id);
    return shareView(shareOf(result), await this.storage.connected());
  }
}
