/**
 * Sends a stored picture to the library page from this server's own origin,
 * so the page needs no link to the bucket. Only types that cannot run code are
 * shown (library-query.ts); the headers keep a browser from treating the
 * bytes as anything else, whatever the file really contains.
 */

import { LibraryError } from "../library/library-errors.js";
import type { LibraryService } from "../library/library-service.js";
import { previewType } from "../pages/library-query.js";

export async function previewResponse(library: LibraryService, id: string): Promise<Response> {
  const type = previewType(await library.get(id));
  if (!type) throw new LibraryError("not_found", "There is no preview of this file");
  const { asset, body } = await library.read(id);
  return new Response(body.body, {
    headers: {
      "content-type": type,
      "content-length": String(asset.bytes),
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
