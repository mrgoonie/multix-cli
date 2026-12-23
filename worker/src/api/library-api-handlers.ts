/**
 * REST routes of the media library (library/library-service.ts holds the
 * behaviour). Reads need the `library:read` scope and changes
 * `library:write` (accounts/api-key-scopes.ts).
 *
 *   GET  /library                       status, limits, indexing and scan progress
 *   GET  /library/assets                list and search, newest first
 *   GET  /library/assets/{id}           one file
 *   GET  /library/assets/{id}/download  a fresh link to it
 *   GET  /library/backfill              progress of the last scan for older files
 *   POST /library/backfill              start or continue that scan
 *   POST /library/uploads               announce a file; answers where to send it
 *   GET  /library/uploads/{id}          state of an upload
 *   POST /library/uploads/{id}          a new link for it
 *   POST /library/uploads/{id}/finish   add the file that was sent to the library
 */

import { json } from "../http-responses.js";
import type { LibraryService } from "../library/library-service.js";
import { type ApiCaller, logActivity } from "./account-api-handlers.js";
import { ApiError, readJsonObject } from "./api-http.js";

function allow(request: Request, ...methods: string[]): void {
  if (methods.includes(request.method)) return;
  throw new ApiError(405, "method_not_allowed", "Method not allowed", {
    allow: methods.join(", "),
  });
}

const query = (url: URL): Record<string, string> => Object.fromEntries(url.searchParams);

export async function routeLibrary(
  library: LibraryService,
  caller: ApiCaller,
  request: Request,
  parts: string[],
  url: URL,
): Promise<Response> {
  const [collection, id, action] = parts;
  if (!collection) {
    allow(request, "GET");
    return json(200, await library.status());
  }
  if (collection === "assets" && parts.length <= 3) {
    if (!id) {
      allow(request, "GET");
      return json(200, await library.list(query(url)));
    }
    if (!action) {
      allow(request, "GET");
      return json(200, await library.get(id));
    }
    if (action === "download") {
      allow(request, "GET");
      return json(200, await library.download(id, query(url)));
    }
  }
  if (collection === "uploads" && parts.length <= 3) {
    if (!id) {
      allow(request, "POST");
      const upload = await library.createUpload(await readJsonObject(request));
      return json(upload.asset ? 200 : 201, upload);
    }
    if (!action) {
      allow(request, "GET", "POST");
      const read = request.method === "GET";
      return json(200, await (read ? library.upload(id) : library.renewUpload(id)));
    }
    if (action === "finish") {
      allow(request, "POST");
      const asset = await library.finishUpload(id);
      await logActivity(caller, "library.uploaded", asset.id);
      return json(200, asset);
    }
  }
  if (collection === "backfill" && !id) {
    allow(request, "GET", "POST");
    if (request.method === "GET") return json(200, await library.backfill());
    const run = await library.startBackfill(await readJsonObject(request));
    await logActivity(caller, "library.backfill", run.id);
    return json(202, run);
  }
  throw new ApiError(404, "not_found", "Not found");
}
