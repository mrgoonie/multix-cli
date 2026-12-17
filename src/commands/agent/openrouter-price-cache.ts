/**
 * OpenRouter's public listings for the price fallback of `multix catalog
 * models` and `catalog show`, cached on disk with the TTL of `multix models
 * --live`. Each listing keeps its own read time: a listing that fails keeps
 * its earlier copy while that copy is younger than MAX_MODELS_TTL_S, so it ages
 * out instead of being carried forward as new, and a copy read while some
 * listings failed is reused for an hour at most. With nothing usable the
 * fallback is absent (state "unavailable"). `MULTIX_OPENROUTER_FALLBACK=off`
 * (or `--no-price-fallback`) skips it with no network read.
 *
 * Cache: ~/.multix/cache/models/openrouter-prices.json (MULTIX_CACHE_DIR, MULTIX_MODELS_TTL).
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FetchFn } from "../../capabilities/model-discovery.js";
import type { LiveListing } from "../../catalog/live-listings.js";
import {
  type FallbackSource,
  type PriceBook,
  bookListings,
  oldestRead,
  partialDetail,
  readOpenRouterPrices,
  refreshBook,
} from "../../catalog/openrouter-fallback.js";
import { MAX_MODELS_TTL_S, modelsCacheDir, modelsTtlSeconds } from "./model-discovery-cache.js";

const CACHE_SCHEMA = "multix.openrouter-prices/v2";
const CACHE_FILE = "openrouter-prices.json";
/** A copy read while some listings failed is reused for at most this long. */
const PARTIAL_TTL_S = 60 * 60;
/** After a refresh in which every listing failed, wait this long before asking again. */
const RETRY_AFTER_FAILURE_S = 5 * 60;

export interface OpenRouterPrices {
  listings: readonly LiveListing[];
  source: FallbackSource;
}

interface CacheFile {
  schema: string;
  /** When the copy was last refreshed (some listings may be older: see `book`). */
  fetched_at: string;
  book: PriceBook;
  /** Set when some listings failed on that refresh. */
  partial?: string;
  /** Set when every listing failed on that refresh (the book holds only older copies). */
  failed_all?: boolean;
}

/** Text with no control characters (an edited cache must not reach the terminal raw). */
function clean(v: unknown): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
  return typeof v === "string" && v.length > 0 && !/[\u0000-\u001f\u007f-\u009f]/.test(v);
}

function validListing(l: unknown): l is LiveListing {
  if (typeof l !== "object" || l === null) return false;
  const x = l as LiveListing;
  return (
    x.provider === "openrouter" &&
    clean(x.model) &&
    Array.isArray(x.prices) &&
    x.prices.every(
      (p) =>
        typeof p?.usd === "number" &&
        Number.isFinite(p.usd) &&
        p.usd > 0 &&
        clean(p.label) &&
        (p.unit === null || clean(p.unit)),
    )
  );
}

function readCache(file: string): CacheFile | undefined {
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as Partial<CacheFile>;
    const valid = (t: unknown) => typeof t === "string" && !Number.isNaN(Date.parse(t));
    const bookOk = typeof data.book === "object" && data.book !== null && !Array.isArray(data.book);
    if (data.schema !== CACHE_SCHEMA || !valid(data.fetched_at) || !bookOk) {
      return undefined;
    }
    const book: PriceBook = {};
    for (const [key, copy] of Object.entries(data.book ?? {})) {
      if (!copy || !valid(copy.fetched_at) || !Array.isArray(copy.listings)) continue;
      book[key] = { fetched_at: copy.fetched_at, listings: copy.listings.filter(validListing) };
    }
    return {
      schema: CACHE_SCHEMA,
      fetched_at: data.fetched_at as string,
      book,
      ...(typeof data.partial === "string" && clean(data.partial) ? { partial: data.partial } : {}),
      ...(data.failed_all === true ? { failed_all: true } : {}),
    };
  } catch {
    return undefined; // missing or corrupt: treat as no cache
  }
}

function writeCache(file: string, data: CacheFile): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data)}\n`);
  renameSync(tmp, file);
}

/** True unless MULTIX_OPENROUTER_FALLBACK turns the fallback off. */
export function openRouterFallbackEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.MULTIX_OPENROUTER_FALLBACK?.trim().toLowerCase();
  return !(v === "off" || v === "0" || v === "false" || v === "no");
}

export async function cachedOpenRouterPrices(
  opts: { fetchFn?: FetchFn; dir?: string; now?: () => number; ttlSeconds?: number } = {},
): Promise<OpenRouterPrices> {
  const now = opts.now ?? Date.now;
  const file = path.join(opts.dir ?? modelsCacheDir(), CACHE_FILE);
  const cached = readCache(file);
  const age = cached ? now() - Date.parse(cached.fetched_at) : Number.NaN;
  const ttlS = opts.ttlSeconds ?? modelsTtlSeconds();
  const ttlMs =
    (cached?.failed_all
      ? Math.min(ttlS, RETRY_AFTER_FAILURE_S)
      : cached?.partial
        ? Math.min(ttlS, PARTIAL_TTL_S)
        : ttlS) * 1000;
  // A future fetched_at (clock change, edited file) counts as expired, not fresh forever.
  if (cached?.failed_all && age >= 0 && age < ttlMs) {
    // OpenRouter failed moments ago: answer from the older copies without asking again.
    // Copies keep aging while OpenRouter is down.
    const { book: kept } = refreshBook(
      cached.book,
      {
        fetched_at: new Date(now()).toISOString(),
        parts: Object.keys(cached.book).map((key) => ({ key, ok: false, listings: [] })),
      },
      MAX_MODELS_TTL_S * 1000,
    );
    const oldest = oldestRead(kept);
    return oldest
      ? {
          listings: bookListings(kept),
          source: {
            provider: "openrouter",
            state: "stale",
            fetched_at: oldest,
            ...(cached.partial ? { detail: cached.partial } : {}),
          },
        }
      : {
          listings: [],
          source: {
            provider: "openrouter",
            state: "unavailable",
            ...(cached.partial ? { detail: cached.partial } : {}),
          },
        };
  }
  if (cached && age >= 0 && age < ttlMs) {
    return {
      listings: bookListings(cached.book),
      source: {
        provider: "openrouter",
        state: "cached",
        fetched_at: cached.fetched_at,
        ...(cached.partial ? { detail: cached.partial } : {}),
      },
    };
  }
  const read = await readOpenRouterPrices(opts.fetchFn ?? fetch, new Date(now()));
  const { book, failed, detail } = refreshBook(cached?.book, read, MAX_MODELS_TTL_S * 1000);
  if (failed.length < read.parts.length) {
    const partial = failed.length ? partialDetail(failed, detail) : undefined;
    try {
      writeCache(file, {
        schema: CACHE_SCHEMA,
        fetched_at: read.fetched_at,
        book,
        ...(partial ? { partial } : {}),
      });
    } catch {
      // An unwritable cache only costs a refetch next time.
    }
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
  // Remember the failure for a few minutes so offline runs do not each wait on OpenRouter.
  try {
    writeCache(file, {
      schema: CACHE_SCHEMA,
      fetched_at: read.fetched_at,
      book,
      partial: why,
      failed_all: true,
    });
  } catch {
    // An unwritable cache only costs a retry next time.
  }
  const oldest = oldestRead(book);
  if (oldest) {
    return {
      listings: bookListings(book),
      source: { provider: "openrouter", state: "stale", fetched_at: oldest, detail: why },
    };
  }
  return { listings: [], source: { provider: "openrouter", state: "unavailable", detail: why } };
}

/** The fallback for a catalogue command, or an "off" source when it is turned off. */
export async function openRouterForCatalog(flagOn: boolean): Promise<OpenRouterPrices> {
  if (!flagOn || !openRouterFallbackEnabled()) {
    return { listings: [], source: { provider: "openrouter", state: "off" } };
  }
  return cachedOpenRouterPrices();
}
