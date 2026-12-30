/**
 * The media library as clients use it. REST, MCP and the dashboard are thin
 * wrappers around this one class: it checks input, combines the index with
 * the account's current storage, shapes the answers and raises LibraryError.
 *
 * It is built for one authenticated account; no method takes an account id.
 */

import { pinnedReference } from "../../../src/media-library/media-reference.js";
import { linkExpirySeconds, normaliseR2Prefix, r2Prefix } from "../accounts/r2-settings.js";
import type { AppContext, AppDeps } from "../app-context.js";
import { libraryIndexFor, usageLedgerFor } from "../app-context.js";
import { outputLinkMaxSecondsFrom } from "../config.js";
import type { ProviderKeys } from "../provider-secret-names.js";
import { activeWorkflows } from "../skills/active-workflows.js";
import { R2Client, R2RequestError } from "../storage/r2-client.js";
import type { SettledUsage } from "../usage/cost-source.js";
import type { AccountLibraryStub } from "./account-library.js";
import type { AiLedger } from "./ai-runner.js";
import { CostReader } from "./cost-reader.js";
import { LibraryCosts } from "./cost-report.js";
import { LibraryCostWatch } from "./cost-watch.js";
import { bad, isEmpty, text, wholeNumber } from "./input-checks.js";
import { LibraryAi } from "./library-ai.js";
import { LibraryAnalyses } from "./library-analyses.js";
import { type AccountSealer, LibraryBackups } from "./library-backups.js";
import { LibraryError, lineageError, storageCall } from "./library-errors.js";
import { DEFAULT_ASSET_PAGE, MAX_ASSET_PAGE, isAssetCursor } from "./library-index.js";
import { LibraryLineage } from "./library-lineage.js";
import { LibraryOrganiser } from "./library-organiser.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import { LibrarySearch } from "./library-search.js";
import { LibrarySharing, type ShareLinks } from "./library-sharing.js";
import { LibraryTrash } from "./library-trash.js";
import {
  type Asset,
  type Backfill,
  LIBRARY_SNAPSHOT_FORMAT,
  type Upload,
} from "./library-types.js";
import { type AssetView, assetView, parseAssetRef } from "./library-views.js";
import { mediaActions } from "./media-actions.js";
import { REFERENCE_FORMS, referenceError } from "./media-resolver.js";
import { type FilterInput, parseFilter } from "./organise-input.js";
import type { ByteRange } from "./preview-types.js";
import { SHARE_PATH, newShareToken } from "./share-link.js";
import { accountFolder, outputDirectories, storageBindingOf } from "./storage-binding.js";
import type { ActiveWork } from "./trash-types.js";
import {
  MAX_DIRECT_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  type UploadInput,
  assertUploadSize,
  parseUpload,
} from "./upload-input.js";

/** Lifetime of a download link unless the caller or the account's settings say less. */
export const DOWNLOAD_LINK_SECONDS = 3_600;
/** Lifetime of a link to send a file to; ask again for a new one. */
export const UPLOAD_LINK_SECONDS = 3_600;
const UPLOAD_ID_RE = /^up_[0-9a-f]{32}$/;
const MIN_LINK_SECONDS = 60;
const MAX_EXTRA_DIRECTORIES = 5;
const STORAGE_TIMEOUT_MS = 30_000;

export interface LibraryServiceDeps {
  index: AccountLibraryStub;
  /** The account's ledger, where costs come from; undefined on a server without one. */
  usage?: SettledUsage & AiLedger;
  /** The account's storage as configured now; null without any. */
  storage(): Promise<ConnectedStorage | null>;
  /** The account's own folder under a directory of the bucket. */
  folder(directory: string): Promise<string>;
  /** Longest link lifetime this server allows. */
  linkMaxSeconds: number;
  /** The caller's saved provider keys, to tell which commands can run now. */
  keys?: ProviderKeys;
  /** The account's saved provider keys, read when they are needed. */
  savedKeys(): Promise<ProviderKeys>;
  /** Keeps the account's recovery key. */
  sealer: AccountSealer;
  /** Makes the public links of this account. */
  shareLinks: ShareLinks;
  /** Library files that workflows of this account still use; throws when that cannot be told. */
  activeWork(): Promise<ActiveWork>;
  now?: () => number;
}

const iso = (time: number): string => new Date(time).toISOString();

function backfillView(run: Backfill) {
  return {
    id: run.id,
    state: run.state,
    dry_run: run.dryRun,
    directories: run.prefixes,
    scanned: run.scanned,
    added: run.added,
    existing: run.existing,
    excluded: run.excluded,
    conflicts: run.conflicts,
    conflict_samples: run.conflictSamples,
    error: run.error,
    started_at: iso(run.startedAt),
    updated_at: iso(run.updatedAt),
  };
}

export interface ListInput extends FilterInput {
  cursor?: unknown;
  limit?: unknown;
}

export class LibraryService {
  private readonly now: () => number;
  private connected: Promise<ConnectedStorage | null> | undefined;
  /** Edits, folders and tags. */
  readonly organise: LibraryOrganiser;
  /** Versions, origins and uses. */
  readonly lineage: LibraryLineage;
  /** What videos show second by second. */
  readonly analyses: LibraryAnalyses;
  /** What files cost, from the ledger's receipts. */
  readonly costs: LibraryCosts;
  /** Unused files, limits and storage prices. */
  readonly watch: LibraryCostWatch;
  /** Encrypted copies of the library, and restoring them. */
  readonly backups: LibraryBackups;
  /** Optional help of an AI model. */
  readonly ai: LibraryAi;
  /** Files by meaning, and files like another one. */
  readonly search: LibrarySearch;
  /** Public links. */
  readonly sharing: LibrarySharing;
  /** Trash, rules, cleanups, duplicates, missing files and deleting for good. */
  readonly trash: LibraryTrash;

  constructor(private readonly deps: LibraryServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.organise = new LibraryOrganiser(deps.index, () => this.storage());
    this.lineage = new LibraryLineage(
      deps.index,
      () => this.storage(),
      (id, version) => this.find(id, version),
    );
    this.analyses = new LibraryAnalyses(deps.index, (id, version) => this.find(id, version));
    const reader = new CostReader(deps.index, deps.usage);
    this.costs = new LibraryCosts(
      deps.index,
      reader,
      (id, version) => this.find(id, version),
      this.now,
    );
    this.watch = new LibraryCostWatch(deps.index, reader, () => this.storage(), this.now);
    this.backups = new LibraryBackups({
      index: deps.index,
      storage: () => this.requireStorage(),
      folder: deps.folder,
      sealer: deps.sealer,
      now: this.now,
    });
    this.search = new LibrarySearch(
      deps.index,
      () => this.storage(),
      (id) => this.find(id),
    );
    this.ai = new LibraryAi({
      index: deps.index,
      ledger: deps.usage,
      keys: () => deps.savedKeys(),
      now: this.now,
    });
    const access = { connected: () => this.storage(), required: () => this.requireStorage() };
    this.trash = new LibraryTrash(deps.index, access, deps.activeWork);
    this.sharing = new LibrarySharing(
      deps.index,
      access,
      (id, version) => this.find(id, version),
      deps.shareLinks,
    );
  }

  /** Read the settings once per request. */
  private storage(): Promise<ConnectedStorage | null> {
    this.connected ??= this.deps.storage();
    return this.connected;
  }

  private async requireStorage(): Promise<ConnectedStorage> {
    const storage = await this.storage();
    if (storage) return storage;
    throw new LibraryError(
      "storage_not_configured",
      "No output storage is set up: add an R2 or S3-compatible bucket in /dashboard",
    );
  }

  /** What the library offers this account, and how current it is. */
  async status() {
    const [stats, storage] = await Promise.all([this.deps.index.stats(), this.storage()]);
    return {
      storage: {
        configured: storage !== null,
        bucket: storage?.binding.bucket ?? null,
        public: storage ? Boolean(storage.settings.publicBaseUrl) : null,
      },
      assets: { total: stats.assets, by_source: stats.bySource },
      indexing: {
        pending_jobs: stats.pendingJobs,
        failing_jobs: stats.failingJobs,
        last_error: stats.lastError,
        skipped_files: stats.skipped.map(({ jobId, ...file }) => ({ job_id: jobId, ...file })),
      },
      uploads: { pending: stats.pendingUploads },
      reuse: {
        /** Runs that were allowed to use an earlier result. */
        requests: stats.reuse.requests,
        hits: stats.reuse.hits,
        /** null: nobody asked yet. */
        hit_rate: stats.reuse.requests > 0 ? stats.reuse.hits / stats.reuse.requests : null,
        /** Requests that were not sent to a provider because of it. */
        avoided_submits: stats.reuse.hits,
      },
      trash: stats.trash,
      backfill: stats.backfill ? backfillView(stats.backfill) : null,
      backup: {
        recovery_key: stats.recoveryKey,
        /** The newest one this server made; null without any. */
        last: stats.lastBackup && {
          id: stats.lastBackup.id,
          created_at: iso(stats.lastBackup.createdAt),
          age_seconds: Math.round((this.now() - stats.lastBackup.createdAt) / 1000),
          project_id: stats.lastBackup.projectId,
        },
      },
      limits: {
        max_upload_bytes: MAX_UPLOAD_BYTES,
        upload_link_seconds: UPLOAD_LINK_SECONDS,
        max_page: MAX_ASSET_PAGE,
        download_link_seconds: this.linkSeconds(storage, DOWNLOAD_LINK_SECONDS),
      },
      schema_version: stats.schemaVersion,
      snapshot_format: LIBRARY_SNAPSHOT_FORMAT,
    };
  }

  async list(input: ListInput) {
    const cursor = text(input.cursor, "cursor", 128) ?? null;
    if (cursor !== null && !isAssetCursor(cursor)) {
      bad("cursor is not valid: pass next_cursor of the previous page unchanged");
    }
    const filter = parseFilter(input);
    const limit = isEmpty(input.limit)
      ? DEFAULT_ASSET_PAGE
      : wholeNumber(input.limit, "limit", 1, MAX_ASSET_PAGE);
    const [page, storage] = await Promise.all([
      this.deps.index.list(filter, cursor, limit),
      this.storage(),
    ]);
    if (!page) throw new LibraryError("collection_not_found", "Collection not found");
    return {
      assets: page.assets.map((asset) => assetView(asset, storage)),
      next_cursor: page.nextCursor,
    };
  }

  /** The file an id or a reference names, in the version it or `version` names. */
  private async find(id: unknown, version?: unknown): Promise<Asset> {
    const reference = parseAssetRef(id);
    if (!reference) throw new LibraryError("not_found", "File not found");
    if (!isEmpty(version)) reference.version = wholeNumber(version, "version", 1, 1_000_000_000);
    const [found] = await this.deps.index.resolve([reference]);
    if (found && "asset" in found) return found.asset;
    throw referenceError(found?.problem ?? "not_found");
  }

  async get(id: unknown, input: { version?: unknown } = {}): Promise<AssetView> {
    const [asset, storage] = await Promise.all([this.find(id, input.version), this.storage()]);
    return assetView(asset, storage);
  }

  /**
   * What a reference names now. `pinned_ref` keeps naming this very version
   * when the alias, the project or the file's current version change later.
   */
  async resolve(input: { ref?: unknown }) {
    const { ref } = input;
    if (typeof ref !== "string" || !parseAssetRef(ref)) bad(REFERENCE_FORMS);
    const asset = await this.get(ref);
    return { ref, pinned_ref: pinnedReference(asset.id, asset.version), asset };
  }

  /** Commands that take this file as an input. */
  async actions(id: unknown, input: { task?: unknown } = {}) {
    const asset = await this.get(id);
    const actions = mediaActions(asset.kind, this.deps.keys ?? {}, text(input.task, "task", 40));
    return { ref: asset.ref, alias_ref: asset.alias_ref, kind: asset.kind, actions };
  }

  private linkSeconds(storage: ConnectedStorage | null, wanted: number): number {
    const max = storage
      ? linkExpirySeconds(storage.settings, this.deps.linkMaxSeconds)
      : this.deps.linkMaxSeconds;
    return Math.min(wanted, max);
  }

  /** The file and its bucket, if that bucket is the one connected now. */
  private async stored(
    id: unknown,
    version?: unknown,
  ): Promise<{ asset: Asset; storage: ConnectedStorage }> {
    const asset = await this.find(id, version);
    const storage = await this.requireStorage();
    if (storage.binding.id !== asset.bindingId) {
      throw new LibraryError(
        "storage_disconnected",
        "This file is in a bucket that is no longer connected: connect that bucket again to open it",
      );
    }
    return { asset, storage };
  }

  /** The stored bytes, or a part of them, for a page of this server to show; whoever sends them on decides how. */
  async read(
    id: unknown,
    range?: ByteRange,
    version?: unknown,
  ): Promise<{ asset: AssetView; body: Response }> {
    const { asset, storage } = await this.stored(id, version);
    try {
      const body = await storage.client.getObject(storage.binding.bucket, asset.key, range);
      return { asset: assetView({ ...asset, missingAt: null }, storage), body };
    } catch (error) {
      if (!(error instanceof R2RequestError)) throw error;
      if (error.status !== 404) throw new LibraryError("storage_error", error.message);
      if (asset.missingAt === null) {
        await this.deps.index.markMissing(asset.id, true, asset.version);
      }
      throw fileMissing();
    }
  }

  /** A fresh link to the file. The link is a bearer credential: never log or store it. */
  async download(id: unknown, input: { expires_seconds?: unknown; version?: unknown } = {}) {
    const wanted = isEmpty(input.expires_seconds)
      ? DOWNLOAD_LINK_SECONDS
      : wholeNumber(input.expires_seconds, "expires_seconds", MIN_LINK_SECONDS, 604_800);
    const { asset, storage } = await this.stored(id, input.version);
    const { bucket } = storage.binding;
    const head = await storageCall(() => storage.client.headObject(bucket, asset.key));
    if ((head === null) !== (asset.missingAt !== null)) {
      await this.deps.index.markMissing(asset.id, head === null, asset.version);
    }
    if (head === null) throw fileMissing();
    await this.deps.index.markUsed(asset.id);
    const seconds = this.linkSeconds(storage, wanted);
    const url = await storage.client.presignGet(bucket, asset.key, seconds, asset.name);
    return {
      asset: assetView({ ...asset, missingAt: null, lastUsedAt: this.now() }, storage),
      url,
      expires_at: iso(this.now() + seconds * 1000),
    };
  }

  private async uploadView(
    upload: Upload | null,
    asset: Asset | null,
    storage: ConnectedStorage | null,
    link: { url: string; headers: Record<string, string> } | null = null,
  ) {
    const failed = upload?.state === "failed" || upload?.state === "cleaning";
    return {
      id: upload?.id ?? null,
      /** `pending`: send the file and finish it; `done`: it is in the library; `failed`: start again. */
      state: asset || upload?.state === "done" ? "done" : failed ? "failed" : "pending",
      error: failed ? upload.error : null,
      asset: asset ? assetView(asset, storage) : null,
      /** Where to send the file, with exactly these headers. Null unless a link was asked for. */
      send: link && upload && { method: "PUT", ...link, expires_at: iso(upload.expiresAt) },
    };
  }

  private async sendLink(upload: Upload, storage: ConnectedStorage) {
    const { bytes, mime, sha256 } = upload;
    const seconds = Math.max(1, Math.floor((upload.expiresAt - this.now()) / 1000));
    return storage.client.presignPut(
      storage.binding.bucket,
      upload.key,
      { bytes, mime, ...(sha256 ? { sha256 } : {}) },
      Math.min(seconds, UPLOAD_LINK_SECONDS),
    );
  }

  private async begin(input: UploadInput) {
    const request = parseUpload(input);
    const storage = await this.requireStorage();
    const folder = `${await this.deps.folder(r2Prefix(storage.settings))}/library`;
    for (;;) {
      const begun = await this.deps.index.beginUpload(storage.binding, {
        ...request,
        bindingId: storage.binding.id,
        folder,
        expiresAt: this.now() + UPLOAD_LINK_SECONDS * 1000,
      });
      if (!begun) {
        throw new LibraryError("busy", "Too many uploads are under way: finish some of them first");
      }
      if ("problem" in begun) throw lineageError(begun.problem);
      const { asset, upload } = begun;
      if (!asset) return { upload: upload as Upload, asset, storage };
      // Trust the bucket, not the index: the file may have been deleted there.
      const { bucket } = storage.binding;
      const head = await storageCall(() => storage.client.headObject(bucket, asset.key));
      if (head) return { upload, asset, storage };
      await this.deps.index.markMissing(asset.id, true);
    }
  }

  /**
   * Announce a file and get a link to send it to the bucket with. A file the
   * library already has (same name, size and SHA-256) is returned instead, and
   * an upload of it that was interrupted is continued.
   */
  async createUpload(input: UploadInput) {
    const { upload, asset, storage } = await this.begin(input);
    const link = upload && !asset ? await this.sendLink(upload, storage) : null;
    return this.uploadView(upload, asset, storage, link);
  }

  private async findUpload(id: unknown): Promise<Upload> {
    const upload =
      typeof id === "string" && UPLOAD_ID_RE.test(id) ? await this.deps.index.getUpload(id) : null;
    if (!upload) throw new LibraryError("not_found", "Upload not found");
    return upload;
  }

  async upload(id: unknown) {
    const upload = await this.findUpload(id);
    const [asset, storage] = await Promise.all([
      upload.assetId ? this.deps.index.get(upload.assetId) : null,
      this.storage(),
    ]);
    return this.uploadView(upload, asset, storage);
  }

  /** The upload and the bucket it goes to, if it can still be sent or finished. */
  private async openUpload(id: unknown) {
    const upload = await this.findUpload(id);
    if (upload.state === "cleaning" || upload.state === "failed") {
      throw upload.error === "content_mismatch" ? mismatch() : expired();
    }
    const storage = await this.requireStorage();
    if (storage.binding.id !== upload.bindingId) {
      throw new LibraryError(
        "storage_disconnected",
        "This upload was started for a bucket that is no longer connected: start it again",
      );
    }
    return { upload, storage };
  }

  /** A new link for an upload whose link expired. */
  async renewUpload(id: unknown) {
    const { upload, storage } = await this.openUpload(id);
    if (upload.state === "done") return this.upload(id);
    const until = this.now() + UPLOAD_LINK_SECONDS * 1000;
    const renewed = await this.deps.index.extendUpload(upload.id, until);
    if (renewed?.state !== "pending") throw expired();
    return this.uploadView(renewed, null, storage, await this.sendLink(renewed, storage));
  }

  /** Check that the file arrived and add it to the library. Safe to repeat. */
  async finishUpload(id: unknown): Promise<AssetView> {
    const { upload, storage } = await this.openUpload(id);
    let done: Upload | null = upload;
    if (upload.state === "pending") {
      const { bucket } = storage.binding;
      const head = await storageCall(() => storage.client.headObject(bucket, upload.key));
      if (!head) {
        throw new LibraryError(
          "upload_incomplete",
          "The file has not arrived yet: send it to the upload link, then finish the upload",
        );
      }
      const { bytes, sha256, etag, lastModified } = head;
      done = await this.deps.index.finishUpload(upload.id, { bytes, sha256, etag, lastModified });
      if (done?.error === "content_mismatch") throw mismatch();
      if (done?.state !== "done") throw expired();
    }
    return this.get(done.assetId);
  }

  /** Store a small file that was sent to the server itself. */
  async uploadFile(input: Omit<UploadInput, "bytes" | "sha256">, content: Uint8Array) {
    assertUploadSize(content.byteLength, MAX_DIRECT_UPLOAD_BYTES);
    const digest = await crypto.subtle.digest("SHA-256", content as BufferSource);
    const sha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const { upload, asset, storage } = await this.begin({
      ...input,
      bytes: content.byteLength,
      sha256,
    });
    if (asset) return assetView(asset, storage);
    const { id, key, mime } = upload as Upload;
    await storageCall(() => storage.client.putObject(storage.binding.bucket, key, content, mime));
    return this.finishUpload(id);
  }

  /** Look for job outputs stored before the library existed; continues an unfinished scan. */
  async startBackfill(input: { dry_run?: unknown; directories?: unknown }) {
    if (input.dry_run !== undefined && typeof input.dry_run !== "boolean") {
      bad("dry_run must be true or false");
    }
    const listed = input.directories ?? [];
    if (!Array.isArray(listed) || listed.length > MAX_EXTRA_DIRECTORIES) {
      bad(`directories must be a list of at most ${MAX_EXTRA_DIRECTORIES} names`);
    }
    const extra = (listed as unknown[]).map((raw) => {
      const directory = typeof raw === "string" ? normaliseR2Prefix(raw) : undefined;
      return directory || bad("directories: use letters, digits, '.', '_', '-' and '/'");
    });
    const storage = await this.requireStorage();
    const run = await this.deps.index.startBackfill(
      storage.binding,
      outputDirectories(storage.settings, extra),
      input.dry_run === true,
    );
    return backfillView(run);
  }

  async backfill() {
    const { backfill } = await this.deps.index.stats();
    if (!backfill) throw new LibraryError("not_found", "No scan has run yet");
    return backfillView(backfill);
  }
}

const mismatch = () =>
  new LibraryError(
    "content_mismatch",
    "What arrived is not the announced file, so it was not added: start the upload again",
  );
const fileMissing = () => new LibraryError("file_missing", "The bucket no longer has this file");
const expired = () =>
  new LibraryError("upload_expired", "This upload was given up: start it again");

/** The storage the account has configured now; null without any. */
export async function accountStorage(
  app: AppContext,
  userId: string,
): Promise<ConnectedStorage | null> {
  const settings = await app.accounts.r2Settings(userId);
  if (!settings) return null;
  return {
    settings,
    binding: await storageBindingOf(settings),
    client: new R2Client({ ...settings, fetch: app.fetch, timeoutMs: STORAGE_TIMEOUT_MS }),
  };
}

/** The library of an authenticated account; throws `unavailable` when this server has none. */
export function libraryServiceFor(
  app: AppContext,
  deps: AppDeps,
  userId: string,
  keys?: ProviderKeys,
): LibraryService {
  const index = libraryIndexFor(app.env, deps, userId);
  if (!index) {
    throw new LibraryError("unavailable", "The media library is not available on this server");
  }
  return new LibraryService({
    index,
    usage: usageLedgerFor(app.env, deps, userId),
    keys,
    savedKeys: () => app.accounts.providerKeys(userId),
    linkMaxSeconds: outputLinkMaxSecondsFrom(app.env),
    folder: (directory) => accountFolder(userId, directory),
    storage: () => accountStorage(app, userId),
    sealer: app.accounts.sealerFor(userId),
    activeWork: () =>
      activeWorkflows((deps.skills ?? app.env.MULTIX_SKILLS)?.getByName(userId), userId),
    shareLinks: {
      newToken: () => newShareToken(app.encryptionKey, userId),
      urlOf: (token) => `${app.origin}${SHARE_PATH}/${token}`,
    },
  });
}
