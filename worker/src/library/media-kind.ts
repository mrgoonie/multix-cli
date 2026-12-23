/** File types and search text of library assets. */

import { MEDIA_KINDS, type MediaKind } from "./library-types.js";

/** The content types container/job-outputs.mjs stores outputs with, plus common upload types. */
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  flac: "audio/flac",
  json: "application/json",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  srt: "application/x-subrip",
  vtt: "text/vtt",
  pdf: "application/pdf",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
};

const extensionOf = (name: string): string => /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1] ?? "";

/** The type a file name implies; null when the extension says nothing. */
export function mimeOfName(name: string): string | null {
  return MIME_BY_EXTENSION[extensionOf(name).toLowerCase()] ?? null;
}

export function kindOf(mime: string | null, name: string): MediaKind {
  const type = (mime ?? mimeOfName(name) ?? "").toLowerCase();
  const family = type.split("/")[0] as MediaKind;
  if (family !== "other" && family !== "document" && MEDIA_KINDS.includes(family)) return family;
  if (
    type.startsWith("text/") ||
    /^application\/(?:json|pdf|x-subrip|msword|vnd\.openxmlformats)/.test(type)
  ) {
    return "document";
  }
  return "other";
}

/** Lower case without diacritics, so "ảnh đẹp" is found by "anh dep" and the other way round. */
export function searchable(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
