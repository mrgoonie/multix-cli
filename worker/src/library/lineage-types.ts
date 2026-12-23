/**
 * How files were made: one run per server job or synced local command, its
 * ordered inputs and outputs, and what it was asked for. Used by the job
 * runner, the library service and anything that chains runs, such as
 * workflows (`traceId` groups the runs of one chain, `step` names each).
 *
 * Runs and files form a graph without cycles: a version of a file is made by
 * one run and never changes, and a run reads only versions of its own account.
 */

import type { Asset, MediaKind } from "./library-types.js";

/** One input, in the order the command got them. Exactly one of the three sources is set. */
export interface RunInput {
  /** The option or positional it was given to, such as `ref`. */
  input: string;
  file?: { assetId: string; version: number };
  /** An output of another run that may not be indexed yet. */
  output?: { runId: string; name: string };
  /** An address outside the library, without its query. */
  url?: string;
}

export type OptionScalar = string | number | boolean | string[];

/** What a run was asked for, without keys, signed links or files. */
export interface RecordedRequest {
  args: string[];
  options: Record<string, OptionScalar>;
  /** Settings that applied without being asked for: server caps and defaults of the command. */
  applied: Record<string, OptionScalar>;
  /** Values that are incomplete here, such as `options.input` or `inputs.ref`. */
  redacted: string[];
  /** Version of the CLI the command belongs to. */
  cli: string | null;
}

/** Why a run that was allowed to reuse a result did or did not. */
export const REUSE_MISSES = [
  "no_match",
  "output_missing",
  "storage_disconnected",
  "input_hash_unknown",
  "model_not_fixed",
  "not_reusable",
] as const;
export type ReuseMiss = (typeof REUSE_MISSES)[number];

export interface RunRegistration {
  id: string;
  command: string | null;
  provider?: string | null;
  model?: string | null;
  project?: string | null;
  traceId?: string | null;
  step?: string | null;
  /** Null when only the command and its inputs are known. */
  request: RecordedRequest | null;
  fingerprint?: string | null;
  inputs: RunInput[];
  /** The run this one repeats, and the file its matching output becomes a new version of. */
  rerun?: { runId: string | null; assetId: string; version: number };
  reuse?: ReuseMiss;
}

export type LineageProblem = "not_found" | "lineage_cycle" | "lineage_conflict";

export interface RunReport {
  id: string;
  status: string;
  model?: string | null;
  provider?: string | null;
  costUsd?: number | null;
  costEstimated?: boolean | null;
  outputs: { name: string; state: string }[];
  receipts?: string[];
}

/** A version of a file, as far as a graph needs it. */
export interface FileNode {
  assetId: string;
  version: number;
  name: string;
  kind: MediaKind;
  /** It is what the file shows now. */
  current: boolean;
}

export interface RunFile {
  position: number;
  file: FileNode | null;
}
export interface RunInputView extends RunFile {
  input: string;
  source: { runId: string; name: string } | null;
  url: string | null;
}
export interface RunOutputView extends RunFile {
  name: string;
  /** `stored`, or why it is not in the bucket; null when nobody reported. */
  state: string | null;
}

export interface RunDetails {
  id: string;
  command: string | null;
  provider: string | null;
  model: string | null;
  project: string | null;
  traceId: string | null;
  step: string | null;
  request: RecordedRequest | null;
  /** Null while it runs, and for a run whose end nobody reported. */
  status: string | null;
  /** Ids the provider gave the run. */
  receipts: string[];
  costUsd: number | null;
  costEstimated: boolean | null;
  rerunOf: string | null;
  /** The run whose outputs were handed out instead of starting this one. */
  reusedFrom: string | null;
  reuse: ReuseMiss | "hit" | null;
  createdAt: number;
  finishedAt: number | null;
  inputs: RunInputView[];
  outputs: RunOutputView[];
}

export interface LineageRun extends RunDetails {
  /** -1 made the file, -2 made an input of that run, 1 read the file, … */
  distance: number;
}

export interface Lineage {
  file: Asset;
  runs: LineageRun[];
  /** The graph goes on beyond the depth or size asked for. */
  truncated: boolean;
}

export type ReuseMatch =
  | { runId: string; costUsd: number | null; costEstimated: boolean | null; outputs: Asset[] }
  | { miss: ReuseMiss };

export interface ReuseStats {
  requests: number;
  hits: number;
}

/** `cli_` + the id of the local run: never the id of a server job. */
export const LOCAL_RUN_ID_RE = /^cli_[A-Za-z0-9._-]{1,120}$/;
export const RUN_ID_RE =
  /^(?:cli_[A-Za-z0-9._-]{1,120}|(?:reuse_)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
