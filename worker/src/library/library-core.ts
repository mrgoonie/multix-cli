/**
 * One account's library without its host: the index, the queue of jobs to
 * scan and the backfill over one SQL database, plus the work that is due.
 * AccountLibrary runs it on Durable Object storage; tests run it in memory.
 */

import type { R2Settings } from "../accounts/r2-settings.js";
import type { SqlPort } from "../usage/sql-port.js";
import { AssetEditor } from "./asset-editor.js";
import { BackfillStore } from "./backfill-store.js";
import { CaptureQueue } from "./capture-queue.js";
import { type FolderResult, FolderStore } from "./folder-store.js";
import { LibraryIndex } from "./library-index.js";
import { type ConnectedStorage, LibraryReconciler } from "./library-reconciler.js";
import { LIBRARY_SCHEMA_VERSION } from "./library-schema.js";
import type {
  Asset,
  AssetChange,
  AssetFilter,
  AssetPage,
  Backfill,
  EditResult,
  Folder,
  JobCompletionReport,
  JobRegistration,
  LibraryStats,
  StorageBinding,
  StoredUpload,
  TagCount,
  Upload,
  UploadRequest,
} from "./library-types.js";
import { UploadStore } from "./upload-store.js";

export interface LibraryCoreOptions {
  sql: SqlPort;
  /** The account id; remembered in the database, so later runs may leave it out. */
  name?: string;
  now?: () => number;
  storage(userId: string): Promise<ConnectedStorage | null>;
  jobPrefix(userId: string, settings: R2Settings, jobId: string): Promise<string>;
}

/** What requests and other Durable Objects may call; keep arguments and results cloneable. */
export interface LibraryApi {
  registerJob(job: JobRegistration): void;
  completeJob(report: JobCompletionReport): void;
  startBackfill(binding: StorageBinding, directories: string[], dryRun: boolean): Backfill;
  list(filter?: AssetFilter, cursor?: string | null, limit?: number): AssetPage;
  get(id: string): Asset | null;
  markMissing(id: string, missing: boolean): void;
  /** One result per id; null when the folder to move them to does not exist. */
  editAssets(ids: string[], change: AssetChange): EditResult[] | null;
  tags(): TagCount[];
  folders(): Folder[];
  createFolder(name: string, parentId: string | null): FolderResult;
  renameFolder(id: string, name: string): FolderResult;
  removeFolder(id: string): FolderResult;
  /** See UploadStore.begin; `asset` is set when the file is in the library already. */
  beginUpload(
    binding: StorageBinding,
    request: UploadRequest,
  ): { upload: Upload | null; asset: Asset | null } | null;
  getUpload(id: string): Upload | null;
  extendUpload(id: string, expiresAt: number): Upload | null;
  finishUpload(id: string, object: StoredUpload): Upload | null;
  stats(): LibraryStats;
}

export interface LibraryCore {
  readonly api: LibraryApi;
  readonly index: LibraryIndex;
  /** When the next scan is due (epoch ms), if any is. */
  nextDue(): number | null;
  /** Do what is due now. */
  reconcile(): Promise<void>;
}

function rememberName(sql: SqlPort, name: string | undefined): string {
  const stored = sql.exec<{ value: string }>(
    "SELECT value FROM library_meta WHERE key = 'account'",
  )[0]?.value;
  if (stored !== undefined) return stored;
  if (!name) throw new Error("The library has no account name");
  sql.exec("INSERT INTO library_meta (key, value) VALUES ('account', ?)", name);
  return name;
}

export function createLibraryCore(options: LibraryCoreOptions): LibraryCore {
  const { sql } = options;
  const now = options.now ?? Date.now;
  const index = new LibraryIndex(sql, now);
  const userId = rememberName(sql, options.name);
  const editor = new AssetEditor(index);
  const folders = new FolderStore(sql, now);
  const captures = new CaptureQueue(sql, now);
  const backfills = new BackfillStore(sql, now);
  const uploads = new UploadStore(sql, now, index);
  const reconciler = new LibraryReconciler({
    userId,
    index,
    captures,
    backfills,
    uploads,
    storage: () => options.storage(userId),
    jobPrefix: (settings, jobId) => options.jobPrefix(userId, settings, jobId),
  });

  const api: LibraryApi = {
    registerJob(job) {
      index.saveBinding(job.binding);
      captures.register(job);
    },
    completeJob: (report) => captures.complete(report),
    startBackfill(binding, directories, dryRun) {
      index.saveBinding(binding);
      return backfills.start(binding.id, directories, dryRun);
    },
    list: (filter, cursor, limit) => index.list(filter, cursor, limit),
    get: (id) => index.get(id),
    markMissing: (id, missing) => index.markMissing(id, missing),
    editAssets(ids, change) {
      if (change.folderId && !folders.get(change.folderId)) return null;
      return editor.edit(ids, change);
    },
    tags: () => editor.tags(),
    folders: () => folders.list(),
    createFolder: (name, parentId) => folders.create(name, parentId),
    renameFolder: (id, name) => folders.rename(id, name),
    removeFolder: (id) => folders.remove(id),
    beginUpload(binding, request) {
      index.saveBinding(binding);
      const begun = uploads.begin(request);
      if (!begun) return null;
      return { upload: begun.upload, asset: begun.assetId ? index.get(begun.assetId) : null };
    },
    getUpload: (id) => uploads.get(id),
    extendUpload: (id, expiresAt) => uploads.extend(id, expiresAt),
    finishUpload: (id, object) => uploads.finish(id, object),
    stats() {
      const bySource = index.countBySource();
      const pending = captures.pending();
      return {
        schemaVersion: LIBRARY_SCHEMA_VERSION,
        assets: Object.values(bySource).reduce((a, b) => a + b, 0),
        bySource,
        pendingJobs: pending.jobs,
        failingJobs: pending.failing,
        lastError: pending.lastError,
        skipped: captures.skipped(),
        pendingUploads: uploads.pending(),
        backfill: backfills.latest(),
      };
    },
  };

  return {
    api,
    index,
    nextDue() {
      const times = [captures.nextDue(), uploads.nextDue(), backfills.nextDue()].filter(
        (t) => t !== null,
      );
      return times.length > 0 ? Math.min(...times) : null;
    },
    reconcile: () => reconciler.run(),
  };
}
