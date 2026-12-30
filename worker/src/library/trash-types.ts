/** The trash, its rules and cleanups, as the library's database and its callers exchange them. */

import type { Asset } from "./library-types.js";

const DAY = 86_400_000;
/** Days a file stays in the trash before it is deleted for good without asking again. */
export const DEFAULT_TRASH_DAYS = 30;
export const MAX_POLICY_DAYS = 3_650;
/** Files of one cleanup; run it again for more. */
export const MAX_CLEANUP_FILES = 200;
/** Files and stored objects of one request to delete for good. */
export const MAX_PURGE_FILES = 20;
export const MAX_PURGE_OBJECTS = 20;
/** A preview may be carried out for this long. */
export const PLAN_LIFETIME_MS = 60 * 60_000;
export const DUPLICATE_GROUPS_PAGE = 20;
/** Files listed of one duplicate group. */
export const MAX_DUPLICATE_FILES = 50;
/** Files listed that the bucket lost. */
export const MAX_MISSING_LISTED = 50;
export const daysToMs = (days: number): number => days * DAY;

/** The scope of rules for files whose project has none of its own. */
export const DEFAULT_SCOPE = "default";

export const TRASH_REASONS = ["user", "cleanup"] as const;
export type TrashReason = (typeof TRASH_REASONS)[number];

/** What else has to do with a file. */
export interface FileReferences {
  /** Working public links that show it. */
  shares: string[];
  /** Collections it was put in. */
  collections: string[];
  /** Runs that read it. */
  readBy: number;
  /** A job or workflow that may still read it, or make another version of it, is under way. */
  running: boolean;
  /** Its versions, all of which go with it. */
  versions: number;
  /** Bytes of all its versions. */
  bytes: number;
}

/** What only the workflows of the account know: library files and runs of the ones under way. */
export interface ActiveWork {
  assetIds: string[];
  /** Ids of the workflow runs. */
  traceIds: string[];
}

export type TrashProblem = "not_found";
export interface TrashResult {
  id: string;
  asset: Asset | null;
  references: FileReferences | null;
  problem: TrashProblem | null;
}

/** `purge_running`: it is being deleted for good at this moment. */
export type RestoreProblem = "not_in_trash" | "purge_running";
export interface RestoreResult {
  id: string;
  asset: Asset | null;
  /** Another file of its project has its alias by now, so it has none. */
  aliasDropped: boolean;
  problem: RestoreProblem | null;
}

export interface TrashedFile {
  asset: Asset;
  trashedAt: number;
  /** From then on it can be deleted for good without `skip_wait`. Nothing deletes it by itself. */
  keptUntil: number;
  reason: TrashReason;
  bytes: number;
  versions: number;
  /** An earlier try to delete it for good did not finish. */
  purgeFailed: boolean;
}
export interface TrashPage {
  files: TrashedFile[];
  nextCursor: string | null;
}

export interface Policy {
  /** Project id, or DEFAULT_SCOPE. */
  scope: string;
  projectName: string | null;
  trashDays: number;
  /** Unmarked files older than this are suggested by a cleanup; null: never. */
  draftDays: number | null;
  /** Nobody set this scope: these are the values that count for it. */
  inherited: boolean;
}

export const CLEANUP_REASONS = ["rejected", "draft"] as const;
export type CleanupReason = (typeof CLEANUP_REASONS)[number];
/** Why a file a rule names stays where it is. */
export const KEPT_REASONS = ["shared", "in_use", "used_by_runs", "storage_disconnected"] as const;
export type KeptReason = (typeof KEPT_REASONS)[number];

export interface CleanupRequest {
  scope: string | null;
  /** The bucket connected now. */
  bindingId: string;
  active: ActiveWork;
  /** Carry this preview out. Null: preview. */
  plan: string | null;
}
export interface CleanupPlan {
  /** Null when there is nothing to do. */
  plan: string | null;
  files: { asset: Asset; reason: CleanupReason; bytes: number }[];
  kept: Record<KeptReason, number>;
  bytes: number;
  /** There are more files than one cleanup takes. */
  more: boolean;
}
export type CleanupResult = CleanupPlan | { problem: "plan_changed" | "project_not_found" };

export const PURGE_BLOCKERS = [
  "not_in_trash",
  "trash_window",
  "shared",
  "in_use",
  "shared_object",
  "storage_disconnected",
  "object_changed",
  "purge_running",
] as const;
export type PurgeBlocker = (typeof PURGE_BLOCKERS)[number];

export interface PurgeRequest {
  ids: string[];
  /** Delete files that have not been in the trash for as long as the rules say, too. */
  skipWait: boolean;
  active: ActiveWork;
  /** Carry this preview out. Null: preview. */
  plan: string | null;
}
export interface PurgeFile {
  id: string;
  /** Null when it is not in the trash, or was deleted for good earlier. */
  file: TrashedFile | null;
  references: FileReferences | null;
  blockers: PurgeBlocker[];
  /** `blocked`, `ready`, or after it was carried out `purged` or `failed` (it is still in the trash). */
  state: "blocked" | "ready" | "purged" | "failed";
}
export interface PurgePlan {
  /** Null when a file is blocked or nothing is left to delete. */
  plan: string | null;
  files: PurgeFile[];
}
export type PurgeResult =
  | PurgePlan
  | {
      problem:
        | "plan_changed"
        | "purge_blocked"
        | "storage_error"
        | "storage_not_configured"
        | "analysis_pending";
      files?: PurgeFile[];
    };

export interface DuplicateGroup {
  sha256: string;
  /** Size of one copy. */
  bytes: number;
  copies: number;
  /** Oldest first; at most MAX_DUPLICATE_FILES. */
  files: Asset[];
}
export interface DuplicatePage {
  groups: DuplicateGroup[];
  more: boolean;
  /** Files without a known checksum, which are not compared. */
  unchecked: number;
}
