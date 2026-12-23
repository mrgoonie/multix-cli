/**
 * fal discovery: GET https://api.fal.ai/v1/models (public; a key only raises
 * the rate limit), paged by cursor, and each endpoint's OpenAPI document from
 * the same endpoint with `expand=openapi-3.0`. The list leaves deprecated
 * models out and can miss an active one, so a missing model is asked for by id
 * (HTTP 404: fal does not offer it).
 * https://docs.fal.ai/platform-apis/v1/models. Runtime-neutral.
 */

import { catalogText, releaseDate } from "../../../capabilities/model-discovery.js";
import { HttpError } from "../../../core/errors.js";
import { fetchJson } from "../../../core/fetch-json.js";
import { categoryCapability, excludedCategory, safeModelId } from "../categories.js";
import type {
  AdapterContext,
  DiscoveryAdapter,
  ListedModel,
  SchemaRead,
} from "../discovery-types.js";
import {
  type Json,
  at,
  hasFields,
  isObject,
  noneIfMissing,
  onlyPostPath,
  requestSchema,
  responseSchema,
  servedBy,
} from "./openapi.js";

const LIST_URL = "https://api.fal.ai/v1/models";
/** The queue host `multix fal run` submits to. */
const QUEUE_HOST = "queue.fal.run";
const PAGE_SIZE = 1000;
const MAX_PAGES = 10;
const MAX_BYTES = 16 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
/** Longest Retry-After waited out inside one refresh; a longer one ends it as partial. */
const MAX_WAIT_MS = 5_000;

/** An ISO date that may lie in the future (a planned retirement). */
function isoDate(value: unknown): string | undefined {
  const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function listedModel(entry: Json, now: number): ListedModel | undefined {
  const model = safeModelId(entry.endpoint_id);
  if (!model) return undefined;
  const meta = isObject(entry.metadata) ? entry.metadata : {};
  const category = catalogText(meta.category)?.toLowerCase();
  const status = meta.status;
  const name = catalogText(meta.display_name);
  const released_at = releaseDate(meta.date, now);
  const updated_at = releaseDate(meta.updated_at, now);
  const retires_at = isoDate(entry.retires_at);
  const replacement = safeModelId(entry.replacement);
  return {
    id: `fal:${model}`,
    provider: "fal",
    model,
    ...(name ? { name } : {}),
    ...(category ? { category } : {}),
    ...categoryCapability(category),
    status: status === "active" || status === "deprecated" ? status : "unknown",
    ...(retires_at ? { retires_at } : {}),
    ...(replacement ? { replacement } : {}),
    ...(released_at ? { released_at } : {}),
    ...(updated_at ? { updated_at } : {}),
    listed_prices: [], // the listing states none; prices need fal's keyed pricing endpoint
    schema_url: schemaUrl(model),
  };
}

function outOfScope(entry: unknown, listed: ListedModel): string | undefined {
  return at(entry, "metadata", "kind") === "training"
    ? "training"
    : excludedCategory(listed.category);
}

function schemaUrl(model: string): string {
  return `${LIST_URL}?endpoint_id=${encodeURIComponent(model)}&expand=openapi-3.0`;
}

export function falAdapter(opts: { apiKey?: string } = {}): DiscoveryAdapter {
  const headers: Record<string, string> = opts.apiKey
    ? { authorization: `Key ${opts.apiKey}` }
    : {};
  const readModel = async (url: string, model: string, ctx: AdapterContext): Promise<unknown> => {
    const read = async (withHeaders: Record<string, string>) => {
      const body = await fetchJson<Json>({
        url,
        headers: withHeaders,
        fetch: ctx.fetch,
        timeoutMs: TIMEOUT_MS,
        maxBytes: MAX_BYTES,
      }).catch(noneIfMissing);
      return Array.isArray(body?.models)
        ? body.models.find((m) => at(m, "endpoint_id") === model)
        : undefined;
    };
    const entry = await read(headers);
    // For a model missing from the list, a keyed read can leave out the metadata a public one has.
    return entry && opts.apiKey && !isObject(at(entry, "metadata")) ? read({}) : entry;
  };
  return {
    provider: "fal",
    list_url: LIST_URL,
    docs_url: "https://docs.fal.ai/platform-apis/v1/models",
    auth: "optional_key",
    schemas: "per_model",
    runner: "fal run",
    fills_required_defaults: false,

    async list(ctx) {
      const items = new Map<string, ListedModel>();
      const excluded: Record<string, number> = {};
      const seen = new Set<string>();
      let cursor: string | undefined;
      let requests = 0;
      let waited = false;
      const done = (partial?: string, retry_after_ms?: number) => ({
        items: [...items.values()],
        requests,
        excluded,
        ...(partial ? { partial } : {}),
        ...(retry_after_ms !== undefined ? { retry_after_ms } : {}),
      });
      for (let page = 0; page < MAX_PAGES; ) {
        const url = `${LIST_URL}?limit=${PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
        let body: Json | undefined;
        requests++;
        try {
          body = await fetchJson<Json>({
            url,
            headers,
            fetch: ctx.fetch,
            timeoutMs: TIMEOUT_MS,
            maxBytes: MAX_BYTES,
          });
        } catch (e) {
          const wait = e instanceof HttpError && e.status === 429 ? e.retryAfterMs : undefined;
          if (wait !== undefined && wait <= MAX_WAIT_MS && !waited) {
            waited = true;
            await ctx.sleep(wait);
            continue;
          }
          // Pages already read are still true: keep them, and say the list is incomplete.
          if (items.size === 0) throw e;
          const why = e instanceof HttpError && e.status ? `HTTP ${e.status}` : "a network error";
          return done(`${why} after ${page} page(s)`, wait);
        }
        if (!Array.isArray(body?.models)) throw new Error("fal model list has no models list");
        for (const entry of body.models) {
          if (!isObject(entry)) continue;
          const listed = listedModel(entry, ctx.now());
          const reason = listed ? outOfScope(entry, listed) : "invalid_id";
          if (reason) excluded[reason] = (excluded[reason] ?? 0) + 1;
          else if (listed) items.set(listed.id, listed);
        }
        page++;
        cursor = body.has_more === true ? catalogText(body.next_cursor) : undefined;
        if (body.has_more === true && !cursor)
          return done("the list promised more without a cursor");
        if (!cursor) return done();
        if (seen.has(cursor) || body.models.length === 0) {
          return done("the list repeated a page");
        }
        seen.add(cursor);
      }
      return done(`stopped after ${MAX_PAGES} pages`);
    },

    async lookup(model, ctx) {
      const url = `${LIST_URL}?endpoint_id=${encodeURIComponent(model)}`;
      const entry = await readModel(url, model, ctx);
      const listed = isObject(entry) ? listedModel(entry, ctx.now()) : undefined;
      return listed && !outOfScope(entry, listed) ? listed : null;
    },

    async schema(model, ctx): Promise<SchemaRead> {
      const source_url = schemaUrl(model.model);
      const entry = await readModel(source_url, model.model, ctx);
      const doc = at(entry, "openapi");
      // Some ids are aliases whose document names the original path. The listed id is still
      // the one to call ("Stable identifier used to call the model"), if fal's own URL agrees.
      const path = onlyPostPath(doc);
      if (!path) {
        return { source_url, submit_supported: false, problem: "fal publishes no schema for it" };
      }
      const input = requestSchema(doc, path);
      const output = responseSchema(doc, `${path}/requests/{request_id}`, "get");
      const callable =
        path === `/${model.model}` ||
        String(at(entry, "metadata", "model_url")).toLowerCase() ===
          `https://fal.run/${model.model}`.toLowerCase();
      const problem = !hasFields(input)
        ? "its schema has no input fields multix can read"
        : !servedBy(doc, QUEUE_HOST) || !callable
          ? `its schema does not submit to ${QUEUE_HOST}/${model.model}`
          : undefined;
      return {
        source_url,
        ...(hasFields(input) ? { input } : {}),
        ...(output ? { output } : {}),
        submit_supported: !problem,
        ...(problem ? { problem } : {}),
      };
    },
  };
}
