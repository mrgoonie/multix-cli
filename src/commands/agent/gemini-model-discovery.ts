/**
 * Gemini media models for `multix models --live`: the keyed Models API read
 * through listGeminiMediaModels, cached like the public catalogs but per key
 * (the cache file carries a short hash of the key, never the key), because
 * one key may list models another cannot use. The source is marked
 * `scope: "key"`, so a verified model the key omits is reported as not listed
 * for that key, never as removed. `multix generate` keeps its static Gemini
 * list: a per-key list stays private to `multix models`. With no key, or when
 * the read fails with no usable cache, the source is "unavailable" and
 * verified models stay listed as unknown, not missing.
 */

import { createHash } from "node:crypto";
import type { Task } from "../../capabilities/capability-types.js";
import type { CatalogResult } from "../../capabilities/model-views.js";
import { listGeminiKeys } from "../../providers/gemini/key-pool.js";
import {
  GEMINI_MODELS_URL,
  MEDIA_FAMILIES,
  geminiCommandFor,
  geminiModelsForTask,
  listGeminiMediaModels,
} from "../../providers/gemini/media-models.js";
import { type DiscoverOptions, cachedCatalog } from "./model-discovery-cache.js";

/** Tasks some documented Gemini media family serves. */
export function geminiDiscoveryTasks(): Task[] {
  return [...new Set(MEDIA_FAMILIES.flatMap((f) => f.tasks))];
}

/** Cache scope of a key: 12 hex characters of its SHA-256 (not reversible to the key). */
export function geminiKeyScope(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 12);
}

export interface GeminiDiscoverOptions extends DiscoverOptions {
  /** Where the keys come from (default process variables). */
  keySource?: NodeJS.ProcessEnv;
}

export async function discoverGeminiCatalog(
  task: Task,
  opts: GeminiDiscoverOptions = {},
): Promise<CatalogResult> {
  if (!geminiDiscoveryTasks().includes(task)) {
    return { source: { provider: "gemini", task, state: "unsupported" }, models: [] };
  }
  const key = listGeminiKeys(opts.keySource)[0];
  if (!key) {
    return {
      source: {
        provider: "gemini",
        task,
        state: "unavailable",
        scope: "key",
        url: GEMINI_MODELS_URL,
        error: "the Gemini model list needs GEMINI_API_KEY",
      },
      models: [],
    };
  }
  const result = await cachedCatalog(
    "gemini",
    task,
    async () => {
      const listing = await listGeminiMediaModels(key.value, {
        ...(opts.fetchFn ? { fetch: opts.fetchFn } : {}),
      });
      return {
        url: listing.url,
        models: geminiModelsForTask(listing, task),
        ...(listing.truncated ? { truncated: true } : {}),
      };
    },
    { ...opts, scope: geminiKeyScope(key.value) },
  );
  // Commands are attached after the cache, so a cache written before a
  // command learnt an id still gets it.
  return {
    source: { ...result.source, scope: "key" },
    models: result.models.map((m) => {
      const command = geminiCommandFor(m.model, task);
      return command ? { ...m, command } : m;
    }),
  };
}
