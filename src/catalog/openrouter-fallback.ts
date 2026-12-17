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
  readOpenRouter,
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
  for (const id of candidateIds(provider, model)) {
    const hit = index.get(normalizeModelId(id));
    if (!hit) continue;
    if (hit.ids.size !== 1) return undefined;
    const orId = [...hit.ids][0] as string;
    return { model: orId, prices: hit.prices, url: `https://openrouter.ai/${orId}` };
  }
  return undefined;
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

/** Where the fallback prices came from, for a payload to state next to them. */
export interface FallbackSource {
  provider: "openrouter";
  state: "fresh" | "cached" | "stale" | "unavailable" | "off";
  fetched_at?: string;
  detail?: string;
}

/**
 * Every OpenRouter listing that can carry a price (image, speech, transcription
 * and video), read from OpenRouter's public endpoints with no key. Never throws:
 * a failed endpoint is an "unavailable" source.
 */
export async function readOpenRouterPrices(
  fetchFn: FetchFn,
  now: Date = new Date(),
): Promise<{ fetched_at: string; listings: LiveListing[]; sources: LiveSource[] }> {
  const at = now.toISOString();
  const parts = await Promise.all([readOpenRouter(fetchFn, at), readOpenRouterVideo(fetchFn, at)]);
  return {
    fetched_at: at,
    listings: parts.flatMap((p) => p.listings),
    sources: parts.flatMap((p) => p.sources),
  };
}
