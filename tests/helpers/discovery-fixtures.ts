/**
 * Provider catalogue fixtures for the discovery tests: the documented response
 * shapes of fal, Atlas Cloud and WaveSpeedAI served by an in-memory fetch that
 * counts requests and can be told to fail. Any request that is not a plain GET
 * of a list or a schema document throws, so a test cannot submit a job.
 */

import type { JsonStore } from "../../src/catalog/discovery/snapshot.js";

type Json = Record<string, unknown>;

export function memoryStore(): JsonStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async get(key) {
      const text = data.get(key);
      return text === undefined ? undefined : JSON.parse(text);
    },
    async put(key, value) {
      data.set(key, JSON.stringify(value));
    },
  };
}

export const INPUT_SCHEMA: Json = {
  type: "object",
  required: ["prompt"],
  properties: {
    prompt: { type: "string", maxLength: 20, description: "What to draw" },
    steps: { type: "integer", minimum: 1, maximum: 12, default: 4 },
    size: { type: "string", enum: ["1024x1024", "auto"], default: "auto" },
    images: { type: "array", maxItems: 2, items: { type: "string", format: "uri" } },
  },
};

export function falModel(id: string, category: string, extra: Json = {}): Json {
  const { metadata, ...rest } = extra;
  return {
    endpoint_id: id,
    metadata: {
      display_name: `Name of ${id}`,
      category,
      status: "active",
      date: "2026-10-01T00:00:00.000Z",
      updated_at: "2026-10-02T00:00:00.000Z",
      model_url: `https://fal.run/${id}`,
      kind: "inference",
      ...(metadata as Json | undefined),
    },
    retires_at: null,
    replacement: null,
    ...rest,
  };
}

export function falDocument(
  id: string,
  input: Json = INPUT_SCHEMA,
  server = "queue.fal.run",
): Json {
  return {
    openapi: "3.0.4",
    servers: [{ url: `https://${server}` }],
    paths: {
      [`/${id}`]: {
        post: {
          requestBody: {
            content: { "application/json": { schema: { $ref: "#/components/schemas/In" } } },
          },
          responses: { "200": { description: "queued" } },
        },
      },
    },
    components: { schemas: { In: input } },
  };
}

export function atlasModel(
  id: string,
  type: string,
  categories: string[] | null,
  extra: Json = {},
): Json {
  return {
    model: id,
    type,
    displayName: `Name of ${id}`,
    categories,
    price: { actual: { base_price: "0.05", unit: "second" } },
    schema: `https://static.atlascloud.ai/model/schema/${id.replaceAll("/", "-")}.json`,
    ...extra,
  };
}

export function atlasDocument(id: string, kind = "Video", input: Json = INPUT_SCHEMA): Json {
  const properties = { model: { type: "string", enum: [id] }, ...(input.properties as Json) };
  return {
    openapi: "3.0.0",
    servers: [{ url: "https://api.atlascloud.ai" }],
    paths: {
      [`/api/v1/model/generate${kind}`]: {
        post: {
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  ...input,
                  required: ["model", ...(input.required as string[])],
                  properties,
                },
              },
            },
          },
        },
      },
    },
  };
}

export function waveModel(id: string, type: string, input: Json = INPUT_SCHEMA): Json {
  return {
    model_id: id,
    name: id,
    base_price: 0.1,
    description: "text",
    type,
    api_schema: {
      api_schemas: [
        {
          type: "model_run",
          method: "POST",
          server: "https://api.wavespeed.ai",
          api_path: `/api/v3/${id}`,
          request_schema: input,
        },
      ],
    },
  };
}

export interface Catalogue {
  fal: Json[];
  /** Models fal answers for by id but leaves out of its list. */
  falHidden: Json[];
  falDocs: Record<string, Json>;
  falPageSize: number;
  atlas: Json[];
  atlasDocs: Record<string, Json>;
  wave: Json[];
}

export function catalogue(): Catalogue {
  return {
    fal: [
      falModel("acme/paint", "text-to-image"),
      falModel("acme/sing", "text-to-audio"),
      falModel("acme/shape", "image-to-3d"),
      falModel("acme/chat", "llm"),
      falModel("acme/train", "text-to-image", { metadata: { kind: "training" } }),
      falModel("acme/undocumented", "text-to-video"),
    ],
    falHidden: [],
    falDocs: {
      "acme/paint": falDocument("acme/paint"),
      "acme/sing": falDocument("acme/sing"),
      "acme/shape": falDocument("acme/shape", INPUT_SCHEMA, "elsewhere.example.com"),
    },
    falPageSize: 2,
    atlas: [
      atlasModel("acme/clip", "Video", ["text-to-video"]),
      atlasModel("acme/refs", "Video", null),
      atlasModel("acme/writer", "Text", ["llm"]),
      atlasModel("acme/no-schema", "Image", ["text-to-image"], {
        schema: "https://evil.example.com/schema.json",
      }),
    ],
    atlasDocs: {
      "acme/clip": atlasDocument("acme/clip"),
      "acme/refs": atlasDocument("acme/refs"),
    },
    wave: [
      waveModel("acme/wave-image", "text-to-image"),
      waveModel("acme/wave-video", "image-to-video", { type: "object", properties: {} }),
    ],
  };
}

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export interface FixtureFetch {
  fetch: typeof fetch;
  calls: string[];
  headers: Array<Record<string, string>>;
  /** Answer matching requests with this instead: return undefined to let one through. */
  intercept: ((url: URL, call: number) => Response | undefined) | undefined;
}

/** Serve `data` (read on every request, so a test can change it between refreshes). */
export function fixtureFetch(data: Catalogue): FixtureFetch {
  const out: FixtureFetch = {
    calls: [],
    headers: [],
    intercept: undefined,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = init?.method ?? "GET";
      if (method !== "GET") throw new Error(`Discovery must only read, got ${method} ${url}`);
      out.calls.push(url.toString());
      out.headers.push(Object.fromEntries(new Headers(init?.headers)));
      const special = out.intercept?.(url, out.calls.length);
      if (special) return special;
      if (url.host === "api.fal.ai") return falReply(url, data);
      if (url.host === "api.atlascloud.ai") return reply({ code: 200, data: data.atlas });
      if (url.host === "static.atlascloud.ai") {
        const hit = Object.entries(data.atlasDocs).find(([id]) =>
          url.pathname.endsWith(`/${id.replaceAll("/", "-")}.json`),
        );
        return hit ? reply(hit[1]) : reply({}, 404);
      }
      if (url.host === "api.wavespeed.ai")
        return reply({ code: 200, message: "success", data: data.wave });
      throw new Error(`Unexpected request: ${url}`);
    }) as typeof fetch,
  };
  return out;
}

function falReply(url: URL, data: Catalogue): Response {
  const id = url.searchParams.get("endpoint_id");
  if (id) {
    const model = [...data.fal, ...data.falHidden].find((m) => m.endpoint_id === id);
    if (!model) {
      return reply({ error: { type: "not_found", message: "Endpoint(s) not found" } }, 404);
    }
    const doc = url.searchParams.get("expand") ? data.falDocs[id] : undefined;
    return reply({
      models: [{ ...model, ...(doc ? { openapi: doc } : {}) }],
      has_more: false,
      next_cursor: null,
    });
  }
  const category = url.searchParams.get("category");
  const models = category
    ? data.fal.filter((m) => (m.metadata as Json).category === category)
    : data.fal;
  const start = Number(url.searchParams.get("cursor") ?? 0);
  const end = start + data.falPageSize;
  const more = end < models.length;
  return reply({
    models: models.slice(start, end),
    has_more: more,
    next_cursor: more ? String(end) : null,
  });
}

export const tooMany = (retryAfter?: string) =>
  reply({ error: "slow down" }, 429, retryAfter ? { "retry-after": retryAfter } : {});
