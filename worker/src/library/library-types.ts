/**
 * Shapes and fixed names of the media library: one private index per account
 * of the objects multix stored in that account's own bucket. The index never
 * holds object bytes, storage credentials or signed URLs; an object is named
 * by its storage binding and key, an asset by its random id.
 *
 * Unknown metadata is null, never a guess or 0.
 */

/** `multix://media/<id>`: the stable reference of an asset, whatever happens to links and names. */
export const MEDIA_REF_PREFIX = "multix://media/";
export const ASSET_ID_RE = /^med_[0-9a-f]{32}$/;
/**
 * Format name of a private library snapshot: a JSON document with this
 * `format`, the `schema_version` it was written from, and one array per table
 * of library-schema.ts. Reserved here so ids and columns stay portable; a
 * snapshot never contains credentials, signed URLs or upload tickets.
 */
export const LIBRARY_SNAPSHOT_FORMAT = "multix.library/v1";

export const MEDIA_KINDS = ["image", "video", "audio", "model", "document", "other"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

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
  folderId: string | null;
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
  command: string | null;
  provider: string | null;
  model: string | null;
  project: string | null;
  traceId: string | null;
}

export interface AssetFilter {
  kind?: MediaKind;
  source?: AssetSource;
  provider?: string;
  project?: string;
  jobId?: string;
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
  /** The complete list of tags. */
  tags?: string[];
  addTags?: string[];
  removeTags?: string[];
}

export type EditProblem = "not_found" | "too_many_tags";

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

export type FolderProblem = "folder_not_found" | "name_taken" | "limit_reached";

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
  files: ReportedFile[];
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
  /** Keys under the prefix that are not job outputs. */
  excluded: number;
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
  backfill: Backfill | null;
}
