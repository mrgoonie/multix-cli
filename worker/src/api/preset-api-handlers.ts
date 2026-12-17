/**
 * REST routes for the caller's model presets. They use the same store and
 * validation as multix_presets (presets/preset-store.ts).
 *
 *   GET    /model-presets          {default, presets}
 *   PATCH  /model-presets          {"default": "<name>" | null}: set or clear the default
 *   GET    /model-presets/{name}   one preset
 *   PUT    /model-presets/{name}   create or replace: {models, description?, default?}
 *   DELETE /model-presets/{name}   delete it
 */

import { PRESET_SCHEMA } from "../../../src/presets/model-presets.js";
import { json } from "../http-responses.js";
import type { PresetStore } from "../presets/preset-store.js";
import { ApiError, readJsonObject } from "./api-http.js";

function methodNotAllowed(allow: string): never {
  throw new ApiError(405, "method_not_allowed", "Method not allowed", { allow });
}

async function requireExisting(store: PresetStore, name: string): Promise<void> {
  const book = await store.read();
  if (!book.presets.some((p) => p.name === name)) {
    throw new ApiError(404, "not_found", `No preset "${name}"`);
  }
}

export async function routeModelPresets(
  store: PresetStore,
  request: Request,
  parts: string[],
): Promise<Response> {
  const [name, extra] = parts;
  if (extra !== undefined) throw new ApiError(404, "not_found", "Not found");
  const method = request.method;
  if (!name) {
    if (method === "GET") return json(200, { ...(await store.read()), schema: PRESET_SCHEMA });
    if (method === "PATCH") {
      const body = await readJsonObject(request);
      if (!("default" in body) || (body.default !== null && typeof body.default !== "string")) {
        throw new ApiError(
          400,
          "bad_request",
          'Send {"default": "<preset name>"} or {"default": null}',
        );
      }
      if (typeof body.default === "string") await requireExisting(store, body.default);
      const book = await store.setDefault(body.default);
      return json(200, { schema: PRESET_SCHEMA, default: book.default ?? null });
    }
    methodNotAllowed("GET, PATCH");
  }
  if (method === "GET") {
    const book = await store.read();
    const preset = book.presets.find((p) => p.name === name);
    if (!preset) throw new ApiError(404, "not_found", `No preset "${name}"`);
    return json(200, { schema: PRESET_SCHEMA, preset, default: book.default === name });
  }
  if (method === "PUT") {
    const body = await readJsonObject(request);
    if (body.models === undefined) {
      throw new ApiError(
        400,
        "bad_request",
        'models is required, e.g. {"image": ["fal:fal-ai/flux/dev"]}',
      );
    }
    const result = await store.save(name, {
      models: body.models,
      // A replace: a description left out is removed, like a task left out of models.
      description: body.description ?? null,
      ...(body.default !== undefined ? { default: body.default } : {}),
    });
    return json(result.created ? 201 : 200, {
      schema: PRESET_SCHEMA,
      preset: result.preset,
      created: result.created,
      default: result.book.default ?? null,
    });
  }
  if (method === "DELETE") {
    await requireExisting(store, name);
    const book = await store.delete(name);
    return json(200, { schema: PRESET_SCHEMA, deleted: name, default: book.default ?? null });
  }
  methodNotAllowed("GET, PUT, DELETE");
}
