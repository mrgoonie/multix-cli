/**
 * WaveSpeedAI discovery: GET /api/v3/models (needs a key; one response, no
 * paging) lists every model with its price and input schema.
 * https://wavespeed.ai/docs/docs-common-api/models. Runtime-neutral.
 */

import { catalogText } from "../../../capabilities/model-discovery.js";
import { WaveSpeedClient } from "../../../providers/wavespeed/client.js";
import { WAVESPEED_ROUTING, validateWaveModelId } from "../../../providers/wavespeed/models.js";
import { positivePrices } from "../../live-listings.js";
import { categoryCapability, excludedCategory, safeModelId } from "../categories.js";
import type { DiscoveryAdapter, ListedModel, SchemaRead } from "../discovery-types.js";
import { normalizeSchema } from "../json-schema.js";
import { at, hasFields, isObject } from "./openapi.js";

const LIST_URL = `${WAVESPEED_ROUTING.defaultUrl}/models`;

/** A listed id `multix wavespeed run` accepts. */
function waveId(value: unknown): string | undefined {
  const id = safeModelId(value);
  try {
    return id ? validateWaveModelId(id) : undefined;
  } catch {
    return undefined;
  }
}

function schemaOf(model: string, apiSchema: unknown): SchemaRead {
  const entries = at(apiSchema, "api_schemas");
  const run = Array.isArray(entries)
    ? entries.find((e) => at(e, "type") === "model_run")
    : undefined;
  if (!run) {
    return {
      source_url: LIST_URL,
      submit_supported: false,
      problem: "WaveSpeedAI publishes no schema for it",
    };
  }
  const input = normalizeSchema(at(run, "request_schema"));
  const matches =
    at(run, "method") === "POST" &&
    String(at(run, "server")).replace(/\/$/, "") === new URL(WAVESPEED_ROUTING.defaultUrl).origin &&
    at(run, "api_path") === `${new URL(WAVESPEED_ROUTING.defaultUrl).pathname}/${model}`;
  const problem = !hasFields(input)
    ? "its schema has no input fields multix can read"
    : matches
      ? undefined
      : "its schema names a submit call multix does not make";
  return {
    source_url: LIST_URL,
    ...(hasFields(input) ? { input } : {}),
    submit_supported: !problem,
    ...(problem ? { problem } : {}),
  };
}

export function wavespeedAdapter(opts: { apiKey?: string; baseUrl?: string }): DiscoveryAdapter {
  const { apiKey } = opts;
  return {
    provider: "wavespeed",
    list_url: LIST_URL,
    docs_url: "https://wavespeed.ai/docs/docs-common-api/models",
    auth: "key",
    ...(apiKey ? {} : { blocked: "the WaveSpeedAI model list needs a WaveSpeedAI API key" }),
    schemas: "in_listing",
    runner: "wavespeed run",
    fills_required_defaults: false,

    async list(ctx) {
      const client = new WaveSpeedClient(apiKey ?? "", opts.baseUrl, ctx.fetch);
      const items = new Map<string, ListedModel>();
      const schemas: Record<string, SchemaRead> = {};
      const excluded: Record<string, number> = {};
      for (const entry of await client.listModels()) {
        if (!isObject(entry)) continue;
        const model = waveId(entry.model_id);
        const category = catalogText(entry.type)?.toLowerCase();
        const reason = model ? excludedCategory(category) : "invalid_id";
        if (reason || !model) {
          const key = reason ?? "invalid_id";
          excluded[key] = (excluded[key] ?? 0) + 1;
          continue;
        }
        const id = `wavespeed:${model}`;
        const name = catalogText(entry.name);
        items.set(id, {
          id,
          provider: "wavespeed",
          model,
          ...(name ? { name } : {}),
          ...(category ? { category } : {}),
          ...categoryCapability(category),
          status: "unknown", // the list states no release status
          // The documentation gives the currency but not what one unit buys.
          listed_prices: positivePrices([["base_price", entry.base_price, null]]),
          schema_url: LIST_URL,
        });
        schemas[id] = schemaOf(model, entry.api_schema);
      }
      return { items: [...items.values()], schemas, requests: 1, excluded };
    },

    async schema() {
      // Schemas come with the listing; one missing there does not exist.
      return {
        source_url: LIST_URL,
        submit_supported: false,
        problem: "WaveSpeedAI publishes no schema for it",
      };
    },
  };
}
