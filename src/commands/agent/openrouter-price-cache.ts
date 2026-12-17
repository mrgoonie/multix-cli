/**
 * OpenRouter's public listings for the price fallback of `multix catalog
 * models` and `catalog show`, cached on disk with the same TTL and stale rules
 * as `multix models --live`: a fresh copy is reused, a failed read falls back
 * to a copy younger than MAX_MODELS_TTL_S (state "stale"), and with none the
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
  mergePartial,
  readOpenRouterPrices,
} from "../../catalog/openrouter-fallback.js";
import { MAX_MODELS_TTL_S, modelsCacheDir, modelsTtlSeconds } from "./model-discovery-cache.js";

const CACHE_SCHEMA = "multix.openrouter-prices/v1";
const CACHE_FILE = "openrouter-prices.json";
/** A copy read while some listings failed is reused for at most this long. */
const PARTIAL_TTL_S = 60 * 60;

export interface OpenRouterPrices {
  listings: readonly LiveListing[];
  source: FallbackSource;
}

interface CacheFile {
  schema: string;
  fetched_at: string;
  listings: LiveListing[];
  /** Set when some listings failed on that read (their models come from the copy before). */
  partial?: string;
}

function readCache(file: string): CacheFile | undefined {
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as Partial<CacheFile>;
    if (
      data.schema !== CACHE_SCHEMA ||
      typeof data.fetched_at !== "string" ||
      Number.isNaN(Date.parse(data.fetched_at)) ||
      !Array.isArray(data.listings)
    ) {
      return undefined;
    }
    const listings = data.listings.filter(
      (l): l is LiveListing =>
        typeof l === "object" &&
        l !== null &&
        l.provider === "openrouter" &&
        clean(l.model) &&
        Array.isArray(l.prices) &&
        l.prices.every((p) => typeof p?.usd === "number" && p.usd > 0 && clean(p.label)),
    );
    return {
      schema: CACHE_SCHEMA,
      fetched_at: data.fetched_at,
      listings,
      ...(typeof data.partial === "string" ? { partial: data.partial } : {}),
    };
  } catch {
    return undefined; // missing or corrupt: treat as no cache
  }
}

/** Text with no control characters (an edited cache must not reach the terminal raw). */
function clean(v: unknown): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
  return typeof v === "string" && v.length > 0 && !/[\u0000-\u001f\u007f-\u009f]/.test(v);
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
  const ttlMs = (cached?.partial ? Math.min(ttlS, PARTIAL_TTL_S) : ttlS) * 1000;
  // A future fetched_at (clock change, edited file) counts as expired, not fresh forever.
  if (cached && age >= 0 && age < ttlMs) {
    return {
      listings: cached.listings,
      source: {
        provider: "openrouter",
        state: "cached",
        fetched_at: cached.fetched_at,
        ...(cached.partial ? { detail: cached.partial } : {}),
      },
    };
  }
  const read = await readOpenRouterPrices(opts.fetchFn ?? fetch, new Date(now()));
  const failed = read.sources.filter((s) => s.state !== "fresh");
  if (failed.length < read.sources.length) {
    const partial = failed.length ? `${failed.length} listing(s) unavailable` : undefined;
    const usable = cached && age >= 0 && age < MAX_MODELS_TTL_S * 1000 ? cached.listings : [];
    const listings = partial ? mergePartial(read.listings, usable) : read.listings;
    try {
      writeCache(file, {
        schema: CACHE_SCHEMA,
        fetched_at: read.fetched_at,
        listings,
        ...(partial ? { partial } : {}),
      });
    } catch {
      // An unwritable cache only costs a refetch next time.
    }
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
  if (cached && age >= 0 && age < MAX_MODELS_TTL_S * 1000) {
    return {
      listings: cached.listings,
      source: { provider: "openrouter", state: "stale", fetched_at: cached.fetched_at, detail },
    };
  }
  return { listings: [], source: { provider: "openrouter", state: "unavailable", detail } };
}

/** The fallback for a catalogue command, or an "off" source when it is turned off. */
export async function openRouterForCatalog(flagOn: boolean): Promise<OpenRouterPrices> {
  if (!flagOn || !openRouterFallbackEnabled()) {
    return { listings: [], source: { provider: "openrouter", state: "off" } };
  }
  return cachedOpenRouterPrices();
}
