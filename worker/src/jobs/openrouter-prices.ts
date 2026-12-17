/**
 * OpenRouter's public listings for the price fallback of `multix_model_catalog`
 * and `GET /api/v1/model-catalog` (models and show views). Read with no key
 * and kept in memory for an hour per isolate (ten minutes when some listings
 * failed; their models then come from the copy before). A refresh in which
 * every endpoint failed serves the last good copy for up to a week (state
 * "stale"); with none the fallback is absent (state "unavailable"), never guessed.
 */

import type { FetchFn } from "../../../src/capabilities/model-discovery.js";
import type { LiveListing } from "../../../src/catalog/live-listings.js";
import {
  type FallbackSource,
  mergePartial,
  readOpenRouterPrices,
} from "../../../src/catalog/openrouter-fallback.js";

const TTL_MS = 60 * 60 * 1000;
const PARTIAL_TTL_MS = 10 * 60 * 1000;
const MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000;

export interface OpenRouterPrices {
  listings: readonly LiveListing[];
  source: FallbackSource;
}

let good: { at: number; fetched_at: string; listings: LiveListing[]; partial?: string } | undefined;
let pending: Promise<OpenRouterPrices> | undefined;

async function refresh(fetchFn: FetchFn, now: number): Promise<OpenRouterPrices> {
  const read = await readOpenRouterPrices(fetchFn, new Date(now));
  const failed = read.sources.filter((s) => s.state !== "fresh");
  const usable = good && now - good.at < MAX_STALE_MS ? good : undefined;
  if (failed.length < read.sources.length) {
    const partial = failed.length ? `${failed.length} listing(s) unavailable` : undefined;
    const listings = partial ? mergePartial(read.listings, usable?.listings) : read.listings;
    good = { at: now, fetched_at: read.fetched_at, listings, ...(partial ? { partial } : {}) };
    return {
      listings,
      source: {
        provider: "openrouter",
        state: "fresh",
        fetched_at: read.fetched_at,
        ...(partial ? { detail: partial } : {}),
      },
    };
  }
  const detail = failed[0]?.detail ?? "OpenRouter listings unavailable";
  if (usable) {
    return {
      listings: usable.listings,
      source: { provider: "openrouter", state: "stale", fetched_at: usable.fetched_at, detail },
    };
  }
  return { listings: [], source: { provider: "openrouter", state: "unavailable", detail } };
}

export async function openRouterPrices(
  fetchFn: FetchFn = fetch,
  now = Date.now(),
): Promise<OpenRouterPrices> {
  const ttl = good?.partial ? PARTIAL_TTL_MS : TTL_MS;
  if (good && now - good.at >= 0 && now - good.at < ttl) {
    return {
      listings: good.listings,
      source: {
        provider: "openrouter",
        state: "cached",
        fetched_at: good.fetched_at,
        ...(good.partial ? { detail: good.partial } : {}),
      },
    };
  }
  pending ??= refresh(fetchFn, now).finally(() => {
    pending = undefined;
  });
  return pending;
}

/** Drop the in-memory copy (tests). */
export function resetOpenRouterPrices(): void {
  good = undefined;
  pending = undefined;
}
