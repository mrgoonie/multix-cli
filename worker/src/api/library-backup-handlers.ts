/**
 * REST routes of library backups (library/library-backups.ts).
 *
 *   POST /library/recovery-key          create the key backups are encrypted with; shown once
 *   GET, POST /library/backups          backups in the bucket, or make one
 *   DELETE /library/backups/{id}
 *   GET  /library/backups/{id}/download links to its encrypted files
 *   GET  /library/backups/{id}/files    links to the media files it is about
 *   POST /library/backups/{id}/upload   links to send its files to this bucket with
 *   GET, POST /library/restores         restores so far, or start one
 *   GET  /library/restores/{id}
 *   GET  /library/restores/{id}/missing restored files that are not in the bucket, with links to send them
 *   POST /library/restores/{id}/check   look for them again
 *
 * Links to send files with are handed out for `library:write` only.
 */

import { json } from "../http-responses.js";
import type { LibraryService } from "../library/library-service.js";
import { type ApiCaller, logActivity } from "./account-api-handlers.js";
import { ApiError, readJsonObject } from "./api-http.js";

const methodNotAllowed = (allow: string) =>
  new ApiError(405, "method_not_allowed", "Method not allowed", { allow });

/** The answer to a request about backups; undefined when the path is not one. */
export async function routeLibraryBackups(
  { backups }: LibraryService,
  caller: ApiCaller,
  request: Request,
  [collection, id, action, ...rest]: string[],
  query: Record<string, string>,
): Promise<Response | undefined> {
  if (rest.length > 0) return undefined;
  const { method } = request;
  const route = [collection, id && ":id", action].filter(Boolean).join("/");
  const log = (kind: string, target: string) => logActivity(caller, `library.${kind}`, target);
  const only = (...methods: string[]) => {
    if (!methods.includes(method)) throw methodNotAllowed(methods.join(", "));
  };
  switch (route) {
    case "recovery-key": {
      only("POST");
      const key = await backups.setRecoveryKey(await readJsonObject(request));
      await log("recovery_key_set", key.key_id);
      return json(201, key);
    }
    case "backups": {
      only("GET", "POST");
      if (method === "GET") return json(200, await backups.list());
      const backup = await backups.create(await readJsonObject(request));
      await log("backup_created", backup.id);
      return json(201, backup);
    }
    case "backups/:id": {
      only("DELETE");
      const deleted = await backups.remove(id);
      await log("backup_deleted", deleted.id);
      return json(200, deleted);
    }
    case "backups/:id/download": {
      only("GET");
      return json(200, await backups.download(id));
    }
    case "backups/:id/files": {
      only("GET");
      return json(200, await backups.files(id, query));
    }
    case "backups/:id/upload": {
      only("POST");
      return json(200, await backups.upload(id, await readJsonObject(request)));
    }
    case "restores": {
      only("GET", "POST");
      if (method === "GET") return json(200, await backups.restores());
      const restore = await backups.restore(await readJsonObject(request));
      if (restore.preview) return json(200, restore);
      await log("restored", restore.backup_id);
      return json(201, restore);
    }
    case "restores/:id": {
      only("GET");
      return json(200, await backups.restored(id));
    }
    case "restores/:id/missing": {
      if (!caller.scopes.includes("library:write")) {
        throw new ApiError(403, "insufficient_scope", "This API key lacks the library:write scope");
      }
      only("GET");
      return json(200, await backups.missing(id, query));
    }
    case "restores/:id/check": {
      only("POST");
      return json(200, await backups.recheck(id));
    }
    default:
      return undefined;
  }
}
