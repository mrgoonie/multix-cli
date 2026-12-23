/**
 * REST routes of the trash, its rules, cleanups, duplicates and missing files
 * (library/library-trash.ts). Deleting for good has a scope of its own,
 * `library:purge` (accounts/api-key-scopes.ts).
 *
 *   GET, POST /library/trash              list it, or put files there
 *   POST /library/trash/restore           take files out again
 *   GET  /library/policies                how long files are kept, what counts as a draft
 *   PUT, DELETE /library/policies/{scope} change or reset the rules of a project or the default
 *   POST /library/cleanup                 preview drafts, or move them to the trash
 *   GET  /library/duplicates              files with the same content
 *   GET, POST /library/check              files the bucket no longer has; look for them
 *   POST /library/purge                   preview deleting files of the trash for good, or do it
 */

import { json } from "../http-responses.js";
import type { LibraryService } from "../library/library-service.js";
import { type LibraryTrash, purgedIds, trashTarget } from "../library/library-trash.js";
import { type ApiCaller, logActivity } from "./account-api-handlers.js";
import { ApiError, readJsonObject } from "./api-http.js";

/** The answer to a request about the trash; undefined when the path is not one. */
export async function routeTrash(
  { trash }: LibraryService,
  caller: ApiCaller,
  request: Request,
  parts: string[],
  query: Record<string, string>,
): Promise<Response | undefined> {
  const [first, ...rest] = parts;
  const path = first === "policies" && rest.length === 1 ? "policies/scope" : parts.join("/");
  const route = Object.hasOwn(ROUTES, path) ? ROUTES[path] : undefined;
  if (!route) return undefined;
  const handler = route[request.method];
  if (!handler) {
    throw new ApiError(405, "method_not_allowed", "Method not allowed", {
      allow: Object.keys(route).join(", "),
    });
  }
  return handler({
    trash,
    query,
    scope: rest[0],
    body: () => readJsonObject(request),
    log: (kind, target) => logActivity(caller, kind, target),
  });
}

interface Call {
  trash: LibraryTrash;
  query: Record<string, string>;
  scope: string | undefined;
  body(): Promise<Record<string, unknown>>;
  log(kind: string, target: string): Promise<unknown>;
}

const ROUTES: Record<string, Record<string, (call: Call) => Promise<Response>>> = {
  trash: {
    GET: async ({ trash, query }) => json(200, await trash.list(query)),
    POST: async ({ trash, body, log }) => {
      const answer = await trash.add(await body());
      if (answer.trashed) await log("library.trashed", trashTarget(answer));
      return json(200, answer);
    },
  },
  "trash/restore": {
    POST: async ({ trash, body, log }) => {
      const answer = await trash.restore(await body());
      if (answer.restored) await log("library.restored", trashTarget(answer));
      return json(200, answer);
    },
  },
  policies: {
    GET: async ({ trash }) => json(200, await trash.policies()),
  },
  "policies/scope": {
    PUT: async ({ trash, scope, body, log }) => {
      const policy = await trash.setPolicy(scope, await body());
      await log("library.policy_changed", policy.scope);
      return json(200, policy);
    },
    DELETE: async ({ trash, scope, log }) => {
      const policy = await trash.resetPolicy(scope);
      await log("library.policy_changed", policy.scope);
      return json(200, policy);
    },
  },
  cleanup: {
    POST: async ({ trash, body, log }) => {
      const answer = await trash.cleanup(await body());
      if (answer.trashed) await log("library.cleaned", `${answer.trashed} files`);
      return json(200, answer);
    },
  },
  duplicates: {
    GET: async ({ trash, query }) => json(200, await trash.duplicates(query)),
  },
  check: {
    GET: async ({ trash }) => json(200, await trash.check()),
    POST: async ({ trash, log }) => {
      const run = await trash.startCheck();
      await log("library.checked", run.id);
      return json(202, run);
    },
  },
  purge: {
    POST: async ({ trash, body, log }) => {
      const answer = await trash.purge(await body());
      for (const id of purgedIds(answer)) await log("library.purged", id);
      return json(200, answer);
    },
  },
};
