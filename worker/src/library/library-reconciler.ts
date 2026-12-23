/**
 * Brings the index in line with the bucket. The object listing is the
 * authority for what exists; what a job reported only adds names' checksums,
 * types and the reason a file is missing. Everything here can run again after
 * a crash at any point: an object is one row, whoever finds it first.
 */

import type { R2Settings } from "../accounts/r2-settings.js";
import { logEvent } from "../redaction.js";
import { type R2Client, R2RequestError, type StoredObject } from "../storage/r2-client.js";
import type { BackfillStore } from "./backfill-store.js";
import type { Capture, CaptureQueue } from "./capture-queue.js";
import type { LibraryIndex } from "./library-index.js";
import type {
  BackfillConflict,
  ObjectRecord,
  ReportedFile,
  StorageBinding,
  Upload,
} from "./library-types.js";
import type { LineageStore } from "./lineage-store.js";
import { mimeOfName } from "./media-kind.js";
import { checkRestoredFiles } from "./restore-checker.js";
import type { RestoreStore } from "./restore-store.js";
import { accountFolder, parseOutputKey } from "./storage-binding.js";
import type { UploadStore } from "./upload-store.js";

/** Jobs scanned per run; more are picked up right after. */
const JOBS_PER_RUN = 20;
const UPLOADS_PER_RUN = 20;
/** A job stores at most 50 files (container/job-outputs.mjs); a longer listing is cut off. */
const MAX_JOB_OBJECTS = 1000;

/** The account's storage as it is configured now. */
export interface ConnectedStorage {
  binding: StorageBinding;
  settings: R2Settings;
  client: R2Client;
}

export interface ReconcilerDeps {
  userId: string;
  index: LibraryIndex;
  captures: CaptureQueue;
  backfills: BackfillStore;
  /** Checks for files that the bucket no longer has. */
  checks: BackfillStore;
  uploads: UploadStore;
  lineage: LineageStore;
  restores: RestoreStore;
  /** Null when the account has no storage configured; throws when its settings cannot be read. */
  storage(): Promise<ConnectedStorage | null>;
  /** Key prefix of a job under the current settings, for a job whose registration was lost. */
  jobPrefix(settings: R2Settings, jobId: string): Promise<string>;
}

const SETTINGS_UNREADABLE = "The storage settings could not be read";

function errorText(error: unknown): string {
  if (error instanceof R2RequestError) return error.message;
  return "The storage could not be read";
}

export class LibraryReconciler {
  constructor(private readonly deps: ReconcilerDeps) {}

  /**
   * Run what is due now: finished jobs first, then abandoned uploads, then one
   * page of each scan and some files of a restore.
   */
  async run(): Promise<void> {
    const { captures, uploads, backfills, checks, restores } = this.deps;
    captures.prune();
    uploads.prune();
    const jobs = captures.due(JOBS_PER_RUN);
    const abandoned = uploads.due(UPLOADS_PER_RUN);
    const step = backfills.due();
    const check = checks.due();
    const restore = restores.due();
    const nothing = !step && !check && !restore;
    if (jobs.length === 0 && abandoned.length === 0 && nothing) return;
    let storage: ConnectedStorage | null;
    try {
      storage = await this.deps.storage();
    } catch {
      // Not the same as "no storage": there may be files to find, so everything waits.
      for (const job of jobs) captures.retry(job.jobId, SETTINGS_UNREADABLE);
      for (const upload of abandoned) uploads.retry(upload.id);
      if (step) backfills.fail(step.id, SETTINGS_UNREADABLE);
      if (check) checks.fail(check.id, SETTINGS_UNREADABLE);
      if (restore) restores.retry(restore.id, SETTINGS_UNREADABLE);
      return;
    }
    for (const job of jobs) await this.scanJob(job, storage);
    for (const upload of abandoned) await this.settleUpload(upload, storage);
    if (step) await this.backfillPage(storage);
    if (check) await this.checkPage(storage);
    if (restore) await checkRestoredFiles(restores, storage);
  }

  /** Nobody finished this upload: keep the file if all of it arrived, delete it otherwise. */
  private async settleUpload(upload: Upload, storage: ConnectedStorage | null): Promise<void> {
    const { uploads } = this.deps;
    if (storage?.binding.id !== upload.bindingId) return uploads.retry(upload.id);
    const { bucket } = storage.binding;
    try {
      let current: Upload | null = upload;
      if (current.state === "pending") {
        const object = await storage.client.headObject(bucket, upload.key);
        current = object ? uploads.finish(upload.id, object) : uploads.refuse(upload.id, "expired");
      }
      if (current?.state !== "cleaning") return;
      await storage.client.deleteObject(bucket, upload.key);
      uploads.cleaned(current);
    } catch (error) {
      uploads.retry(upload.id);
      logEvent("warn", "library_upload_cleanup_failed", {
        upload: upload.id,
        status: error instanceof R2RequestError ? error.status : 0,
      });
    }
  }

  private async scanJob(job: Capture, storage: ConnectedStorage | null): Promise<void> {
    const { captures } = this.deps;
    if (!storage && job.bindingId === null) return captures.finish(job.jobId);
    if (!storage || (job.bindingId !== null && job.bindingId !== storage.binding.id)) {
      return captures.retry(job.jobId, "storage_disconnected");
    }
    try {
      const prefix = job.keyPrefix ?? (await this.deps.jobPrefix(storage.settings, job.jobId));
      const { objects } = await storage.client.listObjects(storage.binding.bucket, `${prefix}/`, {
        maxKeys: MAX_JOB_OBJECTS,
      });
      this.saveJob(job, storage.binding, prefix, objects);
      captures.scanned(job);
    } catch (error) {
      captures.retry(job.jobId, errorText(error));
      logEvent("warn", "library_scan_failed", {
        job: job.jobId,
        status: error instanceof R2RequestError ? error.status : 0,
      });
    }
  }

  private saveJob(
    job: Capture,
    binding: StorageBinding,
    prefix: string,
    objects: StoredObject[],
  ): void {
    const { index, captures, lineage } = this.deps;
    const names =
      job.files.length > 0
        ? job.files.map((file) => file.name)
        : objects.map((object) => object.key.slice(prefix.length + 1));
    const reported = new Map(job.files.map((file) => [file.name, file]));
    const found = new Set<string>();
    index.sql.transaction(() => {
      index.saveBinding(binding);
      for (const object of objects) {
        const name = object.key.slice(prefix.length + 1);
        if (name === "" || name.includes("/")) continue;
        found.add(name);
        if (index.isPurged(binding.id, object.key)) continue;
        captures.clearSkipped(job.jobId, name);
        const record = {
          ...outputRecord(binding.id, object, job.jobId, name, index.now()),
          ...matching(reported.get(name), object),
          command: job.command,
          provider: job.provider,
          model: job.model,
          project: job.project,
          traceId: job.traceId,
          costUsd: job.costUsd,
          costEstimated: job.costEstimated,
        };
        const { assetId, version } = index.record(
          record,
          lineage.rerunTarget(job.jobId, name, names),
        );
        lineage.outputIndexed(job.jobId, name, assetId, version);
      }
      for (const file of job.files) {
        if (found.has(file.name)) continue;
        const { name, bytes } = file;
        const reason = file.state === "stored" ? "missing" : file.state;
        captures.saveSkipped({ jobId: job.jobId, name, bytes, reason });
      }
    });
  }

  private async backfillPage(storage: ConnectedStorage | null): Promise<void> {
    const { index, backfills } = this.deps;
    const step = backfills.due();
    if (!step) return;
    if (!storage || storage.binding.id !== step.bindingId) {
      return backfills.fail(step.id, "storage_disconnected", true);
    }
    const directory = step.prefix ?? "";
    try {
      const folder = await accountFolder(this.deps.userId, directory);
      const page = await storage.client.listObjects(storage.binding.bucket, `${folder}/`, {
        startAfter: step.lastKey ?? undefined,
      });
      const counts = { scanned: page.objects.length, added: 0, existing: 0, excluded: 0 };
      const conflicts: BackfillConflict[] = [];
      index.sql.transaction(() => {
        if (!step.dryRun) index.saveBinding(storage.binding);
        for (const object of page.objects) {
          const output = parseOutputKey(folder, object.key);
          if (!output || index.isPurged(storage.binding.id, object.key)) {
            counts.excluded++;
            continue;
          }
          const record = outputRecord(
            storage.binding.id,
            object,
            output.jobId,
            output.name,
            index.now(),
          );
          const outcome = step.dryRun ? index.preview(record) : index.record(record).outcome;
          if (outcome === "added") counts.added++;
          else if (outcome === "existing") counts.existing++;
          else conflicts.push({ key: object.key, reason: outcome });
        }
        const lastKey = page.truncated ? (page.objects.at(-1)?.key ?? null) : null;
        backfills.advance(step.id, { ...counts, conflicts, lastKey });
      });
    } catch (error) {
      backfills.fail(step.id, errorText(error));
    }
  }

  /**
   * Compare one page of the bucket with the files that should be in it. Only
   * marks change: a file whose object is gone is `missing`, and is not any
   * more when the object is back. A listing that fails says nothing.
   */
  private async checkPage(storage: ConnectedStorage | null): Promise<void> {
    const { index, checks } = this.deps;
    const step = checks.due();
    if (!step) return;
    if (!storage || storage.binding.id !== step.bindingId) {
      return checks.fail(step.id, "storage_disconnected", true);
    }
    const { binding, client } = storage;
    if (step.prefix === undefined) return checks.advance(step.id, { ...NOTHING_FOUND });
    const prefix = `${step.prefix}/`;
    const asked = index.now();
    try {
      const page = await client.listObjects(binding.bucket, prefix, {
        startAfter: step.lastKey ?? undefined,
      });
      const lastKey = page.truncated ? (page.objects.at(-1)?.key ?? null) : null;
      index.sql.transaction(() => {
        const stored = new Map(page.objects.map((object) => [object.key, object.bytes]));
        const counts = { ...NOTHING_FOUND, scanned: stored.size, excluded: stored.size };
        const conflicts: BackfillConflict[] = [];
        for (const file of index.filesBetween(binding.id, prefix, step.lastKey, lastKey)) {
          const bytes = stored.get(file.key);
          if (bytes === undefined) {
            // Added while the bucket was being listed, so it may well be there.
            if (file.touched >= asked) continue;
            index.markMissing(file.id, true, file.version);
            counts.missing++;
            continue;
          }
          counts.excluded--;
          if (file.missing) {
            index.markMissing(file.id, false, file.version);
            counts.added++;
          } else counts.existing++;
          if (bytes !== file.bytes) conflicts.push({ key: file.key, reason: "size_changed" });
        }
        checks.advance(step.id, { ...counts, conflicts, lastKey });
      });
    } catch (error) {
      checks.fail(step.id, errorText(error));
    }
  }
}

const NOTHING_FOUND = {
  scanned: 0,
  added: 0,
  existing: 0,
  excluded: 0,
  missing: 0,
  conflicts: [],
  lastKey: null,
};

/** A job output as the bucket shows it. The type follows from the name, as it did when it was stored. */
function outputRecord(
  bindingId: string,
  object: StoredObject,
  jobId: string,
  name: string,
  now: number,
): ObjectRecord {
  return {
    bindingId,
    key: object.key,
    name,
    source: "generated",
    bytes: object.bytes,
    mime: mimeOfName(name),
    etag: object.etag,
    jobId,
    storedAt: object.lastModified ?? now,
  };
}

/** Details the job reported about a file, if it is the same one (same size). */
function matching(file: ReportedFile | undefined, object: StoredObject): Partial<ObjectRecord> {
  if (!file || file.bytes !== object.bytes) return {};
  const details: Partial<ObjectRecord> = { sha256: file.sha256, durationS: file.durationS };
  if (file.mime) details.mime = file.mime;
  return details;
}
