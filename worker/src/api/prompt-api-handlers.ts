/**
 * REST routes of the prompt library (prompts/prompt-service.ts).
 *
 *   GET    /prompts        search: q, kind, modality, style, use_case, technique,
 *                          mood, model, tag, platform, limit, offset
 *   POST   /prompts        {recipe, examples?} or {job_id, examples?}
 *   GET    /prompts/{id}   one entry
 *   PATCH  /prompts/{id}   {recipe?, examples?}
 *   DELETE /prompts/{id}   delete it
 *   POST   /prompts/search by meaning; needs library:ai, as it is sent to the provider
 */

import { json } from "../http-responses.js";
import type { JobToolsContext } from "../jobs/job-runner.js";
import type { AccountLibraryStub } from "../library/account-library.js";
import { LibraryError } from "../library/library-errors.js";
import { PROMPT_FILTER_NAMES, PromptService } from "../prompts/prompt-service.js";
import type { ApiCaller } from "./account-api-handlers.js";
import { ApiError, apiError, readJsonObject } from "./api-http.js";

/** A 64 KiB recipe, escaped, and its examples. */
const MAX_PROMPT_BODY_BYTES = 256 * 1024;

export async function routePrompts(
  library: AccountLibraryStub | undefined,
  caller: ApiCaller,
  request: Request,
  parts: string[],
  url: URL,
  jobs: () => JobToolsContext | undefined,
): Promise<Response> {
  if (!library) throw new LibraryError("unavailable", "This server has no prompt library");
  const prompts = new PromptService(library);
  const method = request.method;
  const [id, extra] = parts;
  if (extra) throw new ApiError(404, "not_found", "Not found");

  if (!id) {
    if (method === "GET") {
      const filter: Record<string, string> = {};
      for (const [name, value] of url.searchParams) {
        if (!(PROMPT_FILTER_NAMES as readonly string[]).includes(name)) {
          throw new ApiError(400, "bad_request", `Unknown query parameter: ${name.slice(0, 40)}`);
        }
        filter[name] = value;
      }
      return json(200, await prompts.search(filter));
    }
    if (method === "POST") {
      const body = await readJsonObject(request, MAX_PROMPT_BODY_BYTES);
      if (body.job_id !== undefined && body.recipe !== undefined) {
        throw new ApiError(400, "bad_request", "Give recipe or job_id, not both");
      }
      if (body.job_id === undefined) {
        const { entry, created } = await prompts.create(body);
        return json(created ? 201 : 200, entry);
      }
      if (!caller.scopes.includes("jobs")) {
        return apiError(403, "insufficient_scope", "Saving a job needs the jobs scope too");
      }
      const context = jobs();
      if (!context) throw new LibraryError("unavailable", "This server runs no jobs");
      const { entry, created } = await prompts.saveJob(context, body.job_id, body.examples);
      return json(created ? 201 : 200, entry);
    }
    throw new ApiError(405, "method_not_allowed", "Method not allowed", { allow: "GET, POST" });
  }

  if (id === "search" && method === "POST") {
    return json(200, await prompts.searchByMeaning(await readJsonObject(request), "rest"));
  }
  if (method === "GET") return json(200, await prompts.get(id));
  if (method === "PATCH") {
    return json(
      200,
      await prompts.update(id, await readJsonObject(request, MAX_PROMPT_BODY_BYTES)),
    );
  }
  if (method === "DELETE") return json(200, await prompts.remove(id));
  throw new ApiError(405, "method_not_allowed", "Method not allowed", {
    allow: "GET, PATCH, DELETE",
  });
}
