/**
 * Sends a stored file to the library page from this server's own origin, so
 * the page needs no link to the bucket and access is checked again for every
 * part. Only the types of library/preview-types.ts are sent; the headers keep
 * a browser from treating the bytes as anything else or running them,
 * whatever the file really contains.
 */

import { LibraryError } from "../library/library-errors.js";
import type { LibraryService } from "../library/library-service.js";
import { byteRange, previewOf } from "../library/preview-types.js";

export async function previewResponse(
  library: LibraryService,
  id: string,
  request: Request,
): Promise<Response> {
  const file = await library.get(id);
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
  const { body } = await library.read(id, range);
  // A bucket may ignore the range and send everything, which is a valid answer too.
  const partial = range !== undefined && body.status === 206;
  // A compressed object is unpacked on the way, so its stored length is not the one sent.
  const packed = body.headers.has("content-encoding");
  const length = packed ? null : body.headers.get("content-length");
  if (partial) {
    const { start, end } = range;
    headers.set(
      "content-range",
      body.headers.get("content-range") ?? `bytes ${start}-${end}/${file.bytes}`,
    );
    headers.set("content-length", length ?? String(end - start + 1));
  } else {
    headers.set("content-length", length ?? String(file.bytes));
  }
  return new Response(body.body, { status: partial ? 206 : 200, headers });
}
