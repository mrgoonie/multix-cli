/**
 * The media library as clients use it. REST, MCP and the dashboard are thin
 * wrappers around this one class: it checks input, combines the index with
 * the account's current storage, shapes the answers and raises LibraryError.
 *
 * It is built for one authenticated account; no method takes an account id.
 */

import { linkExpirySeconds, normaliseR2Prefix } from "../accounts/r2-settings.js";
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
} from "./library-types.js";
import { outputDirectories, storageBindingOf } from "./storage-binding.js";

/** Lifetime of a download link unless the caller or the account's settings say less. */
export const DOWNLOAD_LINK_SECONDS = 3_600;
const MIN_LINK_SECONDS = 60;
const MAX_FILTER_CHARS = 128;
const MAX_QUERY_CHARS = 200;
const MAX_EXTRA_DIRECTORIES = 5;
const STORAGE_TIMEOUT_MS = 30_000;

export interface LibraryServiceDeps {
  index: AccountLibraryStub;
  /** The account's storage as configured now; null without any. */
  storage(): Promise<ConnectedStorage | null>;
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
      backfill: stats.backfill ? backfillView(stats.backfill) : null,
      limits: {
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
