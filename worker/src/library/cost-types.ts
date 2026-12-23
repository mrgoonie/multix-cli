/** What files cost and take up: the shapes shared by the store, the allocation and the report. */

import type { MediaKind } from "./library-types.js";

export const COST_GROUPS = ["asset", "project", "media_type", "provider", "model"] as const;
export type CostGroup = (typeof COST_GROUPS)[number];

/**
 * What money was spent on. `enrichment` describes files that exist (analysis,
 * transcription) instead of making media; `other` is a command that does not
 * say what it does, such as one that runs any model.
 */
export const COST_WORK = ["generation", "editing", "enrichment", "other"] as const;
export type CostWork = (typeof COST_WORK)[number];

export const ALERT_METRICS = [
  "spend_usd",
  "unknown_runs",
  "storage_bytes",
  "storage_usd",
  "unused_bytes",
] as const;
export type AlertMetric = (typeof ALERT_METRICS)[number];
export const MAX_COST_ALERTS = 50;
export const ALERT_ID_RE = /^alr_[0-9a-f]{32}$/;

/** A version of a file that a run made or read. */
export interface CostFile {
  assetId: string;
  version: number;
  name: string;
  kind: MediaKind;
  projectId: string | null;
}

export interface RunFiles {
  runId: string;
  made: CostFile[];
  /** Files of the library it read. */
  read: CostFile[];
}

/** What the library knows about the runs behind some receipts. */
export interface CostFiles {
  runs: RunFiles[];
  /** Id of the project each asked label belongs to. */
  labels: Record<string, string>;
}

/** Stored runs of a period, to tell what the ledger does not cover. */
export interface StoredRuns {
  runs: { runId: string; files: number }[];
  /** Files nobody recorded a run for, such as uploads. */
  withoutRun: number;
  truncated: boolean;
}

/** Bytes kept in one bucket for one group. */
export interface StorageRow {
  key: string | null;
  bindingId: string;
  files: number;
  /** Bytes there now. */
  bytes: number;
  /** Bytes times the milliseconds they were there in the period. */
  byteMs: number;
}

export interface StorageUse {
  totals: StorageRow[];
  rows: StorageRow[];
  /** Endpoint of each bucket and the price somebody set for it. */
  bindings: { id: string; endpoint: string; bucket: string; usdPerGbMonth: number | null }[];
}

export interface CostAlert {
  id: string;
  name: string;
  metric: AlertMetric;
  /** Only files and runs of this project; null: everything. */
  projectId: string | null;
  /** The last this many days count, for metrics of a period. */
  days: number;
  threshold: number;
  createdAt: number;
  /** When it was last found over its limit after having been under it; null while it is under. */
  crossedAt: number | null;
}

export type AlertProblem = "alert_not_found" | "project_not_found" | "limit_reached";

/** A file for which no use is on record although every use of the time was. */
export interface UnusedFile {
  assetId: string;
  name: string;
  kind: MediaKind;
  projectId: string | null;
  bindingId: string;
  bytes: number;
  versions: number;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface UnusedFiles {
  /** Uses are on record from this time on. */
  watchedSince: number;
  files: UnusedFile[];
  unused: { files: number; bytes: number };
  inUse: number;
  /** Files whose use cannot be told, by reason. */
  notKnown: Record<UnusedDoubt, number>;
}
/**
 * `too_new`: not there for the whole time. `not_watched`: uses were not
 * recorded yet for a part of it. `public`: the bucket is open to the web, so a use may not pass
 * through multix. `disconnected`: in a bucket whose settings are not known now.
 */
export const UNUSED_DOUBTS = ["too_new", "not_watched", "public", "disconnected"] as const;
export type UnusedDoubt = (typeof UNUSED_DOUBTS)[number];
