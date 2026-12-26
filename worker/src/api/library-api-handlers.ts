/**
 * REST routes of the media library (library/library-service.ts holds the
 * behaviour). Reads need the `library:read` scope and changes
 * `library:write`; making and revoking public links needs `library:share`
 * (accounts/api-key-scopes.ts).
 *
 *   GET  /library                       status, limits, indexing and scan progress
 *   GET  /library/assets                list and search, newest first
 *   GET  /library/assets/{id}           one file
 *   GET  /library/assets/{id}/download  a fresh link to it
 *   GET  /library/assets/{id}/actions   commands that take it as an input
 *   GET  /library/assets/{id}/similar   files like it, and files with the same content
 *   POST /library/search                find files by meaning; needs library:ai, as it is sent to the provider
 *   GET  /library/resolve?ref=          the file a reference names now, and a reference to that version
 *   PATCH /library/assets/{id}          change its name, tags, rating, folder, …
 *   POST /library/assets/edit           the same change to several files
 *   GET  /library/tags                  tags in use
 *   GET, POST /library/folders          list or create folders
 *   PATCH, DELETE /library/folders/{id} rename, move or remove one
 *   GET, POST /library/projects         list or create projects
 *   PATCH, DELETE /library/projects/{id} rename or remove one
 *   GET, POST /library/collections      list or create collections, by hand or with a filter
 *   GET, PATCH, DELETE /library/collections/{id} read, change or remove one
 *   GET, POST /library/shares           list public links or make one
 *   GET, DELETE /library/shares/{id}    read or revoke one
 *   GET  /library/backfill              progress of the last scan for older files
 *   POST /library/backfill              start or continue that scan
 *   POST /library/uploads               announce a file; answers where to send it
 *   GET  /library/uploads/{id}          state of an upload
 *   POST /library/uploads/{id}          a new link for it
 *   POST /library/uploads/{id}/finish   add the file that was sent to the library
 *
 * lineage-api-handlers.ts has the routes about versions, origins and reruns,
 * library-cost-handlers.ts those about costs, trash-api-handlers.ts those about
 * the trash, cleanups and duplicates, library-backup-handlers.ts those about
 * backups, library-ai-handlers.ts those about descriptions by AI models.
 */

import { json } from "../http-responses.js";
import { editTarget } from "../library/library-organiser.js";
import type { LibraryService } from "../library/library-service.js";
import { type ApiCaller, logActivity } from "./account-api-handlers.js";
import { routeAnalyses } from "./analysis-api-handlers.js";
import { ApiError, readJsonObject } from "./api-http.js";
import { routeLibraryAi } from "./library-ai-handlers.js";
import { routeLibraryBackups } from "./library-backup-handlers.js";
import { routeLibraryCosts } from "./library-cost-handlers.js";
import { type RunContext, routeLineage } from "./lineage-api-handlers.js";
import { routeTrash } from "./trash-api-handlers.js";

function allow(request: Request, ...methods: string[]): void {
  if (methods.includes(request.method)) return;
  throw new ApiError(405, "method_not_allowed", "Method not allowed", {
    allow: methods.join(", "),
  });
}

const query = (url: URL): Record<string, string> => Object.fromEntries(url.searchParams);

async function routeFolders(
  { organise }: LibraryService,
  caller: ApiCaller,
  request: Request,
  id: string | undefined,
): Promise<Response> {
  if (!id) {
    allow(request, "GET", "POST");
    if (request.method === "GET") return json(200, await organise.folders());
    const folder = await organise.createFolder(await readJsonObject(request));
    await logActivity(caller, "library.folder_created", folder.id);
    return json(201, folder);
  }
  allow(request, "PATCH", "DELETE");
  if (request.method === "PATCH") {
    const folder = await organise.updateFolder(id, await readJsonObject(request));
    await logActivity(caller, "library.folder_changed", folder.id);
    return json(200, folder);
  }
  const folder = await organise.deleteFolder(id);
  await logActivity(caller, "library.folder_deleted", folder.id);
  return json(200, { deleted: true, folder });
}

async function routeProjects(
  { organise }: LibraryService,
  caller: ApiCaller,
  request: Request,
  id: string | undefined,
): Promise<Response> {
  if (!id) {
    allow(request, "GET", "POST");
    if (request.method === "GET") return json(200, await organise.projects());
    const project = await organise.createProject(await readJsonObject(request));
    await logActivity(caller, "library.project_created", project.id);
    return json(201, project);
  }
  allow(request, "PATCH", "DELETE");
  if (request.method === "PATCH") {
    const project = await organise.renameProject(id, await readJsonObject(request));
    await logActivity(caller, "library.project_changed", project.id);
    return json(200, project);
  }
  const project = await organise.deleteProject(id);
  await logActivity(caller, "library.project_deleted", project.id);
  return json(200, { deleted: true, project });
}

async function routeCollections(
  { organise }: LibraryService,
  caller: ApiCaller,
  request: Request,
  id: string | undefined,
): Promise<Response> {
  if (!id) {
    allow(request, "GET", "POST");
    if (request.method === "GET") return json(200, await organise.collections());
    const collection = await organise.createCollection(await readJsonObject(request));
    await logActivity(caller, "library.collection_created", collection.id);
    return json(201, collection);
  }
  allow(request, "GET", "PATCH", "DELETE");
  if (request.method === "GET") return json(200, await organise.collection(id));
  if (request.method === "PATCH") {
    const collection = await organise.updateCollection(id, await readJsonObject(request));
    await logActivity(caller, "library.collection_changed", collection.id);
    return json(200, collection);
  }
  const collection = await organise.deleteCollection(id);
  await logActivity(caller, "library.collection_deleted", collection.id);
  return json(200, { deleted: true, collection });
}

async function routeShares(
  { sharing }: LibraryService,
  caller: ApiCaller,
  request: Request,
  id: string | undefined,
): Promise<Response> {
  if (!id) {
    allow(request, "GET", "POST");
    if (request.method === "GET") return json(200, await sharing.list());
    const made = await sharing.create(await readJsonObject(request));
    await logActivity(caller, "library.shared", made.share.id);
    return json(201, made);
  }
  allow(request, "GET", "DELETE");
  if (request.method === "GET") return json(200, await sharing.get(id));
  const share = await sharing.revoke(id);
  await logActivity(caller, "library.unshared", share.id);
  return json(200, { revoked: true, share });
}

export async function routeLibrary(
  library: LibraryService,
  caller: ApiCaller,
  request: Request,
  parts: string[],
  url: URL,
  runs: RunContext,
): Promise<Response> {
  const [collection, id, action] = parts;
  const answer =
    (await routeLineage(library, caller, request, parts, query(url), runs)) ??
    (await routeAnalyses(library, caller, request, parts, query(url))) ??
    (await routeLibraryCosts(library, caller, request, parts, query(url))) ??
    (await routeLibraryBackups(library, caller, request, parts, query(url))) ??
    (await routeLibraryAi(library, caller, request, parts)) ??
    (await routeTrash(library, caller, request, parts, query(url)));
  if (answer) return answer;
  if (!collection) {
    allow(request, "GET");
    return json(200, await library.status());
  }
  if (collection === "assets" && parts.length <= 3) {
    if (!id) {
      allow(request, "GET");
      return json(200, await library.list(query(url)));
    }
    if (id === "edit" && !action) {
      allow(request, "POST");
      const answer = await library.organise.editMany(await readJsonObject(request));
      if (answer.changed) await logActivity(caller, "library.edited", editTarget(answer));
      return json(200, answer);
    }
    if (!action) {
      allow(request, "GET", "PATCH");
      if (request.method === "GET") return json(200, await library.get(id, query(url)));
      const asset = await library.organise.edit(id, await readJsonObject(request));
      await logActivity(caller, "library.edited", asset.id);
      return json(200, asset);
    }
    if (action === "download") {
      allow(request, "GET");
      return json(200, await library.download(id, query(url)));
    }
    if (action === "actions") {
      allow(request, "GET");
      return json(200, await library.actions(id, query(url)));
    }
    if (action === "similar") {
      allow(request, "GET");
      return json(200, await library.search.similar(id, query(url)));
    }
  }
  if (collection === "search" && !id) {
    allow(request, "POST");
    return json(200, await library.search.files(await readJsonObject(request), "rest"));
  }
  if (collection === "resolve" && !id) {
    allow(request, "GET");
    return json(200, await library.resolve(query(url)));
  }
  if (collection === "tags" && !id) {
    allow(request, "GET");
    return json(200, await library.organise.tags());
  }
  if (collection === "folders" && !action) {
    return routeFolders(library, caller, request, id);
  }
  if (collection === "projects" && !action) {
    return routeProjects(library, caller, request, id);
  }
  if (collection === "collections" && !action) {
    return routeCollections(library, caller, request, id);
  }
  if (collection === "shares" && !action) {
    return routeShares(library, caller, request, id);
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
