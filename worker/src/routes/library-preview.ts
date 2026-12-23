/**
 * Sends a stored file to the library page from this server's own origin, so
 * the page needs no link to the bucket and access is checked again for every
 * part. Only the types of library/preview-types.ts are sent; the headers keep
 * a browser from treating the bytes as anything else or running them,
 * whatever the file really contains.
 */

import { LibraryError } from "../library/library-errors.js";
import type { LibraryService } from "../library/library-service.js";
import {
  type ByteRange,
  MAX_PREVIEW_BYTES,
  byteRange,
  previewOf,
} from "../library/preview-types.js";
import { storedBody } from "./stored-body.js";

export async function previewResponse(
  library: LibraryService,
  id: string,
  request: Request,
): Promise<Response> {
  // An address without a version, as in an older page, means the current one.
  const version = new URL(request.url).searchParams.get("v") ?? undefined;
  const file = await library.get(id, { version });
  const preview = previewOf(file);
  if (!preview) throw new LibraryError("not_found", "There is no preview of this file");
  const headers = new Headers({
    "content-type": preview.type,
    "content-disposition": "inline",
    "content-security-policy": "default-src 'none'; sandbox",
    "cross-origin-resource-policy": "same-origin",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "accept-ranges": "bytes",
    // An object never changes under its key; the address has the version.
    "cache-control": "private, max-age=86400",
  });
  const range = byteRange(request.headers.get("range"), file.bytes);
  if (range === null) {
    headers.set("content-range", `bytes */${file.bytes}`);
    headers.set("cache-control", "no-store");
    return new Response(null, { status: 416, headers });
  }
  const { body } = await library.read(id, range, file.version);
  // A bucket may ignore the range and send everything, which is a valid answer too.
  if (range === undefined || body.status !== 206) {
    const { stream, length } = await storedBody(body, MAX_PREVIEW_BYTES[preview.family]);
    if (length !== null) headers.set("content-length", String(length));
    return new Response(stream, { headers });
  }
  const part = partSent(body.headers.get("content-range"), range, file.bytes);
  const { stream, length } = await storedBody(body, part.size);
  if (length !== null) headers.set("content-length", String(length));
  headers.set("content-range", part.header);
  return new Response(stream, { status: 206, headers });
}

/** Which part the bucket says it sends: the one asked for, or less when its object is shorter. */
function partSent(
  header: string | null,
  range: ByteRange,
  total: number,
): { header: string; size: number } {
  const said = /^bytes (\d{1,15})-(\d{1,15})\/\d{1,15}$/.exec(header ?? "");
  const end = said ? Number(said[2]) : range.end;
  if (said && Number(said[1]) === range.start && end >= range.start && end <= range.end) {
    return { header: said[0], size: end - range.start + 1 };
  }
  return {
    header: `bytes ${range.start}-${range.end}/${total}`,
    size: range.end - range.start + 1,
  };
}
