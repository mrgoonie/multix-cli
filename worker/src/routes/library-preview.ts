/**
 * Sends a stored file to the library page from this server's own origin, so
 * the page needs no link to the bucket and access is checked again for every
 * part. Only the types of library/preview-types.ts are sent.
 */

import { LibraryError } from "../library/library-errors.js";
import type { LibraryService } from "../library/library-service.js";
import { MAX_PREVIEW_BYTES, previewOf } from "../library/preview-types.js";
import { storedFileResponse } from "./stored-file-response.js";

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
  return storedFileResponse(request, {
    type: preview.type,
    bytes: file.bytes,
    limit: MAX_PREVIEW_BYTES[preview.family],
    disposition: "inline",
    // An object never changes under its key; the address has the version.
    cacheControl: "private, max-age=86400",
    read: async (range) => (await library.read(id, range, file.version)).body,
  });
}
