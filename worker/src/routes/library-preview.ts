/**
 * Sends a stored picture to the library page from this server's own origin,
 * so the page needs no link to the bucket. Only types that cannot run code are
 * shown (library-query.ts); the headers keep a browser from treating the
 * bytes as anything else, whatever the file really contains.
 */

import { LibraryError } from "../library/library-errors.js";
import type { LibraryService } from "../library/library-service.js";
import { MAX_PREVIEW_BYTES, previewType } from "../pages/library-query.js";
import { storedBody } from "./stored-body.js";

export async function previewResponse(library: LibraryService, id: string): Promise<Response> {
  const type = previewType(await library.get(id));
  if (!type) throw new LibraryError("not_found", "There is no preview of this file");
  const { stream, length } = await storedBody((await library.read(id)).body, MAX_PREVIEW_BYTES);
  return new Response(stream, {
    headers: {
      "content-type": type,
      ...(length === null ? {} : { "content-length": String(length) }),
      "content-disposition": "inline",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      // An object never changes under its key; the address has the version.
      "cache-control": "private, max-age=86400",
    },
  });
}
