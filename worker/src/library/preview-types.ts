/**
 * Which files can be shown in a browser, and as what. A file is only ever
 * sent with a type written in this table, whatever it was stored with. Types
 * that can run code (SVG, HTML, XML) are not in it, so they are download only.
 */

import { mimeOfName } from "./media-kind.js";

const MIB = 1024 * 1024;

export const PREVIEW_FAMILIES = [
  "image",
  "video",
  "audio",
  "model",
  "pdf",
  "markdown",
  "transcript",
  "text",
] as const;
export type PreviewFamily = (typeof PREVIEW_FAMILIES)[number];

/**
 * Largest file each family is shown for. Video and audio play while they load;
 * the viewers of text read only the beginning. The others need the whole file
 * in the browser's memory.
 */
export const MAX_PREVIEW_BYTES: Record<PreviewFamily, number> = {
  image: 60 * MIB,
  video: Number.POSITIVE_INFINITY,
  audio: Number.POSITIVE_INFINITY,
  model: 100 * MIB,
  pdf: 60 * MIB,
  markdown: Number.POSITIVE_INFINITY,
  transcript: Number.POSITIVE_INFINITY,
  text: Number.POSITIVE_INFINITY,
};

const PLAIN = "text/plain; charset=utf-8";

/** Stored type → family and the type it is sent as. */
const TYPES: Readonly<Record<string, readonly [PreviewFamily, string]>> = {
  "image/png": ["image", "image/png"],
  "image/jpeg": ["image", "image/jpeg"],
  "image/webp": ["image", "image/webp"],
  "image/gif": ["image", "image/gif"],
  "image/avif": ["image", "image/avif"],
  "video/mp4": ["video", "video/mp4"],
  "video/webm": ["video", "video/webm"],
  // Browsers that play it do so as MP4, which has the same structure.
  "video/quicktime": ["video", "video/mp4"],
  "audio/mpeg": ["audio", "audio/mpeg"],
  "audio/mp3": ["audio", "audio/mpeg"],
  "audio/wav": ["audio", "audio/wav"],
  "audio/x-wav": ["audio", "audio/wav"],
  "audio/wave": ["audio", "audio/wav"],
  "audio/ogg": ["audio", "audio/ogg"],
  "audio/mp4": ["audio", "audio/mp4"],
  "audio/x-m4a": ["audio", "audio/mp4"],
  "audio/aac": ["audio", "audio/aac"],
  "audio/flac": ["audio", "audio/flac"],
  "audio/webm": ["audio", "audio/webm"],
  "model/gltf-binary": ["model", "model/gltf-binary"],
  "model/gltf+json": ["model", "model/gltf+json"],
  "application/pdf": ["pdf", "application/pdf"],
  "text/markdown": ["markdown", PLAIN],
  "application/x-subrip": ["transcript", PLAIN],
  "text/vtt": ["transcript", PLAIN],
  "text/plain": ["text", PLAIN],
  "text/csv": ["text", PLAIN],
  "application/json": ["text", PLAIN],
};

/** Types that say nothing about a file; its name decides then. */
const GENERIC = new Set(["", "application/octet-stream", "binary/octet-stream"]);

export interface Preview {
  family: PreviewFamily;
  /** The `content-type` it is sent with. */
  type: string;
}

const baseType = (mime: string | null): string => mime?.split(";")[0]?.trim().toLowerCase() ?? "";

/** How a file can be shown; null when it can only be downloaded. */
export function previewOf(asset: {
  name: string;
  mime: string | null;
  bytes: number;
  status: string;
}): Preview | null {
  const stored = baseType(asset.mime);
  const type = GENERIC.has(stored) ? baseType(mimeOfName(asset.name)) : stored;
  const known = Object.hasOwn(TYPES, type) ? TYPES[type] : undefined;
  if (!known || asset.status !== "ready" || asset.bytes > MAX_PREVIEW_BYTES[known[0]]) return null;
  return { family: known[0], type: known[1] };
}

/** Pictures are their own thumbnails, so very large ones are only shown when somebody asks. */
export const MAX_THUMBNAIL_BYTES = 15 * MIB;

export interface ByteRange {
  start: number;
  /** Last byte, included. */
  end: number;
}

/**
 * The part a `Range` header asks for: undefined to send everything (no header,
 * or one that may be ignored, such as several parts), null when it lies
 * outside the file.
 */
export function byteRange(header: string | null, size: number): ByteRange | null | undefined {
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header?.trim() ?? "");
  if (!match || (match[1] === "" && match[2] === "")) return undefined;
  const last = size - 1;
  if (match[1] === "") {
    const count = Number(match[2]);
    return count === 0 || size === 0 ? null : { start: Math.max(0, size - count), end: last };
  }
  const start = Number(match[1]);
  const end = match[2] === "" ? last : Math.min(Number(match[2]), last);
  if (match[2] !== "" && Number(match[2]) < start) return undefined;
  return start > last ? null : { start, end };
}
