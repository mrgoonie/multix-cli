/**
 * Download of one media file named by untrusted data. Public https hosts by
 * name only, every redirect hop checked, size and time capped, and the type
 * decided by the bytes. Runtime-neutral: no node:* imports.
 *
 * This checks names, not the addresses they resolve to. Where the runtime
 * allows that too, pass a `fetch` that does (fetch-media-node.ts in the CLI).
 */

import { sniffAudioKind } from "../../core/audio-kind.js";
import { HttpError, ValidationError } from "../../core/errors.js";
import { type FetchLike, fetchFollowingRedirects } from "../../core/redirect-fetch.js";
import { readCappedBytes } from "../../core/response-read.js";
import { isNonPublicHost } from "../../core/url-safety.js";
import type { MediaKind } from "./anymd-markdown.js";

const MB = 1024 * 1024;
export const MEDIA_MAX_BYTES: Readonly<Record<MediaKind, number>> = {
  image: 20 * MB,
  video: 100 * MB,
  audio: 50 * MB,
};
const TIMEOUT_MS = 120_000;
const IDLE_TIMEOUT_MS = 30_000;
const MAX_URL_CHARS = 4096;

const BLOCKED_HOSTS = new Set(["metadata.google.internal", "metadata.goog"]);
const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".intranet",
  ".lan",
  ".home",
  ".corp",
  ".private",
  ".home.arpa",
  ".in-addr.arpa",
  ".ip6.arpa",
];

/** The URL, normalized and without its fragment, when it may be fetched; throws otherwise. */
export function assertPublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ValidationError("Not an absolute https:// URL");
  }
  if (raw.length > MAX_URL_CHARS) throw new ValidationError("URL is too long");
  if (url.protocol !== "https:") throw new ValidationError("Only https:// URLs are allowed");
  if (url.username || url.password) throw new ValidationError("URL must not contain credentials");
  if (url.port !== "") throw new ValidationError("URL must use the default https port");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !host.includes(".") ||
    host.startsWith("[") ||
    /^[\d.]+$/.test(host) ||
    isNonPublicHost(host) ||
    BLOCKED_HOSTS.has(host) ||
    BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new ValidationError("URL must use a public host name");
  }
  url.hash = "";
  return url;
}

export interface SniffedMedia {
  kind: MediaKind;
  mime: string;
}

/** What the bytes are. `expected` settles containers that hold either audio or video. */
export function sniffMedia(bytes: Uint8Array, expected?: MediaKind): SniffedMedia | undefined {
  const at = (offset: number, length: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (bytes[0] === 0x89 && at(1, 3) === "PNG") return { kind: "image", mime: "image/png" };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: "image", mime: "image/jpeg" };
  }
  if (at(0, 4) === "RIFF" && at(8, 4) === "WEBP") return { kind: "image", mime: "image/webp" };
  if (at(4, 4) === "ftyp") {
    const brand = at(8, 4);
    if (/^(heic|heix|mif1)$/.test(brand)) return { kind: "image", mime: "image/heic" };
    if (brand === "avif") return undefined;
    if (brand.startsWith("M4A") || expected === "audio") {
      return { kind: "audio", mime: "audio/mp4" };
    }
    return { kind: "video", mime: brand === "qt  " ? "video/quicktime" : "video/mp4" };
  }
  // Raw frame sync bytes are trusted only where audio is expected.
  const audio = sniffAudioKind(bytes, { frameSync: expected === "audio" });
  if (audio === "webm") {
    return expected === "audio"
      ? { kind: "audio", mime: "audio/webm" }
      : { kind: "video", mime: "video/webm" };
  }
  if (!audio) return undefined;
  const mime = { wav: "audio/wav", mp3: "audio/mpeg", ogg: "audio/ogg", flac: "audio/flac" };
  return {
    kind: "audio",
    mime: (mime as Record<string, string>)[audio] ?? `audio/${audio === "m4a" ? "mp4" : audio}`,
  };
}

export interface FetchMediaOptions {
  fetch: FetchLike;
  /** Kind the caller expects; any other content is refused. */
  expected?: MediaKind;
  /** Lowers the per-kind cap. */
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface FetchedMedia extends SniffedMedia {
  bytes: Uint8Array;
}

export async function fetchMedia(url: string, opts: FetchMediaOptions): Promise<FetchedMedia> {
  const target = assertPublicUrl(url).href;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const { response, url: finalUrl } = await fetchFollowingRedirects(
    target,
    { signal: opts.signal && AbortSignal.any ? AbortSignal.any([opts.signal, timeout]) : timeout },
    {
      fetch: opts.fetch,
      validateUrl: (hop) => {
        assertPublicUrl(hop);
      },
      wrapNetworkErrors: true,
    },
  );
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new HttpError(response.status, "media download failed", finalUrl);
  }
  const cap = Math.min(
    opts.expected ? MEDIA_MAX_BYTES[opts.expected] : MEDIA_MAX_BYTES.video,
    opts.maxBytes ?? Number.POSITIVE_INFINITY,
  );
  const bytes = await readCappedBytes(response, cap, IDLE_TIMEOUT_MS, finalUrl);
  const sniffed = sniffMedia(bytes, opts.expected);
  if (!sniffed || (opts.expected && sniffed.kind !== opts.expected)) {
    throw new ValidationError(
      `The downloaded file is not ${opts.expected ?? "a supported image, video or audio file"}`,
    );
  }
  if (bytes.byteLength > Math.min(MEDIA_MAX_BYTES[sniffed.kind], cap)) {
    throw new ValidationError(`The downloaded ${sniffed.kind} is larger than the size limit`);
  }
  return { ...sniffed, bytes };
}
