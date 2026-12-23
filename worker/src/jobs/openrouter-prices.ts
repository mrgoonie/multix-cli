/**
 * OpenRouter's public listings for the price fallback of `multix_model_catalog`
 * and `GET /api/v1/model-catalog` (models and show views). Read with no key
 * and kept in memory for an hour per isolate (ten minutes when some listings
 * failed). Each listing keeps its own read time: one that fails keeps its
 * earlier copy for up to a week and then ages out, never carried forward as
 * new. With nothing usable the fallback is absent (state "unavailable").
 */

import type { FetchFn } from "../../../src/capabilities/model-discovery.js";
import type { LiveListing } from "../../../src/catalog/live-listings.js";
import {
  type FallbackSource,
  type PriceBook,
  bookListings,
  oldestRead,
  partialDetail,
  readOpenRouterPrices,
  refreshBook,
} from "../../../src/catalog/openrouter-fallback.js";

const TTL_MS = 60 * 60 * 1000;
const PARTIAL_TTL_MS = 10 * 60 * 1000;
const MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000;
/** After a refresh in which every listing failed, wait this long before asking again. */
const RETRY_AFTER_FAILURE_MS = 2 * 60 * 1000;

export interface OpenRouterPrices {
  listings: readonly LiveListing[];
  source: FallbackSource;
}

let good:
  | { at: number; fetched_at: string; book: PriceBook; partial?: string; failedAll?: boolean }
  | undefined;
let pending: Promise<OpenRouterPrices> | undefined;

async function refresh(fetchFn: FetchFn, now: number): Promise<OpenRouterPrices> {
  const read = await readOpenRouterPrices(fetchFn, new Date(now));
  const { book, failed, detail } = refreshBook(good?.book, read, MAX_STALE_MS);
  if (failed.length < read.parts.length) {
    const partial = failed.length ? partialDetail(failed, detail) : undefined;
    good = { at: now, fetched_at: read.fetched_at, book, ...(partial ? { partial } : {}) };
    return {
      listings: bookListings(book),
      source: {
        provider: "openrouter",
        state: "fresh",
        fetched_at: read.fetched_at,
        ...(partial ? { detail: partial } : {}),
      },
    };
  }
  const why = partialDetail(failed, detail);
  // Remember the failure briefly so each request does not wait on OpenRouter again.
  good = { at: now, fetched_at: read.fetched_at, book, partial: why, failedAll: true };
  return answerFromFailure(book, why);
}

function answerFromFailure(book: PriceBook, why: string): OpenRouterPrices {
  const oldest = oldestRead(book);
  if (oldest) {
    return {
      listings: bookListings(book),
      source: { provider: "openrouter", state: "stale", fetched_at: oldest, detail: why },
    };
  }
  return { listings: [], source: { provider: "openrouter", state: "unavailable", detail: why } };
}

export async function openRouterPrices(
  fetchFn: FetchFn = fetch,
  now = Date.now(),
): Promise<OpenRouterPrices> {
  const ttl = good?.failedAll ? RETRY_AFTER_FAILURE_MS : good?.partial ? PARTIAL_TTL_MS : TTL_MS;
  if (good?.failedAll && now - good.at >= 0 && now - good.at < ttl) {
    return answerFromFailure(good.book, good.partial ?? "OpenRouter listings unavailable");
  }
  if (good && now - good.at >= 0 && now - good.at < ttl) {
    return {
      listings: bookListings(good.book),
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
