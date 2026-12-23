/** Shapes a backup and a restore pass between the service and the account's database. */

import type { StorageBinding } from "./library-types.js";

/** `size_only`: the size is right, and nobody has a checksum to compare. `different`: something else is stored there. */
export const FILE_CHECKS = ["waiting", "ok", "size_only", "missing", "different"] as const;
export type FileCheck = (typeof FILE_CHECKS)[number];

/** A copy of the library's rows as they were at one moment, waiting to be read part by part. */
export interface StagedSnapshot {
  parts: { table: string; rows: number }[];
  counts: Record<string, number>;
  project: { id: string; name: string } | null;
  storage: (StorageBinding & { files: number; bytes: number })[];
  /** Work whose files the copy cannot have yet. */
  pendingJobs: number;
  pendingUploads: number;
}

export interface LastBackup {
  id: string;
  createdAt: number;
  projectId: string | null;
}

/** How rows of one table fared. `kept`: the library had it with other content, and keeps its own. */
export interface TableReport {
  in_backup: number;
  added: number;
  unchanged: number;
  kept: number;
}

export interface RestoreConflict {
  asset_id: string;
  version: number;
  /** `other_content`: the library has another file as this version. `object_in_use`: another file of the library is stored there. */
  reason: "other_content" | "object_in_use";
}

export interface RestoreReport {
  tables: Record<string, TableReport>;
  /** Names that were taken; the ids did not change. The first 50. */
  renamed: { id: string; from: string; to: string }[];
  /** Aliases another file has now; the first 50. */
  aliases_dropped: { asset_id: string; alias: string }[];
  /** The first 50. */
  conflicts: RestoreConflict[];
  conflict_count: number;
  /** Versions that were in the library with their old bucket and now are in the connected one. */
  moved: number;
  /** Versions that stay in a bucket which is not connected. */
  disconnected: number;
}

export interface RestoreRequest {
  backupId: string;
  snapshotAt: number;
  schemaVersion: number;
  project: { id: string; name: string } | null;
  counts: Record<string, number>;
  parts: number;
  startedAt: number;
  connected: StorageBinding;
  /** Buckets of the backup whose files are in the connected bucket now. */
  moved: string[];
}

export interface Restore {
  id: string;
  backupId: string;
  snapshotAt: number;
  schemaVersion: number;
  project: { id: string; name: string } | null;
  bindingId: string;
  /** `checking`: the library is back and its files are being looked up in the bucket. */
  state: "checking" | "done";
  report: RestoreReport;
  files: Record<FileCheck, number>;
  startedAt: number;
  /** When the rows were in place. */
  restoredAt: number;
  /** When every file had been looked up. */
  finishedAt: number | null;
  error: string | null;
}

/** A restored version as the bucket should have it. */
export interface RestoredFile {
  assetId: string;
  version: number;
  name: string;
  key: string;
  bytes: number;
  mime: string | null;
  etag: string | null;
  sha256: string | null;
}
