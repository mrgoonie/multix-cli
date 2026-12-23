/**
 * Provider discovery on this machine: the shared adapters and snapshots
 * (src/catalog/discovery) with files as the store and the TTL of `multix
 * models --live`. fal and Atlas Cloud are read without a key; WaveSpeedAI's
 * list needs WAVESPEED_API_KEY. No key is ever written to the cache.
 *
 * Cache: ~/.multix/cache/discovery/<key>.json (MULTIX_CACHE_DIR overrides the
 * cache directory, MULTIX_MODELS_TTL the TTL in seconds).
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Task } from "../../capabilities/capability-types.js";
import { type FetchFn, discoverySupported } from "../../capabilities/model-discovery.js";
import type { CatalogResult } from "../../capabilities/model-views.js";
import { atlasAdapter } from "../../catalog/discovery/adapters/atlas.js";
import { falAdapter } from "../../catalog/discovery/adapters/fal.js";
import { wavespeedAdapter } from "../../catalog/discovery/adapters/wavespeed.js";
import { type DiscoveryDeps, loadListings } from "../../catalog/discovery/discovery-service.js";
import type { DiscoveryAdapter } from "../../catalog/discovery/discovery-types.js";
import { DISCOVERY_TASKS, listingCatalog } from "../../catalog/discovery/live-models.js";
import type { JsonStore } from "../../catalog/discovery/snapshot.js";
import { resolveProviderBaseUrl, resolveRoutedKey } from "../../core/env-loader.js";
import { WAVESPEED_ROUTING } from "../../providers/wavespeed/models.js";
import { modelsCacheDir, modelsTtlSeconds } from "./model-discovery-cache.js";

export function discoveryCacheDir(): string {
  return path.join(path.dirname(modelsCacheDir()), "discovery");
}

/** One JSON file per key, replaced atomically. */
export function fileStore(dir: string = discoveryCacheDir()): JsonStore {
  const file = (key: string) => {
    if (!/^[a-z0-9-]{1,80}$/.test(key)) throw new Error(`Invalid cache key: ${key}`);
    return path.join(dir, `${key}.json`);
  };
  return {
    async get(key) {
      try {
        return JSON.parse(readFileSync(file(key), "utf8"));
      } catch {
        return undefined; // missing or corrupt: no copy
      }
    },
    async put(key, value) {
      const target = file(key);
      mkdirSync(dir, { recursive: true });
      const tmp = `${target}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(value)}\n`);
      renameSync(tmp, target);
    },
  };
}

function wavespeedFromEnv(): DiscoveryAdapter {
  const apiKey = resolveRoutedKey(WAVESPEED_ROUTING);
  if (!apiKey) return wavespeedAdapter({});
  try {
    return wavespeedAdapter({ apiKey, baseUrl: resolveProviderBaseUrl(WAVESPEED_ROUTING) });
  } catch (e) {
    // A refused base URL blocks this provider only.
    return { ...wavespeedAdapter({}), blocked: e instanceof Error ? e.message : String(e) };
  }
}

export interface LocalDiscoveryOptions {
  refresh?: boolean;
  fetchFn?: FetchFn;
  dir?: string;
  now?: () => number;
}

export function localDiscovery(opts: LocalDiscoveryOptions = {}): DiscoveryDeps {
  return {
    adapters: [falAdapter(), atlasAdapter(), wavespeedFromEnv()],
    store: fileStore(opts.dir),
    fetch: opts.fetchFn ?? ((input, init) => globalThis.fetch(input, init)),
    ttl_ms: modelsTtlSeconds() * 1000,
    ...(opts.refresh ? { refresh: true } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  };
}

/** Catalogs for `multix models --live` from the providers its own readers do not cover for `task`. */
export async function discoveredCatalogs(
  task: Task,
  opts: LocalDiscoveryOptions & { provider?: string } = {},
): Promise<CatalogResult[]> {
  if (!DISCOVERY_TASKS.includes(task)) return [];
  const deps = localDiscovery(opts);
  const adapters = deps.adapters.filter(({ provider }) => {
    if (opts.provider && provider !== opts.provider) return false;
    if (provider === "atlas") return task !== "3d"; // read with its prices by atlas-3d-prices.ts
    return !discoverySupported(provider, task);
  });
  return (await loadListings({ ...deps, adapters })).map((l) => listingCatalog(l, task));
}
