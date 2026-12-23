/**
 * Atlas Cloud discovery: the public catalogue GET /api/v1/models (one
 * response, no paging, no key) and the OpenAPI document each entry links to on
 * static.atlascloud.ai. https://www.atlascloud.ai/docs/predictions.
 * Runtime-neutral.
 */

import type { Modality } from "../../../capabilities/capability-types.js";
import { catalogText } from "../../../capabilities/model-discovery.js";
import { fetchJson } from "../../../core/fetch-json.js";
import { parseModelSpec } from "../../../providers/atlascloud/model-input.js";
import { positivePrices } from "../../live-listings.js";
import { categoryCapability, excludedCategory, safeModelId } from "../categories.js";
import type { DiscoveryAdapter, ListedModel, SchemaRead } from "../discovery-types.js";
import {
  type Json,
  at,
  hasFields,
  isObject,
  noneIfMissing,
  requestSchema,
  responseSchema,
  servedBy,
} from "./openapi.js";

const LIST_URL = "https://api.atlascloud.ai/api/v1/models";
const API_HOST = "api.atlascloud.ai";
/** The only host schema documents are read from, whatever the listing links to. */
const SCHEMA_HOST = "static.atlascloud.ai";
const TIMEOUT_MS = 30_000;

/** What a model returns when its entry has no category (reference-to-video models today). */
const OUTPUT_OF_TYPE: Readonly<Record<string, Modality>> = {
  Image: "image",
  Video: "video",
  Audio: "audio",
};

function trustedSchemaUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    const ok =
      url.protocol === "https:" &&
      url.host === SCHEMA_HOST &&
      !url.username &&
      !url.password &&
      !url.search;
    return ok ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

const unique = <T>(values: T[]): T[] => [...new Set(values)];

function listedModel(entry: Json): ListedModel | undefined {
  const model = safeModelId(entry.model);
  if (!model) return undefined;
  const categories = (Array.isArray(entry.categories) ? entry.categories : [])
    .map((c) => catalogText(c)?.toLowerCase())
    .filter((c): c is string => !!c);
  const caps = categories.map(categoryCapability);
  const name = catalogText(entry.displayName);
  const outputs = unique(caps.flatMap((c) => c.output_modalities));
  const byType = OUTPUT_OF_TYPE[String(entry.type)];
  const actual = at(entry, "price", "actual");
  const unit = catalogText(at(actual, "unit")) ?? null;
  const schema_url = trustedSchemaUrl(entry.schema);
  return {
    id: `atlas:${model}`,
    provider: "atlas",
    model,
    ...(name ? { name } : {}),
    ...(categories.length ? { category: categories.join(",") } : {}),
    tasks: unique(caps.flatMap((c) => c.tasks)),
    input_modalities: unique(caps.flatMap((c) => c.input_modalities)),
    output_modalities: outputs.length || !byType ? outputs : [byType],
    status: "unknown", // the catalogue states no release status
    listed_prices: positivePrices([["base_price", at(actual, "base_price"), unit]]),
    ...(schema_url ? { schema_url } : {}),
  };
}

export function atlasAdapter(): DiscoveryAdapter {
  return {
    provider: "atlas",
    list_url: LIST_URL,
    docs_url: "https://www.atlascloud.ai/docs/predictions",
    auth: "none",
    schemas: "per_model",
    runner: "atlas run",
    fills_required_defaults: true,

    async list(ctx) {
      const body = await fetchJson<Json>({
        url: LIST_URL,
        fetch: ctx.fetch,
        timeoutMs: TIMEOUT_MS,
        maxBytes: 16 * 1024 * 1024,
      });
      if (!Array.isArray(body?.data)) throw new Error("Atlas Cloud model list has no data list");
      const items = new Map<string, ListedModel>();
      const excluded: Record<string, number> = {};
      for (const entry of body.data) {
        if (!isObject(entry)) continue;
        const listed = listedModel(entry);
        const reason = !listed
          ? "invalid_id"
          : entry.type === "Text"
            ? "text_only"
            : listed.category?.split(",").every(excludedCategory)
              ? "text_only"
              : undefined;
        if (reason) excluded[reason] = (excluded[reason] ?? 0) + 1;
        else if (listed) items.set(listed.id, listed);
      }
      return { items: [...items.values()], requests: 1, excluded };
    },

    async schema(model, ctx): Promise<SchemaRead> {
      const source_url = trustedSchemaUrl(model.schema_url);
      if (!source_url) {
        return {
          source_url: LIST_URL,
          submit_supported: false,
          problem: "Atlas Cloud publishes no schema for it",
        };
      }
      const doc = await fetchJson<Json>({
        url: source_url,
        fetch: ctx.fetch,
        timeoutMs: TIMEOUT_MS,
        maxBytes: 4 * 1024 * 1024,
      }).catch(noneIfMissing);
      if (!doc) {
        return {
          source_url,
          submit_supported: false,
          problem: "the schema document Atlas Cloud links to does not exist",
        };
      }
      // The endpoint in the document is the one `multix atlas run` submits to.
      const endpoint = parseModelSpec(model.model, doc)?.endpoint;
      const path = Object.keys(isObject(doc?.paths) ? doc.paths : {}).find((p) =>
        /\/model\/generate(Image|Video|Audio)$/.test(p),
      );
      const input = path ? requestSchema(doc, path) : undefined;
      // The runner sets the model id itself.
      if (input?.properties) {
        const { model: _model, ...rest } = input.properties;
        input.properties = rest;
        if (input.required) input.required = input.required.filter((r) => r !== "model");
      }
      const output = path ? responseSchema(doc, path, "post") : undefined;
      const problem = !hasFields(input)
        ? "its schema has no input fields multix can read"
        : !endpoint || !servedBy(doc, API_HOST)
          ? "its schema names no submit endpoint multix supports"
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
