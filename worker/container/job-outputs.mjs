/**
 * Collect the files a job wrote to `out/` and stream them to the caller's R2
 * bucket. Files are never read into memory: each upload streams from disk.
 */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { extname, join } from "node:path";
import { Readable } from "node:stream";
import { createR2Uploader, safeOutputName } from "./r2-upload.mjs";

/** Largest single output uploaded; bigger files are listed with `url: null`. */
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
/** Most output files reported (and uploaded) per job. */
export const MAX_OUTPUT_FILES = 50;

const CONTENT_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".srt": "application/x-subrip",
  ".vtt": "text/vtt",
  ".glb": "model/gltf-binary",
};

/** Regular files under out/ (recursively), with safe, unique names. Symlinks are skipped. */
export async function collectOutputs(outDir) {
  const found = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) found.push(full);
    }
  };
  await walk(outDir);
  const used = new Set();
  const outputs = [];
  for (const file of found.sort().slice(0, MAX_OUTPUT_FILES)) {
    const base = safeOutputName(file);
    if (!base) continue;
    let name = base;
    for (let i = 1; used.has(name); i++) name = `${i}-${base}`;
    used.add(name);
    outputs.push({ file, name, bytes: (await lstat(file)).size });
  }
  return outputs;
}

/**
 * Upload each file in turn. One failed upload never hides the others: the
 * result lists every file, with `url: null` for those not in the bucket, and
 * the first error for the caller to report. Once `signal` aborts, the files
 * left are not sent.
 *
 * `files` repeats the outcome with what the media library indexes (type and
 * SHA-256 of the uploaded bytes, never a URL).
 *
 * @param {{ file: string, name: string, bytes: number }[]} files
 * @param {{ r2: object, keyPrefix: string }} upload
 * @param {{ fetch?: typeof fetch, signal?: AbortSignal }} [options]
 */
export async function uploadOutputs(files, upload, options = {}) {
  const r2 = createR2Uploader(upload.r2, { fetch: options.fetch });
  const result = { outputs: [], files: [], error: undefined };
  const report = (name, bytes, url, state, details = {}) => {
    result.outputs.push({ name, url, bytes });
    result.files.push({ name, bytes, state, ...details });
  };
  for (const { file, name, bytes } of files) {
    if (bytes > MAX_UPLOAD_BYTES) {
      report(name, bytes, null, "too_large");
      continue;
    }
    if (options.signal?.aborted) {
      result.error ??= options.signal.reason;
      report(name, bytes, null, "not_sent");
      continue;
    }
    const mime = CONTENT_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";
    const hash = createHash("sha256");
    const source = createReadStream(file).on("data", (chunk) => hash.update(chunk));
    try {
      const url = await r2.put(`${upload.keyPrefix}/${name}`, Readable.toWeb(source), mime, {
        contentLength: bytes,
        signal: options.signal,
      });
      // A fake or buffering fetch may answer before the file was read to its end.
      const sha256 = source.readableEnded ? { sha256: hash.digest("hex") } : {};
      report(name, bytes, url, "stored", { mime, ...sha256 });
    } catch (error) {
      result.error ??= error;
      report(name, bytes, null, "failed", { mime });
    } finally {
      source.destroy();
    }
  }
  return result;
}
