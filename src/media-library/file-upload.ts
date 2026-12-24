/**
 * Sends one local file to the account's bucket: announce it, stream it to the
 * link the server returns, then finish. The file is never read into memory.
 * Every step may be repeated, so a transfer that breaks off is sent again and
 * the library still gets the file once.
 */

import { createHash } from "node:crypto";
import { constants, type FileHandle, open } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { HttpError, ValidationError } from "../core/errors.js";
import type { FetchLike } from "../core/fetch-json.js";
import type {
  LibraryAsset,
  RemoteLibrary,
  RemoteUpload,
  UploadAnnouncement,
} from "./remote-library.js";

/** Same limit as the server; checked here first so nothing is read or sent for a larger file. */
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const MAX_ATTEMPTS = 3;
/** A transfer that moves no bytes for this long is given up and tried again. */
const STALL_MS = 60_000;

export interface LocalFile {
  path: string;
  name: string;
  bytes: number;
  sha256: string;
}

/** Open a regular file without following a link that replaced it. */
async function openRegular(file: string): Promise<{ handle: FileHandle; bytes: number }> {
  // O_NOFOLLOW is missing on Windows; the isFile check still applies there.
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const stat = await handle.stat();
  if (stat.isFile()) return { handle, bytes: stat.size };
  await handle.close();
  throw new ValidationError(`Not a regular file: ${file}`);
}

export async function describeFile(file: string): Promise<LocalFile> {
  const { handle, bytes } = await openRegular(file);
  try {
    if (bytes === 0) throw new ValidationError(`${file} is empty; nothing to upload`);
    if (bytes > MAX_UPLOAD_BYTES) {
      throw new ValidationError(
        `${file} is larger than ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB; nothing was sent`,
      );
    }
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false, start: 0 })) {
      hash.update(chunk as Buffer);
    }
    return { path: file, name: path.basename(file), bytes, sha256: hash.digest("hex") };
  } finally {
    await handle.close();
  }
}

/** The link comes from the user's own server; still, never send a file over plain http. */
function checkedLink(send: NonNullable<RemoteUpload["send"]>, server: string): string {
  const link = new URL(send.url);
  const local = new URL(server).protocol === "http:" && link.hostname === new URL(server).hostname;
  if (send.method !== "PUT" || (link.protocol !== "https:" && !local)) {
    throw new ValidationError("The server returned an upload link that is not https");
  }
  return send.url;
}

/** Stream a file to a link the server gave for it. */
export async function sendFile(
  file: LocalFile,
  send: NonNullable<RemoteUpload["send"]>,
  server: string,
  doFetch: FetchLike,
): Promise<void> {
  const link = checkedLink(send, server);
  const { handle, bytes } = await openRegular(file.path);
  const stalled = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => stalled.abort(new DOMException("The upload stalled", "TimeoutError")),
      STALL_MS,
    );
  };
  const source = handle.createReadStream({ autoClose: false, start: 0 });
  try {
    if (bytes !== file.bytes) throw new ValidationError(`${file.path} changed while uploading`);
    source.on("data", alive);
    alive();
    let response: Response;
    try {
      response = await doFetch(link, {
        method: "PUT",
        // Storage services refuse a body without a length.
        headers: { ...send.headers, "content-length": String(bytes) },
        body: Readable.toWeb(source),
        duplex: "half",
        redirect: "manual",
        signal: stalled.signal,
      } as unknown as RequestInit);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new HttpError(0, `Upload failed: ${reason}`, link);
    }
    await response.body?.cancel().catch(() => {});
    if (!response.ok) {
      throw new HttpError(response.status, "The storage service refused the upload", link);
    }
  } finally {
    clearTimeout(timer);
    source.destroy();
    await handle.close().catch(() => {});
  }
}

/** Worth another try, with a new link: no answer, an expired link or a problem of the bucket. */
export const retryable = (error: unknown): boolean =>
  error instanceof HttpError && (error.status === 0 || error.status === 403 || error.status >= 500);

/** Upload a file, or return the library's copy when it already has this one. */
export async function uploadLocalFile(
  library: RemoteLibrary,
  file: LocalFile,
  details: Omit<UploadAnnouncement, "name" | "bytes" | "sha256"> = {},
  options: { fetch?: FetchLike; delayMs?: number } = {},
): Promise<{ asset: LibraryAsset; sent: boolean }> {
  const doFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const { name, bytes, sha256 } = file;
  let upload = await library.startUpload({ name, bytes, sha256, ...details });
  if (upload.asset) return { asset: upload.asset, sent: false };
  const id = upload.id ?? "";
  for (let attempt = 1; ; attempt++) {
    try {
      if (!upload.send) throw new ValidationError("The server returned no upload link");
      await sendFile(file, upload.send, library.url, doFetch);
      return { asset: await library.finishUpload(id), sent: true };
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || !retryable(error)) throw error;
      await new Promise((resolve) =>
        setTimeout(resolve, (options.delayMs ?? 1000) * 2 ** (attempt - 1)),
      );
      // The link may have expired or been refused: continue the same upload with a new one.
      upload = await library.renewUpload(id);
      if (upload.asset) return { asset: upload.asset, sent: true };
    }
  }
}
