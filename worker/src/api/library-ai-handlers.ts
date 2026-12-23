/**
 * REST routes for the optional help of an AI model (library/library-ai.ts).
 *
 *   GET, PATCH /library/ai              what is allowed and spent; change it
 *   POST /library/ai/preview            what a job would send and cost
 *   POST /library/ai/jobs               start one
 *   GET  /library/ai/jobs/{id}
 *   POST /library/ai/jobs/{id}/{action} pause, resume, cancel or retry it
 *   DELETE /library/ai/results          take back what models wrote
 *
 * Reads and previews need `library:read`, because nothing is sent. Everything
 * else needs `library:ai`. The settings hold a budget, so a key that may not
 * change budgets (`usage:manage`) cannot change them either.
 */

import { json } from "../http-responses.js";
import { AI_ACTIONS, type AiAction } from "../library/ai-types.js";
import type { LibraryService } from "../library/library-service.js";
import { type ApiCaller, logActivity } from "./account-api-handlers.js";
import { ApiError, readJsonObject } from "./api-http.js";

/** The answer to a request about AI; undefined when the path is not one. */
export async function routeLibraryAi(
  { ai }: LibraryService,
  caller: ApiCaller,
  request: Request,
  [collection, what, id, action, ...rest]: string[],
): Promise<Response | undefined> {
  if (collection !== "ai" || rest.length > 0) return undefined;
  const { method } = request;
  const log = (kind: string, target: string) => logActivity(caller, `library.${kind}`, target);
  const only = (...methods: string[]) => {
    if (methods.includes(method)) return;
    throw new ApiError(405, "method_not_allowed", "Method not allowed", {
      allow: methods.join(", "),
    });
  };
  switch ([what, id && ":id", action].filter(Boolean).join("/")) {
    case "": {
      only("GET", "PATCH");
      if (method === "GET") return json(200, await ai.status());
      if (!caller.scopes.includes("usage:manage")) {
        throw new ApiError(
          403,
          "insufficient_scope",
          "This API key lacks the usage:manage scope, which changing a budget needs",
        );
      }
      const settings = await ai.updateSettings(await readJsonObject(request));
      await log("ai_settings_changed", settings.enabled ? "on" : "off");
      return json(200, settings);
    }
    case "preview": {
      only("POST");
      return json(200, await ai.preview(await readJsonObject(request)));
    }
    case "jobs": {
      only("POST");
      const job = await ai.start(await readJsonObject(request), "rest");
      await log("ai_started", job.id);
      return json(202, job);
    }
    case "jobs/:id": {
      only("GET");
      return json(200, await ai.job(id));
    }
    case "results": {
      only("DELETE");
      const cleared = await ai.clear();
      await log("ai_cleared", `${cleared.files} files`);
      return json(200, cleared);
    }
    default: {
      if (what !== "jobs" || !AI_ACTIONS.includes(action as AiAction)) return undefined;
      only("POST");
      const job = await ai.control(id, action as AiAction);
      await log(`ai_${action}`, job.id);
      return json(200, job);
    }
  }
}
