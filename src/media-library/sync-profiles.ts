/**
 * Which accounts this machine sends its outputs to: ~/.multix/library-sync.json
 * (or MULTIX_LIBRARY_SYNC_FILE). A profile is one account on one server; sync
 * is off for every profile until `multix library sync on`. Holds no API key.
 * With MULTIX_DISABLE_HOME_ENV (tests) and no override there is no file.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ValidationError } from "../core/errors.js";

export const LIBRARY_SYNC_FILE_ENV = "MULTIX_LIBRARY_SYNC_FILE";

export interface SyncProfile {
  /** Server origin. */
  server: string;
  /** Account id on that server, so another account's key never receives the files. */
  account: string;
  login: string;
  enabled: boolean;
  /** Only outputs of runs since then (ISO date) are sent. */
  since: string;
  project?: string;
  /** `<run id>/<output number>` → library file id, or null for a file that cannot be sent. */
  files: Record<string, string | null>;
  last_sync_at?: string;
  last_error?: string;
}

interface SyncFile {
  v: 1;
  profiles: SyncProfile[];
}

export function syncFile(): string | undefined {
  const override = process.env[LIBRARY_SYNC_FILE_ENV]?.trim();
  if (override) return path.resolve(override);
  if (process.env.MULTIX_DISABLE_HOME_ENV) return undefined;
  return path.join(os.homedir(), ".multix", "library-sync.json");
}

const isProfile = (value: unknown): value is SyncProfile => {
  const p = value as SyncProfile | null;
  return (
    typeof p === "object" &&
    p !== null &&
    typeof p.server === "string" &&
    typeof p.account === "string" &&
    typeof p.enabled === "boolean" &&
    !Number.isNaN(Date.parse(p.since)) &&
    typeof p.files === "object" &&
    p.files !== null
  );
};

export function readProfiles(file = syncFile()): SyncProfile[] {
  if (!file) return [];
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  try {
    const { profiles } = JSON.parse(text) as SyncFile;
    if (Array.isArray(profiles) && profiles.every(isProfile)) return profiles;
  } catch {
    // Reported below, like any other content that is not a profile list.
  }
  throw new ValidationError(
    `${file} is not a valid sync file; fix or delete it, then run multix library sync on`,
  );
}

const same = (a: SyncProfile, b: Pick<SyncProfile, "server" | "account">) =>
  a.server === b.server && a.account === b.account;

export function findProfile(server: string, account: string): SyncProfile | undefined {
  return readProfiles().find((p) => same(p, { server, account }));
}

/**
 * Change one profile and write the file atomically. It reads the file again
 * first, so a sync that is still running cannot undo `sync off`.
 */
export function updateProfile(
  key: Pick<SyncProfile, "server" | "account">,
  change: (current: SyncProfile | undefined) => SyncProfile,
): SyncProfile {
  const file = syncFile();
  if (!file) {
    throw new ValidationError(
      `Sync is not available here (MULTIX_DISABLE_HOME_ENV); set ${LIBRARY_SYNC_FILE_ENV} to a file`,
    );
  }
  const profiles = readProfiles(file);
  const next = change(profiles.find((p) => same(p, key)));
  const others = profiles.filter((p) => !same(p, key));
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const content: SyncFile = { v: 1, profiles: [...others, next] };
  fs.writeFileSync(tmp, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
  return next;
}
