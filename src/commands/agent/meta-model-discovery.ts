/**
 * Meta media models for `multix models --live`: the keyed GET /v1/models list
 * of Meta Model API, cached like the public catalogs but per key (the cache
 * file carries a short hash of the key, never the key). Only model families
 * multix runs are listed (Muse Image, Muse Video, Muse Voice Transcribe, SAM),
 * mapped to tasks by family, so a new Muse Image or Video version appears
 * here, with the `multix meta` command that runs it, without a multix release.
 * The source is marked `scope: "key"`: a verified model the key omits is
 * reported as not listed for that key, never as removed. With no key, or when
 * the read fails with no usable cache, the source is "unavailable".
 */

import { createHash } from "node:crypto";
import type { DiscoveredModel, Task } from "../../capabilities/capability-types.js";
import { releaseDate } from "../../capabilities/model-discovery.js";
import type { CatalogResult } from "../../capabilities/model-views.js";
import { MetaClient } from "../../providers/meta/client.js";
import { metaApiKey, metaBaseUrlFromEnv } from "../../providers/meta/commands/env.js";
import {
  META_MODELS_URL,
  META_PROVIDER,
  metaCommandFor,
  metaModelTasks,
} from "../../providers/meta/models.js";
import type { MetaModel } from "../../providers/meta/types.js";
import { type DiscoverOptions, cachedCatalog } from "./model-discovery-cache.js";

/** Tasks some Meta model family multix runs serves. */
export const META_DISCOVERY_TASKS: readonly Task[] = [
  "image",
  "image-edit",
  "video",
  "image-to-video",
  "video-edit",
  "transcription",
  "analysis",
];

/** Catalog rows of one task from a /v1/models listing. */
export function metaModelsForTask(models: readonly MetaModel[], task: Task): DiscoveredModel[] {
  const out: DiscoveredModel[] = [];
  for (const m of models) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ids reach terminals
    const id = m.id.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
    if (!id || !(metaModelTasks(id) as readonly string[] | undefined)?.includes(task)) continue;
    const released = releaseDate(m.created);
    out.push({
      provider: META_PROVIDER,
      model: id,
      task,
      ...(released ? { released_at: released, released_source: "provider_listing" as const } : {}),
    });
  }
  return out;
}

export interface MetaDiscoverOptions extends DiscoverOptions {
  /** Key to list with (default META_API_KEY). */
  apiKey?: string;
}

export async function discoverMetaCatalog(
  task: Task,
  opts: MetaDiscoverOptions = {},
): Promise<CatalogResult> {
  if (!META_DISCOVERY_TASKS.includes(task)) {
    return { source: { provider: META_PROVIDER, task, state: "unsupported" }, models: [] };
  }
  const key = opts.apiKey ?? metaApiKey();
  if (!key) {
    return {
      source: {
        provider: META_PROVIDER,
        task,
        state: "unavailable",
        scope: "key",
        url: META_MODELS_URL,
        error: "the Meta model list needs META_API_KEY",
      },
      models: [],
    };
  }
  let baseUrl: string;
  try {
    baseUrl = metaBaseUrlFromEnv();
  } catch (e) {
    return {
      source: {
        provider: META_PROVIDER,
        task,
        state: "unavailable",
        scope: "key",
        url: META_MODELS_URL,
        error: e instanceof Error ? e.message : String(e),
      },
      models: [],
    };
  }
  const result = await cachedCatalog(
    META_PROVIDER,
    task,
    async () => {
      const client = new MetaClient({
        apiKey: key,
        baseUrl,
        ...(opts.fetchFn ? { fetch: opts.fetchFn } : {}),
      });
      const listing = await client.listModels();
      return { url: listing.url, models: metaModelsForTask(listing.models, task) };
    },
    // Scoped by key and base URL (a proxy may list other models), never the key itself.
    {
      ...opts,
      scope: createHash("sha256").update(`${baseUrl}\n${key}`).digest("hex").slice(0, 12),
    },
  );
  return {
    source: { ...result.source, scope: "key" },
    models: result.models.map((m) => {
      const command = metaCommandFor(m.model, task);
      return command ? { ...m, command } : m;
    }),
  };
}
