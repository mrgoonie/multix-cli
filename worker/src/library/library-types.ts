/**
 * Shapes and fixed names of the media library: one private index per account
 * of the objects multix stored in that account's own bucket. The index never
 * holds object bytes, storage credentials or signed URLs; an object is named
 * by its storage binding and key, an asset by its random id.
 *
 * Unknown metadata is null, never a guess or 0.
 */

import type { MediaKind } from "../../../src/media-library/media-input-kinds.js";
import type { Description } from "./ai-types.js";
import type { LastBackup } from "./backup-types.js";
import type { ReuseStats, RunInput, RunRegistration } from "./lineage-types.js";

export { MEDIA_KINDS, type MediaKind } from "../../../src/media-library/media-input-kinds.js";
export { MEDIA_REF_PREFIX } from "../../../src/media-library/media-reference.js";
export const ASSET_ID_RE = /^med_[0-9a-f]{32}$/;
/**
 * Format name of what a library backup holds (backup-format.ts): the rows of
 * snapshot-tables.ts and the `schema_version` they were written from. A backup
 * never contains credentials, signed URLs or upload tickets.
 */
export const LIBRARY_SNAPSHOT_FORMAT = "multix.library/v1";

/** `generated`: written by a server job; `synced`: a local CLI output; `uploaded`: sent by a person or agent. */
export const ASSET_SOURCES = ["generated", "synced", "uploaded"] as const;
export type AssetSource = (typeof ASSET_SOURCES)[number];

export const COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"] as const;
export type Color = (typeof COLORS)[number];

/** Where a file stands in review; a file nobody reviewed has none of these. */
export const REVIEW_STATES = ["needs_review", "approved", "rejected"] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];

export const MAX_RATING = 5;
export const FOLDER_ID_RE = /^fld_[0-9a-f]{32}$/;
export const PROJECT_ID_RE = /^prj_[0-9a-f]{32}$/;
export const COLLECTION_ID_RE = /^col_[0-9a-f]{32}$/;

/** How a file was used: somebody opened or downloaded it, or a run read it. */
export type UseKind = "opened" | "run";

/** Whether something is on record. `unknown` never means 0 or unused. */
export const KNOWLEDGE = ["known", "unknown"] as const;
export type Knowledge = (typeof KNOWLEDGE)[number];

/** Where a bucket is, without credentials, directory or public URL. */
export interface StorageBinding {
  /** `sb_` + 32 hex characters derived from the fields below: the same bucket always gets the same id. */
  id: string;
  /** https origin of the S3 API. */
  endpoint: string;
  region: string;
  addressing: "path" | "virtual";
  bucket: string;
}

/** What is known about how an object came to be. */
export interface Provenance {
  jobId?: string | null;
  command?: string | null;
  provider?: string | null;
  model?: string | null;
  project?: string | null;
  traceId?: string | null;
  /** Cost in USD of the whole run that made the file; null when unknown, 0 only when it was free. */
  costUsd?: number | null;
  /** The cost is a price calculation, not what the provider reported. */
  costEstimated?: boolean | null;
  /** The recorded run that made it, when that is not a server job. */
  runId?: string | null;
}

/** One stored object to index. */
export interface ObjectRecord extends Provenance {
  bindingId: string;
  key: string;
  name: string;
  source: AssetSource;
  bytes: number;
  mime?: string | null;
  etag?: string | null;
  sha256?: string | null;
  durationS?: number | null;
  /** When the object was stored (epoch ms). */
  storedAt: number;
}

export interface Asset {
  id: string;
  /** What people call it; the stored object keeps its own key. */
  name: string;
  /** Its name when it was added, once it was renamed. */
  originalName: string | null;
  favorite: boolean;
  /** 1 to MAX_RATING; null when nobody rated it. */
  rating: number | null;
  color: Color | null;
  review: ReviewState | null;
  tags: string[];
  /** Those of the tags that an AI model added and nobody took over. */
  aiTags: string[];
  /** What it shows, in the words of a person or an AI model. */
  description: Description | null;
  folderId: string | null;
  /** The project it is in now; `project` below is the label it came with. */
  projectId: string | null;
  projectName: string | null;
  /** What it is called in references inside its project; null without one, and always without a project. */
  alias: string | null;
  /** Collections somebody put it in; smart collections find it by themselves. */
  collectionIds: string[];
  /** When it was last opened, downloaded or read by a run; null when no use is known. */
  lastUsedAt: number | null;
  kind: MediaKind;
  source: AssetSource;
  createdAt: number;
  indexedAt: number;
  version: number;
  bindingId: string;
  key: string;
  mime: string | null;
  bytes: number;
  sha256: string | null;
  durationS: number | null;
  /** Set once the object was found gone from the bucket. */
  missingAt: number | null;
  jobId: string | null;
  /** The run that made this version: its job, or a run of the CLI on somebody's machine. */
  runId: string | null;
  command: string | null;
  provider: string | null;
  model: string | null;
  project: string | null;
  traceId: string | null;
  costUsd: number | null;
  costEstimated: boolean | null;
}

export interface AssetFilter {
  kind?: MediaKind;
  source?: AssetSource;
  provider?: string;
  /** Id, name or recorded label of a project; `none`: files in no project. */
  project?: string;
  jobId?: string;
  collectionId?: string;
  cost?: Knowledge;
  /** Known costs only: a file whose cost is unknown matches neither. */
  minCostUsd?: number;
  maxCostUsd?: number;
  used?: Knowledge;
  /** Words that must all appear in the name, tags, model, provider, command or project. */
  query?: string;
  model?: string;
  favorite?: boolean;
  /** This rating or a higher one. */
  minRating?: number;
  color?: Color;
  /** `none`: files nobody reviewed. */
  review?: ReviewState | "none";
  /** Every one of these tags. */
  tags?: string[];
  /** Files directly in this folder; `none`: files in no folder. */
  folderId?: string;
  /** Created from `from` up to and not including `to` (epoch ms). */
  from?: number;
  to?: number;
}

/** What to change about files; what is left out stays. Null clears a value. */
export interface AssetChange {
  name?: string;
  favorite?: boolean;
  rating?: number | null;
  color?: Color | null;
  review?: ReviewState | null;
  folderId?: string | null;
  projectId?: string | null;
  alias?: string | null;
  description?: string | null;
  addToCollections?: string[];
  removeFromCollections?: string[];
  /** The complete list of tags. */
  tags?: string[];
  addTags?: string[];
  removeTags?: string[];
  /** Which version the file shows. */
  version?: number;
}

export type EditProblem =
  | "not_found"
  | "version_not_found"
  | "too_many_tags"
  | "alias_taken"
  | "alias_needs_project";

export type ReferenceProblem = "not_found" | "ambiguous_reference";
/** What a reference names, in the version it names. */
export type ReferenceMatch = { asset: Asset } | { problem: ReferenceProblem };

/** What became of one file of an edit; the others are not affected by its problem. */
export interface EditResult {
  id: string;
  /** The file as it is now; null when it could not be changed. */
  asset: Asset | null;
  problem: EditProblem | null;
}

export interface Folder {
  id: string;
  parentId: string | null;
  name: string;
  /** Files directly in it. */
  files: number;
  createdAt: number;
}

export type FolderProblem = "folder_not_found" | "folder_cycle" | "name_taken" | "limit_reached";

export interface Project {
  id: string;
  name: string;
  files: number;
  createdAt: number;
}

/** A smart collection's filter as the client sent it, in one of its versions. */
export interface SavedFilter {
  version: number;
  filter: Record<string, unknown>;
  createdAt: number;
}

export interface Collection {
  id: string;
  name: string;
  /** Null for a collection people put files in by hand. */
  filter: SavedFilter | null;
  /** Null in a list for a smart collection, whose files are only counted when it is read. */
  files: number | null;
  /** The folder or project its filter names was removed, so nothing matches any more. */
  problem: "folder_not_found" | "project_not_found" | null;
  createdAt: number;
}

export interface CollectionDetails extends Collection {
  /** Every filter it had, newest first; at most 20. */
  versions: SavedFilter[];
}

export type ProjectProblem = "project_not_found" | "name_taken" | "limit_reached";
export type CollectionProblem =
  | "collection_not_found"
  | "wrong_collection_kind"
  | "name_taken"
  | "limit_reached";
/** Why a whole edit was refused: the place to put files in is not there. */
export type TargetProblem =
  | "folder_not_found"
  | "project_not_found"
  | "collection_not_found"
  | "wrong_collection_kind";

export interface TagCount {
  tag: string;
  files: number;
}

export interface AssetPage {
  assets: Asset[];
  /** Pass it back to read the next page; null on the last one. */
  nextCursor: string | null;
}

/** A job whose outputs will need indexing, recorded before the job starts. */
export interface JobRegistration extends Provenance {
  jobId: string;
  binding: StorageBinding;
  /** Object key prefix of the job's outputs, without a trailing slash. */
  keyPrefix: string;
  /** What the job was asked for and read. */
  run?: Omit<RunRegistration, "id" | "command" | "provider" | "model" | "project" | "traceId">;
}

export type FileState = "stored" | "too_large" | "failed" | "not_sent";

/** One output file as the finished job reported it. */
export interface ReportedFile {
  name: string;
  bytes: number;
  state: FileState;
  mime?: string;
  sha256?: string;
  durationS?: number;
}

export interface JobCompletionReport {
  jobId: string;
  status: string;
  command: string | null;
  provider: string | null;
  model: string | null;
  /** See Provenance. */
  costUsd?: number | null;
  costEstimated?: boolean | null;
  files: ReportedFile[];
  /** Ids the provider gave the run. */
  receipts?: string[];
}

/** An output that is not in the bucket, so not in the library either. */
export interface SkippedFile {
  jobId: string;
  name: string;
  bytes: number;
  reason: Exclude<FileState, "stored"> | "missing";
}

export const BACKFILL_STATES = ["running", "paused", "done"] as const;
export type BackfillState = (typeof BACKFILL_STATES)[number];

export interface BackfillConflict {
  key: string;
  reason: "size_changed" | "content_changed";
}

export interface Backfill {
  id: string;
  bindingId: string;
  dryRun: boolean;
  state: BackfillState;
  /** Directories scanned, each limited to this account's own folder. */
  prefixes: string[];
  scanned: number;
  /** New assets (in a dry run: that would be added). */
  added: number;
  /** Objects already in the library. */
  existing: number;
  /** Keys under the prefix that are not job outputs, or were deleted for good. */
  excluded: number;
  /** Files of the library that are not in the bucket; only a check looks for them. */
  missing: number;
  conflicts: number;
  /** The first conflicts, at most 50. */
  conflictSamples: BackfillConflict[];
  /** Why it is paused or being retried. */
  error: string | null;
  startedAt: number;
  updatedAt: number;
}

export type UploadState = "pending" | "cleaning" | "failed" | "done";
/** Why an upload did not become a library file. */
export type UploadError = "content_mismatch" | "expired";

/** A file about to be uploaded, checked and with its place in the bucket chosen. */
export interface UploadRequest extends Provenance {
  bindingId: string;
  /** Folder of the account's uploads in the bucket. */
  folder: string;
  name: string;
  /** Last part of the object key; safe in a URL path. */
  objectName: string;
  bytes: number;
  mime: string;
  sha256: string | null;
  durationS: number | null;
  source: Exclude<AssetSource, "generated">;
  /** When the link to be handed out stops working (epoch ms). */
  expiresAt: number;
  /** The local run it came from, with its inputs in order. */
  run?: { id: string; inputs: RunInput[] } | null;
}

export interface Upload {
  id: string;
  bindingId: string;
  key: string;
  state: UploadState;
  name: string;
  bytes: number;
  mime: string;
  sha256: string | null;
  durationS: number | null;
  source: Exclude<AssetSource, "generated">;
  command: string | null;
  provider: string | null;
  model: string | null;
  project: string | null;
  runId: string | null;
  assetId: string | null;
  error: UploadError | null;
  expiresAt: number;
}

/** What the bucket says about an uploaded object. */
export interface StoredUpload {
  bytes: number;
  sha256: string | null;
  etag: string | null;
  lastModified: number | null;
}

export interface LibraryStats {
  schemaVersion: number;
  assets: number;
  bySource: Record<AssetSource, number>;
  /** Jobs whose outputs are still being looked for. */
  pendingJobs: number;
  /** Pending jobs whose last scan failed, with the newest reason. */
  failingJobs: number;
  lastError: string | null;
  skipped: SkippedFile[];
  /** Uploads started and not finished yet. */
  pendingUploads: number;
  reuse: ReuseStats;
  backfill: Backfill | null;
  /** Whether backups can be made. */
  recoveryKey: boolean;
  lastBackup: LastBackup | null;
  trash: { files: number; bytes: number };
}
