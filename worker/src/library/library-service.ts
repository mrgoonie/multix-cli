/**
 * The media library as clients use it. REST, MCP and the dashboard are thin
 * wrappers around this one class: it checks input, combines the index with
 * the account's current storage, shapes the answers and raises LibraryError.
 *
 * It is built for one authenticated account; no method takes an account id.
 */

import { linkExpirySeconds, normaliseR2Prefix, r2Prefix } from "../accounts/r2-settings.js";
import type { AppContext, AppDeps } from "../app-context.js";
import { libraryIndexFor } from "../app-context.js";
import { outputLinkMaxSecondsFrom } from "../config.js";
import { R2Client, R2RequestError } from "../storage/r2-client.js";
import type { AccountLibraryStub } from "./account-library.js";
import { LibraryError } from "./library-errors.js";
import { DEFAULT_ASSET_PAGE, MAX_ASSET_PAGE, isAssetCursor } from "./library-index.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import {
  ASSET_ID_RE,
  ASSET_SOURCES,
  type Asset,
  type AssetFilter,
  type Backfill,
  LIBRARY_SNAPSHOT_FORMAT,
  MEDIA_KINDS,
  MEDIA_REF_PREFIX,
  type Upload,
} from "./library-types.js";
import { accountFolder, outputDirectories, storageBindingOf } from "./storage-binding.js";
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
const MAX_FILTER_CHARS = 128;
const MAX_QUERY_CHARS = 200;
const MAX_EXTRA_DIRECTORIES = 5;
const STORAGE_TIMEOUT_MS = 30_000;

export interface LibraryServiceDeps {
  index: AccountLibraryStub;
  /** The account's storage as configured now; null without any. */
  storage(): Promise<ConnectedStorage | null>;
  /** The account's own folder under a directory of the bucket. */
  folder(directory: string): Promise<string>;
  /** Longest link lifetime this server allows. */
  linkMaxSeconds: number;
  now?: () => number;
}

const iso = (time: number): string => new Date(time).toISOString();

export function assetView(asset: Asset, storage: ConnectedStorage | null) {
  const connected = storage?.binding.id === asset.bindingId;
  return {
    id: asset.id,
    ref: `${MEDIA_REF_PREFIX}${asset.id}`,
    name: asset.name,
    kind: asset.kind,
    mime: asset.mime,
    bytes: asset.bytes,
    sha256: asset.sha256,
    duration_s: asset.durationS,
    source: asset.source,
    version: asset.version,
    created_at: iso(asset.createdAt),
    indexed_at: iso(asset.indexedAt),
    /** `ready`, `disconnected` (kept in another bucket) or `missing` (deleted from the bucket). */
    status: !connected ? "disconnected" : asset.missingAt !== null ? "missing" : "ready",
    /** The bucket is also served at a public URL, so access checks here do not protect the file; null when unknown. */
    public: connected ? Boolean(storage?.settings.publicBaseUrl) : null,
    origin: {
      job_id: asset.jobId,
      command: asset.command,
      provider: asset.provider,
      model: asset.model,
      project: asset.project,
    },
  };
}

export type AssetView = ReturnType<typeof assetView>;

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

function bad(message: string): never {
  throw new LibraryError("bad_request", message);
}

function text(value: unknown, name: string, max: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > max) {
    bad(`${name} must be text of at most ${max} characters`);
  }
  return value as string;
}

function oneOf<T extends string>(
  value: unknown,
  name: string,
  values: readonly T[],
): T | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (!values.includes(value as T)) bad(`${name} must be one of: ${values.join(", ")}`);
  return value as T;
}

function wholeNumber(
  value: unknown,
  name: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined || value === null || value === "") return fallback;
  const n = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) {
    bad(`${name} must be a whole number from ${min} to ${max}`);
  }
  return n as number;
}

/** Asset id from an id or a `multix://media/<id>` reference. */
export function assetIdOf(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  const id = raw.startsWith(MEDIA_REF_PREFIX) ? raw.slice(MEDIA_REF_PREFIX.length) : raw;
  if (!ASSET_ID_RE.test(id)) throw new LibraryError("not_found", "File not found");
  return id;
}

export interface ListInput {
  kind?: unknown;
  source?: unknown;
  provider?: unknown;
  project?: unknown;
  job_id?: unknown;
  q?: unknown;
  cursor?: unknown;
  limit?: unknown;
}

export class LibraryService {
  private readonly now: () => number;
  private connected: Promise<ConnectedStorage | null> | undefined;

  constructor(private readonly deps: LibraryServiceDeps) {
    this.now = deps.now ?? Date.now;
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
      backfill: stats.backfill ? backfillView(stats.backfill) : null,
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
    const cursor = text(input.cursor, "cursor", MAX_FILTER_CHARS) ?? null;
    if (cursor !== null && !isAssetCursor(cursor)) {
      bad("cursor is not valid: pass next_cursor of the previous page unchanged");
    }
    const filter: AssetFilter = {
      kind: oneOf(input.kind, "kind", MEDIA_KINDS),
      source: oneOf(input.source, "source", ASSET_SOURCES),
      provider: text(input.provider, "provider", MAX_FILTER_CHARS),
      project: text(input.project, "project", MAX_FILTER_CHARS),
      jobId: text(input.job_id, "job_id", MAX_FILTER_CHARS),
      query: text(input.q, "q", MAX_QUERY_CHARS),
    };
    const limit = wholeNumber(input.limit, "limit", 1, MAX_ASSET_PAGE, DEFAULT_ASSET_PAGE);
    const [page, storage] = await Promise.all([
      this.deps.index.list(filter, cursor, limit),
      this.storage(),
    ]);
    return {
      assets: page.assets.map((asset) => assetView(asset, storage)),
      next_cursor: page.nextCursor,
    };
  }

  private async find(id: unknown): Promise<Asset> {
    const asset = await this.deps.index.get(assetIdOf(id));
    if (!asset) throw new LibraryError("not_found", "File not found");
    return asset;
  }

  async get(id: unknown): Promise<AssetView> {
    const [asset, storage] = await Promise.all([this.find(id), this.storage()]);
    return assetView(asset, storage);
  }

  private linkSeconds(storage: ConnectedStorage | null, wanted: number): number {
    const max = storage
      ? linkExpirySeconds(storage.settings, this.deps.linkMaxSeconds)
      : this.deps.linkMaxSeconds;
    return Math.min(wanted, max);
  }

  /** A fresh link to the file. The link is a bearer credential: never log or store it. */
  async download(id: unknown, input: { expires_seconds?: unknown } = {}) {
    const wanted = wholeNumber(
      input.expires_seconds,
      "expires_seconds",
      MIN_LINK_SECONDS,
      604_800,
      DOWNLOAD_LINK_SECONDS,
    );
    const asset = await this.find(id);
    const storage = await this.requireStorage();
    if (storage.binding.id !== asset.bindingId) {
      throw new LibraryError(
        "storage_disconnected",
        "This file is in a bucket that is no longer connected: connect that bucket again to open it",
      );
    }
    const { bucket } = storage.binding;
    const head = await storageCall(() => storage.client.headObject(bucket, asset.key));
    if ((head === null) !== (asset.missingAt !== null)) {
      await this.deps.index.markMissing(asset.id, head === null);
    }
    if (head === null) {
      throw new LibraryError("file_missing", "The bucket no longer has this file");
    }
    const seconds = this.linkSeconds(storage, wanted);
    const url = await storage.client.presignGet(bucket, asset.key, seconds, asset.name);
    return {
      asset: assetView({ ...asset, missingAt: null }, storage),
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
      state: asset ? "done" : failed ? "failed" : "pending",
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
const expired = () =>
  new LibraryError("upload_expired", "This upload was given up: start it again");

async function storageCall<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof R2RequestError) throw new LibraryError("storage_error", error.message);
    throw error;
  }
}

/** The library of an authenticated account; throws `unavailable` when this server has none. */
export function libraryServiceFor(app: AppContext, deps: AppDeps, userId: string): LibraryService {
  const index = libraryIndexFor(app.env, deps, userId);
  if (!index) {
    throw new LibraryError("unavailable", "The media library is not available on this server");
  }
  return new LibraryService({
    index,
    linkMaxSeconds: outputLinkMaxSecondsFrom(app.env),
    folder: (directory) => accountFolder(userId, directory),
    storage: async () => {
      const settings = await app.accounts.r2Settings(userId);
      if (!settings) return null;
      return {
        settings,
        binding: await storageBindingOf(settings),
        client: new R2Client({ ...settings, fetch: app.fetch, timeoutMs: STORAGE_TIMEOUT_MS }),
      };
    },
  });
}
