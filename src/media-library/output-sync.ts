/**
 * Sends files multix produced on this machine to the media library of the
 * account that sync was turned on for. The run ledger is the only list of
 * files: directories are never searched, and a file that changed or was
 * replaced since the run is left alone. Without a profile that is on, nothing
 * is read and no request is made.
 */

import fs from "node:fs";
import path from "node:path";
import { type HistoryEntry, readHistory } from "../agent/history-store.js";
import { ConfigError, HttpError, ValidationError } from "../core/errors.js";
import type { FetchLike } from "../core/fetch-json.js";
import { MAX_UPLOAD_BYTES, describeFile, uploadLocalFile } from "./file-upload.js";
import { RemoteLibrary, RemoteLibraryError, type UploadAnnouncement } from "./remote-library.js";
import { type SyncProfile, readProfiles, updateProfile } from "./sync-profiles.js";

export interface SyncCandidate {
  /** `<run id>/<output number>`. */
  ref: string;
  path: string;
  bytes: number;
  sha256?: string;
  details: Omit<UploadAnnouncement, "name" | "bytes" | "sha256">;
}

export type SkipReason = "gone" | "changed" | "unreadable" | "empty" | "too_large" | "no_checksum";

export interface SyncReport {
  server: string;
  account: string;
  dry_run: boolean;
  /** Files sent, or in a dry run the files that would be sent. */
  files: Array<{ path: string; bytes: number; asset_id?: string; sent?: boolean }>;
  skipped: Array<{ path: string; reason: SkipReason }>;
  /** Files still to send, because the sync stopped early. */
  remaining: number;
}

const SERVER_TEXT_MAX = 128;
const clip = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value.slice(0, SERVER_TEXT_MAX) : undefined;

/** The outputs of recorded runs that this profile has not settled yet, oldest first. */
export function syncCandidates(
  profile: SyncProfile,
  entries: HistoryEntry[] = readHistory(),
): SyncCandidate[] {
  const since = Date.parse(profile.since);
  const latest = new Map<string, SyncCandidate>();
  for (const entry of entries) {
    if (entry.dry_run || entry.estimate_only || !Array.isArray(entry.outputs)) continue;
    if (!(Date.parse(entry.ts) >= since) || typeof entry.cwd !== "string") continue;
    const { outputs } = entry;
    // Only library files count as inputs: paths and prompts of this machine stay here.
    const inputs = (entry.media_inputs ?? []).map((m) => ({ input: m.input, ref: m.pinned_ref }));
    outputs.forEach((output, i) => {
      if (typeof output?.path !== "string" || !Number.isSafeInteger(output.bytes)) return;
      // `--output` keeps a copy under the user's name: that one is sent, not both.
      if (output.sha256 && outputs.slice(i + 1).some((o) => o?.sha256 === output.sha256)) return;
      const file = path.resolve(entry.cwd, output.path);
      // A later run replaced the file, so only its own record describes it.
      latest.delete(file);
      latest.set(file, {
        ref: `${entry.id}/${i}`,
        path: file,
        bytes: output.bytes,
        ...(output.sha256 ? { sha256: output.sha256 } : {}),
        details: {
          source: "synced",
          ...(output.mime ? { mime: output.mime } : {}),
          ...(output.duration_s !== undefined ? { duration_s: output.duration_s } : {}),
          command: clip(entry.command),
          provider: clip(entry.provider),
          model: clip(entry.model_resolved ?? entry.model),
          project: clip(profile.project),
          run_id: entry.id,
          ...(inputs.length ? { inputs } : {}),
        },
      });
    });
  }
  return [...latest.values()].filter((c) => !Object.hasOwn(profile.files, c.ref));
}

/** Why a recorded file cannot be sent, judged without reading it. */
export function skipReason(candidate: SyncCandidate): SkipReason | undefined {
  const stat = fs.lstatSync(candidate.path, { throwIfNoEntry: false });
  if (!stat) return "gone";
  if (!stat.isFile() || stat.size !== candidate.bytes) return "changed";
  if (stat.size === 0) return "empty";
  if (stat.size > MAX_UPLOAD_BYTES) return "too_large";
  // An older version recorded none for large files: nothing proves this is still the run's file.
  return candidate.sha256 ? undefined : "no_checksum";
}

/** The API key of a command that talks to the server; never accepted as a flag. */
export function requireApiKey(server: string, scope: string): string {
  const key = process.env.MULTIX_API_KEY?.trim();
  if (key) return key;
  throw new ConfigError(
    `MULTIX_API_KEY is not set. Create an account API key with the ${scope} scope at ${server}/dashboard and export it (it is never accepted as a flag).`,
  );
}

const settle = (profile: SyncProfile, change: (current: SyncProfile) => SyncProfile) =>
  // `sync off` or a deleted file wins over a sync that is still running.
  updateProfile(profile, (now) => change(now ?? { ...profile, enabled: false }));

export interface SyncOptions {
  dryRun?: boolean;
  /** Stop after this many files; the rest stays for the next sync. */
  limit?: number;
  fetch?: FetchLike;
  delayMs?: number;
  onFile?(file: string): void;
}

/** The server does not have the run's inputs (it read files of another account), or knows it otherwise. */
const ORIGIN_REFUSED = new Set(["not_found", "lineage_conflict", "lineage_cycle"]);

/** Send a file with the run that made it; without that when the server cannot place the run. */
async function uploadWithOrigin(
  library: RemoteLibrary,
  file: Awaited<ReturnType<typeof describeFile>>,
  { run_id, inputs, ...details }: SyncCandidate["details"],
  options: SyncOptions,
): ReturnType<typeof uploadLocalFile> {
  try {
    return await uploadLocalFile(library, file, { ...details, run_id, inputs }, options);
  } catch (error) {
    if (!(error instanceof RemoteLibraryError) || !ORIGIN_REFUSED.has(error.remoteCode))
      throw error;
    return uploadLocalFile(library, file, details, options);
  }
}

/** Send what is waiting for the profile that is on for this server. */
export async function syncOutputs(server: string, options: SyncOptions = {}): Promise<SyncReport> {
  const enabled = readProfiles().filter((p) => p.enabled && p.server === server);
  if (enabled.length === 0) {
    throw new ValidationError(
      `Sync is off for ${server}, so nothing was sent. Turn it on with: multix library sync on`,
    );
  }
  let library: RemoteLibrary | undefined;
  let [profile] = enabled;
  if (!options.dryRun || enabled.length > 1) {
    library = new RemoteLibrary(server, requireApiKey(server, "library:write"), options.fetch);
    const { id, login } = await library.account();
    profile = enabled.find((p) => p.account === id);
    if (!profile) {
      throw new ValidationError(
        `Sync is on for another account on ${server}, not for ${login}, so nothing was sent. Turn it on for this account with: multix library sync on`,
      );
    }
  }
  const active = profile as SyncProfile;
  const report: SyncReport = {
    server,
    account: active.login,
    dry_run: Boolean(options.dryRun),
    files: [],
    skipped: [],
    remaining: 0,
  };
  const waiting = syncCandidates(active);
  for (const [i, candidate] of waiting.entries()) {
    if (report.files.length >= (options.limit ?? Number.POSITIVE_INFINITY)) {
      report.remaining = waiting.length - i;
      break;
    }
    const { ref, path: file, bytes } = candidate;
    let reason = skipReason(candidate);
    if (options.dryRun || !library) {
      if (reason) report.skipped.push({ path: file, reason });
      else report.files.push({ path: file, bytes });
      continue;
    }
    let settled: string | null = null;
    if (!reason) {
      try {
        const local = await describeFile(file);
        if (local.bytes !== bytes || candidate.sha256 !== local.sha256) {
          reason = "changed";
        } else {
          options.onFile?.(file);
          const done = await uploadWithOrigin(library, local, candidate.details, options);
          settled = done.asset.id;
          report.files.push({ path: file, bytes, asset_id: settled, sent: done.sent });
        }
      } catch (error) {
        // Only a problem with this one file lets the others go on.
        if (typeof (error as NodeJS.ErrnoException).errno === "number") reason = "unreadable";
        // The server's own limit may be lower than ours.
        else if (error instanceof RemoteLibraryError && error.remoteCode === "upload_too_large") {
          reason = "too_large";
        } else {
          const message = error instanceof Error ? error.message : String(error);
          settle(active, (now) => ({ ...now, last_error: message.slice(0, 300) }));
          throw error;
        }
      }
    }
    if (reason) report.skipped.push({ path: file, reason });
    const after = settle(active, (now) => ({
      ...now,
      files: { ...now.files, [ref]: settled },
      last_sync_at: new Date().toISOString(),
      last_error: undefined,
    }));
    if (!after.enabled) {
      report.remaining = waiting.length - i - 1;
      break;
    }
  }
  return report;
}

/** Most files sent at the end of one command, so a backlog never holds it up for long. */
const FILES_PER_RUN = 20;

/**
 * Called after a command that produced files. Sends them when sync is on, and
 * never fails the command: what could not be sent waits for the next time.
 */
export async function syncAfterRun(
  server: () => string,
  warn: (message: string) => void,
  options: SyncOptions = {},
): Promise<void> {
  try {
    const origin = server();
    if (!process.env.MULTIX_API_KEY?.trim()) return;
    if (!readProfiles().some((p) => p.enabled && p.server === origin)) return;
    await syncOutputs(origin, { limit: FILES_PER_RUN, ...options });
  } catch (error) {
    const reason =
      error instanceof HttpError && error.status === 0
        ? "the server could not be reached"
        : error instanceof Error
          ? error.message
          : String(error);
    warn(
      `The files are saved here but not in your media library yet: ${reason}. They are sent with the next run, or now with: multix library sync run`,
    );
  }
}
