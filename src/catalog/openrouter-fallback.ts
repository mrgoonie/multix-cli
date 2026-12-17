/**
 * OpenRouter as a price fallback for catalogue rows whose own provider price
 * is unknown. Matching is strict, never by display name: a row matches an
 * OpenRouter model only when one of its candidate ids equals an OpenRouter id
 * after normalizing case and a `.0` minor version (`muse-image-2.0` =
 * `muse-image-2`). Candidate ids are the row's own id when it carries a vendor
 * prefix (`google/veo-3.1` on Replicate) and `<vendor>/<model>` for providers
 * whose OpenRouter vendor prefix is known. A key that maps to more than one
 * OpenRouter id is ambiguous and not used; `:free`, `:batch` and other
 * variants are never used.
 *
 * The result is display-only: multix never uses it for budgets or receipts.
 */

import type { FetchFn } from "../capabilities/model-discovery.js";
import type { RateView } from "./catalog-types.js";
import {
  type ListedPrice,
  type LiveListing,
  type LiveSource,
  OPENROUTER_LISTING_TASKS,
  readOpenRouterTask,
  sharedFetch,
} from "./live-listings.js";
import { readOpenRouterVideo } from "./openrouter-video-listing.js";

/** OpenRouter vendor prefixes for multix providers that sell their own models. */
export const OPENROUTER_VENDORS: Readonly<Record<string, readonly string[]>> = {
  gemini: ["google"],
  openai: ["openai"],
  elevenlabs: ["elevenlabs"],
  fish: ["fish-audio"],
  minimax: ["minimax"],
  byteplus: ["bytedance", "bytedance-seed"],
  runway: ["runway"],
  heygen: ["heygen"],
  meta: ["meta"],
};

/** Vendor segments some providers use in ids that OpenRouter spells differently. */
const VENDOR_ALIASES: Readonly<Record<string, string>> = {
  gemini: "google",
  fish: "fish-audio",
};

export interface OpenRouterFallback {
  /** The OpenRouter model id whose price is shown. */
  model: string;
  /** Figures from OpenRouter's listing, in its units. */
  prices: ListedPrice[];
  /** OpenRouter's page for the model. */
  url: string;
}

/** Lowercase, and `2.0` → `2` where `.0` ends a version number. */
export function normalizeModelId(id: string): string {
  return id.toLowerCase().replace(/(\d+)\.0(?=$|[^\d.])/g, "$1");
}

/** Ids that may name this provider's model on OpenRouter, most specific first. */
export function candidateIds(provider: string, model: string): string[] {
  const out: string[] = [];
  const slash = model.indexOf("/");
  if (slash > 0) {
    const vendor = model.slice(0, slash).toLowerCase();
    out.push(`${VENDOR_ALIASES[vendor] ?? vendor}${model.slice(slash)}`);
  }
  for (const vendor of OPENROUTER_VENDORS[provider] ?? []) out.push(`${vendor}/${model}`);
  return [...new Set(out)];
}

export type OpenRouterIndex = Map<string, { ids: Set<string>; prices: ListedPrice[] }>;

/** Index priced OpenRouter listings by normalized id (variants left out). */
export function openRouterIndex(listings: readonly LiveListing[]): OpenRouterIndex {
  const index: OpenRouterIndex = new Map();
  for (const l of listings) {
    if (l.provider !== "openrouter" || l.model.includes(":") || !l.prices.length) continue;
    const key = normalizeModelId(l.model);
    const hit = index.get(key);
    if (hit) hit.ids.add(l.model);
    else index.set(key, { ids: new Set([l.model]), prices: l.prices });
  }
  return index;
}

/** OpenRouter's price for this row's model, or undefined when no single model matches. */
export function openRouterFallback(
  index: OpenRouterIndex,
  provider: string,
  model: string,
): OpenRouterFallback | undefined {
  if (provider === "openrouter") return undefined;
  // Every candidate is looked up: two candidates that name different OpenRouter
  // models (bytedance/x and bytedance-seed/x) are as ambiguous as one that does.
  const ids = new Set<string>();
  let prices: ListedPrice[] = [];
  for (const id of candidateIds(provider, model)) {
    const hit = index.get(normalizeModelId(id));
    if (!hit) continue;
    for (const orId of hit.ids) ids.add(orId);
    prices = hit.prices;
  }
  if (ids.size !== 1) return undefined;
  const orId = [...ids][0] as string;
  return { model: orId, prices, url: `https://openrouter.ai/${orId}` };
}

/** Rows whose own price is unknown: no rate in force (and, for listing rows, no listed price). */
export function needsFallback(row: {
  rates: readonly Pick<RateView, "status">[];
  listed?: readonly unknown[];
}): boolean {
  return !row.rates.some((r) => r.status === "current") && !row.listed?.length;
}

/** The rows with `openrouter_fallback` set where their own price is unknown and one OpenRouter model matches. */
export function withOpenRouterFallback<
  T extends { provider: string; model: string; rates: readonly Pick<RateView, "status">[] },
>(
  rows: readonly T[],
  index: OpenRouterIndex,
): Array<T & { openrouter_fallback?: OpenRouterFallback }> {
  return rows.map((r) => {
    if (!needsFallback(r)) return r;
    const fallback = openRouterFallback(index, r.provider, r.model);
    return fallback ? { ...r, openrouter_fallback: fallback } : r;
  });
}

/** Longest wait for one OpenRouter listing read by the fallback (the reads run in parallel). */
export const FALLBACK_TIMEOUT_MS = 5_000;

/** The last good copy of each OpenRouter listing, by listing (a task, or "video"). */
export type PriceBook = Record<string, { fetched_at: string; listings: LiveListing[] }>;

/** One read of every OpenRouter listing, by listing. */
export interface PriceRead {
  fetched_at: string;
  parts: Array<{ key: string; ok: boolean; listings: LiveListing[]; detail?: string }>;
}

/**
 * The book after a read: listings read now replace their copy; a listing that
 * failed keeps its earlier copy, with that copy's own read time, while it is
 * younger than `maxAgeMs`, so a listing that keeps failing ages out instead
 * of being carried forward as new.
 */
export function refreshBook(
  previous: PriceBook | undefined,
  read: PriceRead,
  maxAgeMs: number,
): { book: PriceBook; failed: string[]; detail?: string } {
  const now = Date.parse(read.fetched_at);
  const book: PriceBook = {};
  const failed: string[] = [];
  let detail: string | undefined;
  for (const p of read.parts) {
    if (p.ok) {
      book[p.key] = { fetched_at: read.fetched_at, listings: p.listings };
      continue;
    }
    failed.push(p.key);
    detail ??= p.detail;
    const old = previous?.[p.key];
    const age = old ? now - Date.parse(old.fetched_at) : Number.NaN;
    if (old && age >= 0 && age < maxAgeMs) book[p.key] = old;
  }
  return { book, failed, ...(detail ? { detail } : {}) };
}

export function bookListings(book: PriceBook): LiveListing[] {
  return Object.values(book).flatMap((c) => c.listings);
}

/** Read time of the oldest copy in the book (what a "stale" answer is as old as). */
export function oldestRead(book: PriceBook): string | undefined {
  return Object.values(book)
    .map((c) => c.fetched_at)
    .sort()[0];
}

/** Text for a read in which some listings failed. */
export function partialDetail(failed: readonly string[], detail?: string): string {
  return `OpenRouter listing(s) unavailable: ${failed.join(", ")}${detail ? ` (${detail})` : ""}`;
}

/** Where the fallback prices came from, for a payload to state next to them. */
export interface FallbackSource {
  provider: "openrouter";
  state: "fresh" | "cached" | "stale" | "unavailable" | "off";
  fetched_at?: string;
  detail?: string;
}

/**
 * Every OpenRouter listing that can carry a price (image, speech, transcription
 * and video), read from OpenRouter's public endpoints with no key, in parallel.
 * Never throws: a failed listing is a part with `ok: false`.
 */
export async function readOpenRouterPrices(
  fetchFn: FetchFn,
  now: Date = new Date(),
): Promise<PriceRead> {
  const at = now.toISOString();
  // A display-only fallback must not hold a catalogue answer for long.
  const quick: FetchFn = (input, init) => {
    const limit = AbortSignal.timeout(FALLBACK_TIMEOUT_MS);
    // AbortSignal.any needs Node 20.3+; without it the short limit alone applies.
    const any = (AbortSignal as { any?: (s: AbortSignal[]) => AbortSignal }).any;
    const signal = init?.signal && any ? any([init.signal, limit]) : limit;
    return fetchFn(input, { ...init, signal });
  };
  const shared = sharedFetch(quick);
  const part = (key: string, r: { listings: LiveListing[]; sources: LiveSource[] }) => {
    const bad = r.sources.find((s) => s.state !== "fresh");
    return {
      key,
      ok: !bad,
      listings: r.listings,
      ...(bad?.detail ? { detail: bad.detail } : {}),
    };
  };
  const parts = await Promise.all([
    ...OPENROUTER_LISTING_TASKS.map(async (task) =>
      part(task, await readOpenRouterTask(shared, task, at)),
    ),
    readOpenRouterVideo(quick, at).then((r) => part("video", r)),
  ]);
  return { fetched_at: at, parts };
}
