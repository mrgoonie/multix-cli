/**
 * Provider discovery on the server: the CLI's adapters and snapshots
 * (src/catalog/discovery) with ACCOUNTS_KV as the store, shared by
 * multix_model_discovery, /api/v1/model-discovery and /models. Providers are
 * read at most once per DISCOVERY_TTL_MS for the whole server, and callers
 * cannot force a read. Only the operator's optional read keys are used, never
 * an account's saved keys: one account's key must not feed everyone's list.
 */

import { atlasAdapter } from "../../../src/catalog/discovery/adapters/atlas.js";
import { falAdapter } from "../../../src/catalog/discovery/adapters/fal.js";
import { wavespeedAdapter } from "../../../src/catalog/discovery/adapters/wavespeed.js";
import type { DiscoveryDeps } from "../../../src/catalog/discovery/discovery-service.js";
import type { JsonStore } from "../../../src/catalog/discovery/snapshot.js";
import type { WorkerEnv } from "../config.js";

export const DISCOVERY_TTL_MS = 6 * 60 * 60 * 1000;
/** Schemas of models nobody asks about any more leave the store. */
const KEEP_S = 90 * 24 * 60 * 60;
const KV_PREFIX = "discovery:v1:";

export function kvStore(kv: Pick<KVNamespace, "get" | "put">): JsonStore {
  return {
    get: (key) => kv.get(KV_PREFIX + key, "json"),
    put: (key, value) => kv.put(KV_PREFIX + key, JSON.stringify(value), { expirationTtl: KEEP_S }),
  };
}

export function serverDiscovery(
  env: Pick<WorkerEnv, "ACCOUNTS_KV" | "MULTIX_PRICING_FAL_KEY" | "MULTIX_DISCOVERY_WAVESPEED_KEY">,
  fetchFn: typeof fetch,
): DiscoveryDeps | undefined {
  if (!env.ACCOUNTS_KV) return undefined;
  const falKey = env.MULTIX_PRICING_FAL_KEY?.trim();
  const waveKey = env.MULTIX_DISCOVERY_WAVESPEED_KEY?.trim();
  return {
    adapters: [
      falAdapter(falKey ? { apiKey: falKey } : {}),
      atlasAdapter(),
      wavespeedAdapter(waveKey ? { apiKey: waveKey } : {}),
    ],
    store: kvStore(env.ACCOUNTS_KV),
    fetch: fetchFn,
    ttl_ms: DISCOVERY_TTL_MS,
  };
}
