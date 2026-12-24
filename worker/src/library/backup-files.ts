/** Finds and reads the files of backups in the account's bucket. */

import { normaliseR2Prefix } from "../accounts/r2-settings.js";
import { R2RequestError } from "../storage/r2-client.js";
import { BACKUP_FILE_RE, BACKUP_ID_RE, HEADER_NAME } from "./backup-format.js";
import { bad } from "./input-checks.js";
import type { ConnectedStorage } from "./library-reconciler.js";

/** A backup file is at most about 1.2 MB, and its header holds one line for each. */
const MAX_FILE_BYTES = 16_000_000;
const MAX_LIST_PAGES = 20;

export interface BackupListing {
  id: string;
  complete: boolean;
  bytes: number;
  files: { name: string; bytes: number }[];
}

/** Backups under `folder`, newest first; with `one`, `folder` is that of a single backup. */
export async function backupListing(
  { client, binding }: ConnectedStorage,
  folder: string,
  one = false,
): Promise<{ backups: BackupListing[]; truncated: boolean }> {
  const root = one ? folder.slice(0, folder.lastIndexOf("/")) : folder;
  const found = new Map<string, BackupListing>();
  let startAfter: string | undefined;
  let truncated = false;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const listing = await client.listObjects(binding.bucket, `${folder}/`, { startAfter });
    for (const { key, bytes } of listing.objects) {
      const [id = "", name = "", ...rest] = key.slice(root.length + 1).split("/");
      if (!BACKUP_ID_RE.test(id) || !BACKUP_FILE_RE.test(name) || rest.length > 0) continue;
      const backup = found.get(id) ?? { id, complete: false, bytes: 0, files: [] };
      backup.files.push({ name, bytes });
      backup.bytes += bytes;
      if (name === HEADER_NAME) backup.complete = true;
      found.set(id, backup);
    }
    truncated = listing.truncated;
    startAfter = listing.objects.at(-1)?.key;
    if (!truncated) break;
  }
  const backups = [...found.values()].sort((a, b) => (a.id < b.id ? 1 : -1));
  return { backups, truncated };
}

/** The whole file, or null when it is not there. */
export async function readBackupFile(
  { client, binding }: ConnectedStorage,
  key: string,
): Promise<Uint8Array | null> {
  let response: Response;
  try {
    response = await client.getObject(binding.bucket, key);
  } catch (error) {
    if (error instanceof R2RequestError && error.status === 404) return null;
    throw error;
  }
  if (Number(response.headers.get("content-length") ?? 0) > MAX_FILE_BYTES) {
    await response.body?.cancel();
    throw new R2RequestError("download", response.status, "FileTooLarge");
  }
  try {
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new R2RequestError("download", 0);
  }
}

/** A folder of the bucket somebody copied a backup to. */
export function folderOf(path: unknown): string {
  const folder = typeof path === "string" ? normaliseR2Prefix(path) : undefined;
  return folder || bad("path: use letters, digits, '.', '_', '-' and '/'");
}
