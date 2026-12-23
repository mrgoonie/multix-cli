/**
 * A backup kept on this machine: its encrypted files under their own names,
 * and the media files it is about in `files/`. Media files that are there
 * already and right are not fetched or sent again, so both directions can be
 * repeated after a connection broke off.
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { HttpError, ValidationError } from "../core/errors.js";
import type { FetchLike } from "../core/fetch-json.js";
import { DownloadTooLargeError, downloadToFile } from "../core/http-client.js";
import { type LocalFile, describeFile, retryable, sendFile } from "./file-upload.js";
import type { BackupMediaFile, UploadLink } from "./remote-backups.js";
import type { RemoteLibrary } from "./remote-library.js";

const HEADER = "backup.json";
const PART_RE = /^part-\d{5}\.bin$/;
const ID_RE = /^bkp_\d{8}T\d{6}Z_[0-9a-f]{16}$/;
const ASSET_RE = /^med_[0-9a-f]{32}$/;
const BATCH = 100;
const MAX_ATTEMPTS = 3;

/** `gone`: not in the bucket any more, or changed there. `elsewhere`: in a bucket that is not connected. */
export interface CopyReport {
  files: number;
  copied: number;
  already_there: number;
  gone: { asset_id: string; version: number }[];
  elsewhere: number;
}

export interface CopyOptions {
  fetch?: FetchLike;
  delayMs?: number;
  onFile?(name: string): void;
}

/** Where a version is kept. The server names it, so it must not name another place. */
function mediaPath(folder: string, { asset_id, version }: BackupMediaFile): string {
  if (!ASSET_RE.test(asset_id) || !Number.isSafeInteger(version)) {
    throw new ValidationError("The server named a file that cannot be saved");
  }
  return path.join(folder, "files", `${asset_id}-v${version}`);
}

/** The file, if it is the one the backup is about. */
async function sameFile(file: string, wanted: BackupMediaFile): Promise<LocalFile | null> {
  const found = await stat(file).catch(() => null);
  if (!found?.isFile() || found.size !== wanted.bytes) return null;
  const local = await describeFile(file);
  return !wanted.sha256 || local.sha256 === wanted.sha256 ? local : null;
}

async function patiently<T>(
  work: (attempt: number) => Promise<T>,
  delayMs = 1000,
  worthIt = retryable,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work(attempt);
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || !worthIt(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs * 2 ** (attempt - 1)));
    }
  }
}

/**
 * Save the encrypted files; `backup.json` last, so that a folder with it is a whole backup.
 * They are small, and without the recovery key nobody can tell a damaged one, so those that
 * are there already are fetched again: this repairs a folder.
 */
export async function saveBackup(
  library: RemoteLibrary,
  id: string,
  folder: string,
  options: CopyOptions = {},
): Promise<{ files: number; bytes: number }> {
  const { files } = await library.backups.links(id);
  const header = files.filter(({ name }) => name === HEADER);
  const parts = files.filter(({ name }) => PART_RE.test(name));
  await mkdir(folder, { recursive: true });
  for (const { name, bytes, url } of [...parts, ...header]) {
    const dest = path.join(folder, name);
    options.onFile?.(name);
    const saved = await patiently(
      () => downloadToFile(url, { dest, maxBytes: bytes, fetch: options.fetch }),
      options.delayMs,
    );
    if (saved.bytes !== bytes) throw new HttpError(0, `${name} arrived incomplete`, url);
  }
  return {
    files: parts.length + header.length,
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
  };
}

/** Save the media files as well. A file that is not in the bucket any more does not stop the others. */
export async function saveMediaFiles(
  library: RemoteLibrary,
  id: string,
  folder: string,
  options: CopyOptions = {},
): Promise<CopyReport> {
  const report: CopyReport = { files: 0, copied: 0, already_there: 0, gone: [], elsewhere: 0 };
  for await (const file of library.backups.mediaFiles(id)) {
    report.files++;
    const { asset_id, version, bytes, url } = file;
    const dest = mediaPath(folder, file);
    if (await sameFile(dest, file)) {
      report.already_there++;
      continue;
    }
    if (url === null) {
      report.elsewhere++;
      continue;
    }
    options.onFile?.(path.basename(dest));
    try {
      await patiently(
        () => downloadToFile(url, { dest, maxBytes: bytes, fetch: options.fetch }),
        options.delayMs,
        (error) => error instanceof HttpError && (error.status === 0 || error.status >= 500),
      );
    } catch (error) {
      // Deleted or replaced since the backup was made.
      const changed = error instanceof DownloadTooLargeError;
      if (!changed && !(error instanceof HttpError && error.status === 404)) throw error;
    }
    if (await sameFile(dest, file)) report.copied++;
    else report.gone.push({ asset_id, version });
  }
  return report;
}

/** Whether this is a backup's folder on this machine, rather than the id of one in the bucket. */
export const isBackupFolder = (value: string): boolean => existsSync(path.join(value, HEADER));

async function backupIdIn(folder: string): Promise<string> {
  try {
    const { id } = JSON.parse(await readFile(path.join(folder, HEADER), "utf8")) as {
      id?: unknown;
    };
    if (typeof id === "string" && ID_RE.test(id)) return id;
  } catch {
    // Answered below.
  }
  throw new ValidationError(`${path.join(folder, HEADER)} is damaged: it does not name its backup`);
}

/** Send the encrypted files of a folder to the connected bucket, and return the backup's id. */
export async function sendBackup(
  library: RemoteLibrary,
  folder: string,
  options: CopyOptions = {},
): Promise<string> {
  const id = await backupIdIn(folder);
  const names = (await readdir(folder)).filter((name) => PART_RE.test(name)).sort();
  const files: LocalFile[] = [];
  for (const name of [...names, HEADER]) files.push(await describeFile(path.join(folder, name)));
  for (let at = 0; at < files.length; at += BATCH) {
    const batch = files.slice(at, at + BATCH);
    const announced = batch.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 }));
    let links = await library.backups.sendLinks(id, announced);
    for (const file of batch) {
      options.onFile?.(file.name);
      await patiently(async (attempt) => {
        // The first links may have run out by now.
        if (attempt > 1) links = await library.backups.sendLinks(id, announced);
        const send = links.files.find(({ name }) => name === file.name)?.send;
        await sendTo(library, file, send, options);
      }, options.delayMs);
    }
  }
  return id;
}

async function sendTo(
  library: RemoteLibrary,
  file: LocalFile,
  send: UploadLink | undefined,
  options: CopyOptions,
): Promise<void> {
  if (!send) throw new ValidationError(`The server returned no link for ${file.name}`);
  const doFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  await sendFile(file, send, library.url, doFetch);
}

/** Send the media files a restore did not find in the bucket, as far as the folder has them. */
export async function sendMissingFiles(
  library: RemoteLibrary,
  restoreId: string,
  folder: string,
  options: CopyOptions = {},
): Promise<{ sent: number; not_here: number }> {
  const report = { sent: 0, not_here: 0 };
  for await (const file of library.backups.missing(restoreId)) {
    const local = await sameFile(mediaPath(folder, file), file);
    if (!local) {
      report.not_here++;
      continue;
    }
    options.onFile?.(file.name);
    await patiently(() => sendTo(library, local, file.send, options), options.delayMs);
    report.sent++;
  }
  return report;
}
