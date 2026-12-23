/**
 * Data behind the public /models page and /models.json: every model multix
 * knows, with the best price source for each row, in this order:
 * 1. verified rate cards shipped with multix (src/catalog/catalog-build.ts);
 * 2. prices providers publish in their live model listings (cached here);
 * 3. OpenRouter's price for the same model, when neither of the above has one
 *    and exactly one OpenRouter id matches (src/catalog/openrouter-fallback.ts);
 * 4. none: the row links to the provider's own pricing page instead.
 * Provider discovery (src/catalog/discovery) adds the models only its lists
 * know and, for each row, whether the provider lists it and multix can run it.
 * Third-party quotes (src/catalog/feeds) are listed beside these sources, never
 * instead of one: they do not fill in a price, sort or filter a row.
 * A missing price is never shown as $0, and a first-party price is never replaced.
 */

import { COMMAND_CAPABILITIES } from "../../../src/capabilities/command-capabilities.js";
import type { FetchFn } from "../../../src/capabilities/model-discovery.js";
import { MODEL_CAPABILITIES } from "../../../src/capabilities/model-registry.js";
import {
  PROVIDER_INFO,
  buildOfferings,
  withReleaseDates,
} from "../../../src/catalog/catalog-build.js";
import type { RateView } from "../../../src/catalog/catalog-types.js";
import { discoveredRows } from "../../../src/catalog/discovery/discovery-query.js";
import type { ProviderListing } from "../../../src/catalog/discovery/discovery-service.js";
import {
  DISCOVERY_SCHEMA,
  type DiscoveredView,
  type DiscoverySourceView,
} from "../../../src/catalog/discovery/discovery-types.js";
import {
  type CompactQuote,
  FEED_NOTICE,
  type FeedSource,
  compactQuote,
  feedSource,
  quotesByModel,
  quotesForOffering,
} from "../../../src/catalog/feeds/price-feed-query.js";
import type { FeedView } from "../../../src/catalog/feeds/price-feed.js";
import {
  type FalPriceBook,
  type ListedPrice,
  type LiveSnapshot,
  type LiveSource,
  readLiveListings,
} from "../../../src/catalog/live-listings.js";
import {
  type OpenRouterFallback,
  needsFallback,
  openRouterFallback,
  openRouterIndex,
} from "../../../src/catalog/openrouter-fallback.js";

export const MODELS_SCHEMA = "multix.models-page/v1";

/** How long a live snapshot is reused before providers are asked again. */
export const LIVE_TTL_S = 6 * 60 * 60;
const CACHE_KEY = "https://multix.internal/cache/live-prices/v4";

export type RowKind = "verified" | "catalog" | "listed" | "command";

export interface ModelRow {
  id: string;
  kind: RowKind;
  provider: string;
  model: string;
  name?: string;
  family?: string;
  tasks: string[];
  command?: string;
  released_at?: string;
  /** The provider labels the model a preview (inputs, prices and availability may change). */
  preview?: boolean;
  /** Verified multix rate cards (current or the reason they cannot be used). */
  rates: RateView[];
  /** Figures from the provider's live listing, in its units; not verified by multix. */
  listed: ListedPrice[];
  /**
   * OpenRouter's price for the same model, set only when the row has no
   * first-party price (no rate card in force, no price in its own listing).
   * Display only: not the provider's own price, never used for budgets.
   */
  openrouter_fallback?: OpenRouterFallback;
  /** Provider page to check the price on when none is known. */
  price_link?: string;
  /** Third-party prices for the same provider and model id; not verified, credit in `external_feed`. */
  external_quotes?: CompactQuote[];
  /** Present for the providers of `discovery.sources`; the same run states as multix_model_discovery. */
  discovery?: RowDiscovery;
}

/** What the provider's own list says about a row (src/catalog/discovery). */
export type RowDiscovery = Pick<
  DiscoveredView,
  "listed" | "status" | "retires_at" | "replacement" | "category" | "output_modalities" | "run"
>;

export interface ModelsData {
  schema: typeof MODELS_SCHEMA;
  generated_at: string;
  live_fetched_at?: string;
  sources: LiveSource[];
  providers: Record<string, { name: string; homepage: string; pricing_url?: string }>;
  /** How the provider model lists behind the rows' `discovery` were read. */
  discovery: { schema: typeof DISCOVERY_SCHEMA; sources: DiscoverySourceView[] };
  /** Source, state, credit and licence of the rows' `external_quotes`; absent when the feed is off. */
  external_feed?: FeedSource & { notice: string };
  rows: ModelRow[];
}

/** KV keys: the last snapshot (shared by every Cloudflare location) and the fal price book. */
export const SNAPSHOT_KV_KEY = "models:live-snapshot:v2";
export const FAL_BOOK_KV_KEY = "models:fal-price-book:v1";

type SnapshotKv = Pick<KVNamespace, "get" | "put">;

/**
 * The live snapshot, read in this order so providers are asked at most once
 * per LIVE_TTL_S for the whole Worker: this location's Workers cache, then the
 * snapshot in KV, then the providers. The fal price book is kept in KV across
 * refreshes, so each refresh asks fal only for prices that are missing or old
 * (bounded per refresh) instead of every endpoint at once.
 */
export async function liveSnapshot(
  fetchFn: FetchFn,
  falKey?: string,
  kv?: SnapshotKv,
  now: Date = new Date(),
): Promise<LiveSnapshot> {
  const cache =
    typeof caches === "undefined" ? undefined : (caches as unknown as { default: Cache }).default;
  const hit = await cache?.match(CACHE_KEY);
  if (hit) return (await hit.json()) as LiveSnapshot;
  const remember = async (snap: LiveSnapshot) => {
    const ageS = Math.max(0, (now.getTime() - Date.parse(snap.fetched_at)) / 1000);
    const left = Math.max(60, Math.floor(LIVE_TTL_S - ageS));
    await cache?.put(
      CACHE_KEY,
      new Response(JSON.stringify(snap), {
        headers: { "content-type": "application/json", "cache-control": `public, max-age=${left}` },
      }),
    );
  };
  const stored = (await kv?.get(SNAPSHOT_KV_KEY, "json").catch(() => null)) as LiveSnapshot | null;
  if (stored && now.getTime() - Date.parse(stored.fetched_at) < LIVE_TTL_S * 1000) {
    await remember(stored);
    return stored;
  }
  const book = ((await kv?.get(FAL_BOOK_KV_KEY, "json").catch(() => null)) ?? {}) as FalPriceBook;
  const { fal_prices, ...snap } = await readLiveListings(fetchFn, { falKey, falPrices: book, now });
  if (fal_prices) await kv?.put(FAL_BOOK_KV_KEY, JSON.stringify(fal_prices)).catch(() => undefined);
  // A snapshot in which every source failed is not kept: serve the last good one and retry next visit.
  if (!snap.sources.some((s) => s.state === "fresh")) return stored ?? snap;
  await kv?.put(SNAPSHOT_KV_KEY, JSON.stringify(snap)).catch(() => undefined);
  await remember(snap);
  return snap;
}

function priceLink(provider: string): string | undefined {
  const info = PROVIDER_INFO[provider];
  return info?.pricing_url ?? info?.homepage;
}

/** Add what provider discovery says to the rows, and a row for each model only it knows. */
function addDiscovery(rows: ModelRow[], discovered: readonly DiscoveredView[]): ModelRow[] {
  const known = new Map(rows.map((r) => [r.id, r]));
  const added: ModelRow[] = [];
  for (const m of discovered) {
    const discovery: RowDiscovery = {
      listed: m.listed,
      status: m.status,
      ...(m.retires_at ? { retires_at: m.retires_at } : {}),
      ...(m.replacement ? { replacement: m.replacement } : {}),
      ...(m.category ? { category: m.category } : {}),
      output_modalities: m.output_modalities,
      run: m.run,
    };
    const row = known.get(m.id);
    if (row) {
      row.discovery = discovery;
      continue;
    }
    added.push({
      id: m.id,
      kind: "listed",
      provider: m.provider,
      model: m.model,
      ...(m.name ? { name: m.name } : {}),
      tasks: m.tasks,
      ...(m.released_at ? { released_at: m.released_at } : {}),
      rates: [],
      listed: m.listed_prices,
      ...(m.listed_prices.length ? {} : { price_link: priceLink(m.provider) }),
      discovery,
    });
  }
  return added;
}

/** Rows known from elsewhere that a provider's complete list does not contain. */
function markUnlisted(rows: readonly ModelRow[], provided: readonly ProviderListing[]): void {
  const complete = new Map(
    provided
      .filter((l) => l.snapshot && !l.source.partial)
      .map((l) => [l.adapter.provider, new Set(l.snapshot?.unresolved)]),
  );
  for (const r of rows) {
    const unresolved = complete.get(r.provider);
    if (r.discovery || !unresolved || unresolved.has(r.id)) continue;
    r.discovery = {
      listed: false,
      status: "unknown",
      output_modalities: [],
      run: { state: "discovery_only", reasons: ["not in the provider's current model list"] },
    };
  }
}

/** Merge shipped offerings, live and discovered listings and command routes into page rows. */
export function buildModelsData(
  snap: LiveSnapshot | undefined,
  at: Date = new Date(),
  provided: readonly ProviderListing[] = [],
  feed?: FeedView,
): ModelsData {
  const listings = snap?.listings ?? [];
  const live = new Map<string, (typeof listings)[number][]>();
  for (const l of listings) {
    const key = `${l.provider}:${l.model}`;
    live.set(key, [...(live.get(key) ?? []), l]);
  }
  const released = (p: string, m: string) =>
    live.get(`${p}:${m}`)?.find((l) => l.released_at)?.released_at;
  const offerings = withReleaseDates(buildOfferings(at), (p, m) => {
    const r = released(p, m);
    return r ? { released_at: r, released_source: "provider_listing" } : undefined;
  });
  const verified = new Set(MODEL_CAPABILITIES.map((c) => `${c.provider}:${c.model}`));
  const rows: ModelRow[] = offerings.map((o) => {
    const extra = live.get(o.id) ?? [];
    return {
      id: o.id,
      kind: verified.has(o.id) ? "verified" : "catalog",
      provider: o.provider,
      model: o.model,
      ...(o.name ? { name: o.name } : {}),
      ...(o.family ? { family: o.family } : {}),
      tasks: [...new Set([...o.tasks, ...extra.map((l) => l.task)])],
      ...(o.command ? { command: o.command } : {}),
      ...(o.released_at ? { released_at: o.released_at } : {}),
      ...(o.preview ? { preview: true } : {}),
      rates: o.rates,
      listed: extra[0]?.prices ?? [],
      ...(o.price_status === "priced" ? {} : { price_link: priceLink(o.provider) }),
    };
  });
  const seen = new Set(rows.map((r) => r.id));
  for (const [id, ls] of live) {
    if (seen.has(id)) continue;
    const first = ls[0];
    if (!first) continue;
    seen.add(id);
    const name = ls.find((l) => l.name)?.name;
    const prices = ls.find((l) => l.prices.length)?.prices ?? [];
    rows.push({
      id,
      kind: "listed",
      provider: first.provider,
      model: first.model,
      ...(name ? { name } : {}),
      tasks: [...new Set(ls.map((l) => l.task))],
      ...(first.released_at ? { released_at: first.released_at } : {}),
      rates: [],
      listed: prices,
      ...(prices.length ? {} : { price_link: priceLink(first.provider) }),
    });
  }
  // Tasks a provider has rows for without discovery; the rest keep their command row.
  const covered = new Set(rows.flatMap((r) => r.tasks.map((t) => `${r.provider}|${t}`)));
  rows.push(...addDiscovery(rows, discoveredRows(provided, at.getTime())));
  markUnlisted(rows, provided);
  const orIndex = openRouterIndex(listings);
  for (const r of rows) {
    if (!needsFallback(r)) continue;
    const fallback = openRouterFallback(orIndex, r.provider, r.model);
    if (fallback) r.openrouter_fallback = fallback;
  }
  const quotes = feed ? quotesByModel(feed) : undefined;
  if (quotes?.size) {
    for (const r of rows) {
      const found = quotesForOffering(r, quotes);
      if (found.length) r.external_quotes = found.map(compactQuote);
    }
  }
  for (const [command, cap] of Object.entries(COMMAND_CAPABILITIES)) {
    const provider = command.split(" ")[0] ?? command;
    if (!PROVIDER_INFO[provider]) continue;
    for (const task of cap.tasks) {
      if (task === "any" || covered.has(`${provider}|${task}`)) continue;
      covered.add(`${provider}|${task}`);
      rows.push({
        id: `${provider}|${task}|${command}`,
        kind: "command",
        provider,
        model: `multix ${command}`,
        tasks: [task],
        command,
        rates: [],
        listed: [],
        price_link: priceLink(provider),
      });
    }
  }
  const providers: ModelsData["providers"] = {};
  for (const [id, p] of Object.entries(PROVIDER_INFO)) {
    providers[id] = {
      name: p.name,
      homepage: p.homepage,
      ...(p.pricing_url ? { pricing_url: p.pricing_url } : {}),
    };
  }
  return {
    schema: MODELS_SCHEMA,
    generated_at: at.toISOString(),
    ...(snap ? { live_fetched_at: snap.fetched_at } : {}),
    sources: snap?.sources ?? [],
    providers,
    discovery: { schema: DISCOVERY_SCHEMA, sources: provided.map((l) => l.source) },
    ...(feed ? { external_feed: { ...feedSource(feed, at.getTime()), notice: FEED_NOTICE } } : {}),
    rows,
  };
}
