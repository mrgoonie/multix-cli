/**
 * What `prompt extract` was given (a local file, a YouTube link, or another
 * URL) as the ResolvedSource the extraction reads.
 */

import fs from "node:fs";
import path from "node:path";
import { run } from "../../agent/run-state.js";
import { resolveKey } from "../../core/env-loader.js";
import { ValidationError } from "../../core/errors.js";
import { requireKey } from "../../core/required-key.js";
import { describeFile } from "../../media-library/file-upload.js";
import { ANYMD_API_KEY_ENV, ANYMD_KEY_LINK } from "../../prompts/sources/anymd-client.js";
import { kindFromPath } from "../../prompts/sources/anymd-markdown.js";
import { createPublicMediaFetch } from "../../prompts/sources/fetch-media-node.js";
import { resolveUrlSource } from "../../prompts/sources/web-source.js";
import type { ResolvedSource } from "../../prompts/types.js";
import { youtubeWatchUrl } from "../../prompts/youtube.js";
import { getMimeType } from "../../providers/gemini/task-resolver.js";

async function fileSource(file: string): Promise<ResolvedSource> {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new ValidationError(`File not found: ${file}`);
  }
  const mime = getMimeType(file);
  const kind = (["image", "video", "audio"] as const).find((k) => mime.startsWith(`${k}/`));
  if (!kind) throw new ValidationError(`Not an image, video or audio file: ${file}`);
  const { sha256 } = await describeFile(file);
  return {
    // The name only: a local path says who and where, and entries may be shared.
    source: {
      type: "file",
      title: path.basename(file),
      fetched_at: new Date().toISOString(),
      sha256,
    },
    media: [{ kind, mime, path: file }],
    warnings: [],
  };
}

export async function resolveInput(input: string): Promise<ResolvedSource> {
  if (!/^https?:\/\//i.test(input)) return fileSource(input);
  const youtube = youtubeWatchUrl(input);
  if (youtube) {
    return {
      source: {
        type: "youtube",
        platform: "youtube",
        url: youtube,
        fetched_at: new Date().toISOString(),
      },
      media: [{ kind: "video", mime: "video/mp4", url: youtube }],
      warnings: [],
    };
  }
  let apiKey = resolveKey(ANYMD_API_KEY_ENV)?.trim();
  // A media link is downloaded directly; a page is read through AnyMD.
  if (!apiKey && URL.canParse(input) && !kindFromPath(new URL(input).pathname)) {
    apiKey = requireKey(
      ANYMD_API_KEY_ENV,
      undefined,
      `${ANYMD_API_KEY_ENV} is required to read social and web URLs (create a key at ${ANYMD_KEY_LINK})`,
    );
  }
  return resolveUrlSource(input, {
    ...(apiKey ? { apiKey } : {}),
    fetch: (url, init) => globalThis.fetch(url, init),
    mediaFetch: mediaFetch(),
  });
}

/** Under --dry-run the runtime intercepts globalThis.fetch, so the download must go through it. */
function mediaFetch() {
  return run.dryRun
    ? (url: Parameters<typeof fetch>[0], init?: RequestInit) => globalThis.fetch(url, init)
    : createPublicMediaFetch();
}
