/**
 * OpenRouter's public listings for the price fallback of `multix_model_catalog`
 * and `GET /api/v1/model-catalog` (models and show views). Read with no key
 * and kept in memory for an hour per isolate; a refresh in which every
 * endpoint failed keeps the last good copy (state "stale"), and with none the
 * fallback is simply absent (state "unavailable"), never guessed.
 */

import type { FetchFn } from "../../../src/capabilities/model-discovery.js";
import type { LiveListing } from "../../../src/catalog/live-listings.js";
import {
  type FallbackSource,
  readOpenRouterPrices,
} from "../../../src/catalog/openrouter-fallback.js";

const TTL_MS = 60 * 60 * 1000;

export interface OpenRouterPrices {
  listings: readonly LiveListing[];
  source: FallbackSource;
}

let good: { at: number; fetched_at: string; listings: LiveListing[] } | undefined;
let pending: Promise<OpenRouterPrices> | undefined;

async function refresh(fetchFn: FetchFn, now: number): Promise<OpenRouterPrices> {
  const read = await readOpenRouterPrices(fetchFn, new Date(now));
  const failed = read.sources.filter((s) => s.state !== "fresh");
  if (failed.length < read.sources.length) {
    good = { at: now, fetched_at: read.fetched_at, listings: read.listings };
    return {
      listings: read.listings,
      source: {
        provider: "openrouter",
        state: "fresh",
        fetched_at: read.fetched_at,
        ...(failed.length ? { detail: `${failed.length} listing(s) unavailable` } : {}),
      },
    };
  }
  const detail = failed[0]?.detail ?? "OpenRouter listings unavailable";
  if (good) {
    return {
      listings: good.listings,
      source: { provider: "openrouter", state: "stale", fetched_at: good.fetched_at, detail },
    };
  }
  return { listings: [], source: { provider: "openrouter", state: "unavailable", detail } };
}

export async function openRouterPrices(
  fetchFn: FetchFn = fetch,
  now = Date.now(),
): Promise<OpenRouterPrices> {
  if (good && now - good.at < TTL_MS) {
    return {
      listings: good.listings,
      source: { provider: "openrouter", state: "cached", fetched_at: good.fetched_at },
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
