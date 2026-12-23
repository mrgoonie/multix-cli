/**
 * Views of the third-party price feed, shared by `multix catalog quotes`, the
 * MCP tool multix_model_catalog and GET /api/v1/model-catalog:
 *
 * - quotes: feed quotes, filtered. With one exact feed model and a duration or
 *   image count, the ones that state that exact configuration are ranked by
 *   price; every other one says why it is not.
 * - quote_changes: what changed between reads, with the page to check.
 *
 * Quotes stay apart from multix's rate cards and from provider listings, and
 * carry the feed's credit and source everywhere. Display only. Runtime-neutral.
 */

import { type Task, isTask } from "../../capabilities/capability-types.js";
import { ValidationError } from "../../core/errors.js";
import type { Offering, RateView } from "../catalog-types.js";
import type { SnapshotChange } from "../discovery/snapshot.js";
import { type ExternalQuote, type FeedKind, modeParts, modeTasks } from "./price-feed-quote.js";
import {
  FEED_ATTRIBUTION,
  FEED_OLD_DAYS,
  type FeedView,
  PRICE_FEED_SCHEMA,
  type PriceFeedDeps,
  loadPriceFeed,
} from "./price-feed.js";

export const FEED_VIEWS = ["quotes", "quote_changes"] as const;
export type FeedViewName = (typeof FEED_VIEWS)[number];
export const isFeedView = (v: string): v is FeedViewName =>
  (FEED_VIEWS as readonly string[]).includes(v);
export const FEED_KINDS = ["video", "image"] as const;
export const QUOTES_DEFAULT_LIMIT = 50;
export const QUOTES_MAX_LIMIT = 100;
/** A quote whose page was last confirmed longer ago than this is not ranked. */
export const QUOTE_OLD_DAYS = 30;
/** A price move of this share or more is worth checking on the provider's page. */
const MATERIAL_CHANGE = 0.05;
const DAY_MS = 24 * 60 * 60 * 1000;

export const FEED_NOTICE =
  "Third-party prices, not verified by multix and not used for budgets, estimates, receipts, compare or recommend. A quote does not mean that multix can run the model.";

export interface FeedQuery {
  view: FeedViewName;
  provider?: string;
  /** Text in the model, feed model, provider or model id. */
  query?: string;
  kind?: string;
  task?: string;
  /** The feed's exact model id (`feed_model`). */
  feed_model?: string;
  /** A feed mode; "generate" and "edit" also match a price for "generate + edit". */
  mode?: string;
  resolution?: string;
  audio?: boolean;
  quality?: string;
  duration_s?: number;
  images?: number;
  since?: string;
  limit?: number;
  offset?: number;
}

export interface FeedSource {
  state: FeedView["state"];
  source_url: string;
  source_kind: "external_feed";
  attribution: typeof FEED_ATTRIBUTION;
  /** When multix last read it successfully; changes daily even when prices do not. */
  fetched_at?: string;
  revision?: string;
  /** The feed's own "last updated" date, per file. */
  feed_updated?: { video?: string; image?: string };
  /** The feed's own date is more than FEED_OLD_DAYS old, although multix read it. */
  feed_is_old?: true;
  quotes: number;
  excluded?: Record<string, number>;
  error?: string;
  retry_at?: string;
}

export function feedSource(view: FeedView, now: number): FeedSource {
  const s = view.snapshot;
  const video = s?.meta?.updated_video;
  const image = s?.meta?.updated_image;
  const dates = [video, image].filter((d): d is string => d !== undefined);
  const old = dates.some((d) => now - Date.parse(d) > FEED_OLD_DAYS * DAY_MS);
  return {
    state: view.state,
    source_url: FEED_ATTRIBUTION.url,
    source_kind: "external_feed",
    attribution: FEED_ATTRIBUTION,
    ...(s ? { fetched_at: s.fetched_at, revision: s.revision } : {}),
    ...(dates.length
      ? { feed_updated: { ...(video ? { video } : {}), ...(image ? { image } : {}) } }
      : {}),
    ...(old ? { feed_is_old: true as const } : {}),
    quotes: s?.items.length ?? 0,
    ...(s?.excluded ? { excluded: s.excluded } : {}),
    ...(view.error ? { error: view.error } : {}),
    ...(view.retry_at ? { retry_at: view.retry_at } : {}),
  };
}

export interface QuoteResult extends ExternalQuote {
  /** Price of the request (seconds or images), when one was given and the quote states its unit. */
  total_usd?: number | null;
  price_rank?: number;
  /** Why the quote is not ranked for the request. */
  reasons?: string[];
}

/** Why a quote cannot be ranked for the exact configuration asked for; empty when it can (its mode aside). */
function unrankedReasons(q: ExternalQuote, req: FeedQuery, now: number): string[] {
  const out: string[] = [];
  if (q.gone) out.push("the provider no longer sells it");
  if (q.price.status === "unknown") {
    out.push("no USD price without a currency rate or a unit the source does not state");
  }
  if (q.price.status === "converted") {
    out.push("the USD figure is the feed's own conversion, not the provider's wording");
  }
  if (q.price.status === "starting") out.push("a starting price: other configurations cost more");
  if (q.ambiguous) out.push("the feed lists several prices for this configuration");
  if (q.variant) out.push(`another tier or route: ${q.variant}`);
  if (now - Date.parse(q.evidence_date) > QUOTE_OLD_DAYS * DAY_MS) {
    out.push(`last confirmed ${q.evidence_date}`);
  }
  if (q.promo && q.promo_until && Date.parse(q.promo_until) + DAY_MS < now) {
    out.push(`the promotion ended ${q.promo_until}`);
  }
  out.push(...resolutionReasons(q, req.resolution), ...qualityReasons(q, req.quality));
  if (q.kind === "video") {
    if (q.config.audio === undefined) out.push("the source does not state audio");
    else if (req.audio === undefined) out.push(`pin audio ${q.config.audio ? "on" : "off"}`);
    else if (q.config.audio !== req.audio) {
      out.push(`for audio ${q.config.audio ? "on" : "off"}`);
    }
  }
  return out;
}

function resolutionReasons({ config }: ExternalQuote, want?: string): string[] {
  if (config.any_resolution) return [];
  if (!config.resolution) return ["the source does not state a resolution"];
  if (!want) return [`pin resolution ${config.resolution}`];
  return config.resolution.split("/").includes(want.toLowerCase())
    ? []
    : [`for resolution ${config.resolution}`];
}

function qualityReasons({ config }: ExternalQuote, want?: string): string[] {
  if (config.quality === want?.toLowerCase()) return [];
  if (!config.quality) return ["the source does not state a quality tier"];
  return [want ? `for quality ${config.quality}` : `pin quality ${config.quality}`];
}

/** Whether a mode covers another: one price for "generate + edit" is the price of either. */
function coversMode(mode: string, want: string): boolean {
  const parts = modeParts(mode.toLowerCase());
  return modeParts(want.trim().toLowerCase()).every((p) => parts.includes(p));
}

/**
 * Whether the quotes found price more than one kind of work (generating
 * against editing) and the request does not say which: neither a mode nor a
 * task that only one of them serves.
 */
function modeOpen(quotes: readonly ExternalQuote[], req: FeedQuery): boolean {
  if (req.mode) return false;
  const modes = quotes.flatMap((q) =>
    req.task
      ? modeParts(q.mode).filter((p) => modeTasks(q.kind, p).includes(req.task as Task))
      : [q.mode],
  );
  return new Set(modes).size > 1;
}

function matches(q: ExternalQuote, req: FeedQuery, task?: Task): boolean {
  const provider = req.provider?.toLowerCase();
  const needle = req.query?.trim().toLowerCase();
  return (
    (!provider || q.multix_provider === provider || q.provider.toLowerCase() === provider) &&
    (!req.kind || q.kind === req.kind) &&
    (!task || q.tasks.includes(task)) &&
    (!req.feed_model || q.feed_model === req.feed_model) &&
    (!req.mode || coversMode(q.mode, req.mode)) &&
    (!needle ||
      [q.model, q.feed_model, q.provider, q.model_id].some((s) =>
        s?.toLowerCase().includes(needle),
      ))
  );
}

/** Quotes of one feed model for one request, cheapest exact match first. */
function ranked(quotes: ExternalQuote[], req: FeedQuery, now: number): QuoteResult[] {
  const units = (kind: FeedKind) => (kind === "video" ? req.duration_s : (req.images ?? 1));
  const open = modeOpen(quotes, req);
  const rows = quotes.map((q): QuoteResult => {
    const reasons = unrankedReasons(q, req, now);
    if (open) reasons.push(`pin mode ${q.mode}`);
    const n = units(q.kind);
    if (n === undefined) reasons.push("give a duration in seconds");
    const usd = q.price.status === "stated" && n !== undefined ? q.price.usd : null;
    return {
      ...q,
      total_usd: usd === null ? null : Math.round(usd * (n as number) * 1e6) / 1e6,
      ...(reasons.length ? { reasons } : {}),
    };
  });
  const totals = [
    ...new Set(rows.filter((r) => !r.reasons).map((r) => r.total_usd as number)),
  ].sort((a, b) => a - b);
  for (const r of rows) if (!r.reasons) r.price_rank = totals.indexOf(r.total_usd as number) + 1;
  return rows.sort(
    (a, b) =>
      (a.price_rank ?? Number.POSITIVE_INFINITY) - (b.price_rank ?? Number.POSITIVE_INFINITY) ||
      (a.reasons?.length ?? 0) - (b.reasons?.length ?? 0) ||
      (a.id < b.id ? -1 : 1),
  );
}

export interface QuoteChange {
  id: string;
  kind: "added" | "removed" | "price_increase" | "price_decrease" | "changed";
  at: string;
  revision: string;
  provider?: string;
  model?: string;
  from_usd?: number | null;
  to_usd?: number | null;
  change_pct?: number;
  original?: { from: unknown; to: unknown };
  fields?: SnapshotChange["fields"];
  evidence_url?: string;
  /**
   * Large enough to check on the provider's page. A rate card changes only
   * after a person reads that page and edits it; nothing is promoted from here.
   */
  check_official: boolean;
}

const usdOf = (price: unknown): number | null => {
  const usd = (price as ExternalQuote["price"] | null | undefined)?.usd;
  return typeof usd === "number" ? usd : null;
};

export function quoteChange(
  c: SnapshotChange,
  current: ReadonlyMap<string, ExternalQuote>,
): QuoteChange {
  const quote = current.get(c.id) ?? (c.item as ExternalQuote | undefined);
  const price = c.fields?.find((f) => f.field === "price");
  const original = c.fields?.find((f) => f.field === "original");
  const from = price ? usdOf(price.from) : c.kind === "removed" ? usdOf(quote?.price) : undefined;
  const to = price ? usdOf(price.to) : c.kind === "added" ? usdOf(quote?.price) : undefined;
  const moved = price && typeof from === "number" && typeof to === "number" && from !== to;
  const kind = moved ? (to > from ? "price_increase" : "price_decrease") : c.kind;
  const share = moved ? (to - from) / from : 0;
  return {
    id: c.id,
    kind,
    at: c.at,
    revision: c.revision,
    ...(quote ? { provider: quote.provider, model: quote.model } : {}),
    ...(from !== undefined ? { from_usd: from } : {}),
    ...(to !== undefined ? { to_usd: to } : {}),
    ...(moved ? { change_pct: Math.round(share * 1000) / 10 } : {}),
    ...(original ? { original: { from: original.from, to: original.to } } : {}),
    ...(kind === "changed" && c.fields ? { fields: c.fields } : {}),
    ...(quote ? { evidence_url: quote.evidence_url } : {}),
    check_official:
      quote?.multix_provider !== undefined &&
      (kind === "removed" || (moved === true && Math.abs(share) >= MATERIAL_CHANGE)),
  };
}

function page(req: FeedQuery): { limit: number; offset: number } {
  const limit = req.limit ?? QUOTES_DEFAULT_LIMIT;
  const offset = req.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > QUOTES_MAX_LIMIT) {
    throw new ValidationError(`limit must be a whole number from 1 to ${QUOTES_MAX_LIMIT}.`);
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new ValidationError("offset must be a whole number, 0 or more.");
  }
  return { limit, offset };
}

export async function priceFeedQuery(
  req: FeedQuery,
  deps: PriceFeedDeps,
): Promise<Record<string, unknown>> {
  if (req.kind && !(FEED_KINDS as readonly string[]).includes(req.kind)) {
    throw new ValidationError(`Invalid kind: ${req.kind}. Valid: ${FEED_KINDS.join(", ")}`);
  }
  if (req.task && !isTask(req.task)) throw new ValidationError(`Invalid task: ${req.task}.`);
  const since = req.since ? Date.parse(req.since) : undefined;
  if (since !== undefined && Number.isNaN(since)) {
    throw new ValidationError(`Invalid since: ${req.since}. Use an ISO date such as 2026-12-01.`);
  }
  const { limit, offset } = page(req);
  const now = (deps.now ?? Date.now)();
  const view = await loadPriceFeed(deps);
  const items = view.snapshot?.items ?? [];
  const head = {
    schema: PRICE_FEED_SCHEMA,
    view: req.view,
    feed: feedSource(view, now),
    notice: FEED_NOTICE,
  };
  const task = req.task as Task | undefined;
  if (req.view === "quote_changes") {
    const current = new Map(items.map((q) => [q.id, q]));
    const rows = (view.snapshot?.changes ?? [])
      .filter((c) => {
        const quote = current.get(c.id) ?? (c.item as ExternalQuote | undefined);
        const plain = !req.provider && !req.query && !req.kind && !task && !req.feed_model;
        return (
          (since === undefined || Date.parse(c.at) >= since) &&
          (quote ? matches(quote, req, task) : plain)
        );
      })
      .map((c) => quoteChange(c, current));
    return { ...head, total: rows.length, changes: rows.slice(offset, offset + limit) };
  }
  const found = items.filter((q) => matches(q, req, task));
  const exact = req.feed_model !== undefined;
  const rows = exact
    ? ranked(found, req, now)
    : found.filter(
        (q) =>
          (!req.resolution || resolutionReasons(q, req.resolution).length === 0) &&
          (req.audio === undefined || q.config.audio === req.audio) &&
          (!req.quality || q.config.quality === req.quality.toLowerCase()),
      );
  return {
    ...head,
    ...(exact
      ? {
          ranking:
            "Ranked by price among quotes that state this exact configuration in USD; price says nothing about quality.",
        }
      : {}),
    total: rows.length,
    quotes: rows.slice(offset, offset + limit),
  };
}

export interface OfferingQuote extends ExternalQuote {
  /** multix's own rate card for the same configuration and unit, when there is one. */
  rate_card?: { id: string; usd: number; difference_pct: number };
}

/** A rate card in force for exactly the quote's configuration, priced in the same unit. */
function sameConfigCard(q: ExternalQuote, rates: readonly RateView[]): OfferingQuote["rate_card"] {
  const meter = q.kind === "video" ? "output_video_seconds" : "output_images";
  if (q.price.status !== "stated" || q.price.usd === null || q.variant || q.config.quality) return;
  const card = rates.find(
    (r) =>
      r.status === "current" &&
      r.components?.length === 1 &&
      r.components[0]?.meter === meter &&
      r.config.variant === undefined &&
      (["resolution", "audio"] as const).every(
        (k) => r.config_independent?.includes(k) || r.config[k] === q.config[k],
      ),
  );
  const c = card?.components?.[0];
  if (!card || !c) return undefined;
  const usd = c.usd / c.per;
  return { id: card.id, usd, difference_pct: Math.round((q.price.usd / usd - 1) * 1000) / 10 };
}

/** One quote as the /models page lists it; the feed's credit is on the page and in `external_feed`. */
export type CompactQuote = Pick<
  OfferingQuote,
  | "mode"
  | "variant"
  | "config"
  | "price"
  | "original"
  | "promo"
  | "promo_until"
  | "evidence_url"
  | "evidence_date"
  | "rate_card"
>;

export function compactQuote(q: OfferingQuote): CompactQuote {
  const { mode, variant, config, price, original, promo, promo_until, rate_card } = q;
  return {
    mode,
    ...(variant ? { variant } : {}),
    config,
    price,
    ...(original ? { original } : {}),
    ...(promo ? { promo } : {}),
    ...(promo_until ? { promo_until } : {}),
    evidence_url: q.evidence_url,
    evidence_date: q.evidence_date,
    ...(rate_card ? { rate_card } : {}),
  };
}

export type QuotesByModel = ReadonlyMap<string, readonly ExternalQuote[]>;

/** Quotes that name an exact provider model id, by `<provider>:<model>`. */
export function quotesByModel(view: FeedView): QuotesByModel {
  const out = new Map<string, ExternalQuote[]>();
  for (const q of view.snapshot?.items ?? []) {
    if (!q.multix_provider || !q.model_id || q.gone) continue;
    const key = `${q.multix_provider}:${q.model_id}`;
    out.set(key, [...(out.get(key) ?? []), q]);
  }
  return out;
}

/** Third-party quotes for one offering: the same provider, exact model id and a task it serves. */
export function quotesForOffering(
  offering: Pick<Offering, "id" | "rates"> & { tasks: readonly string[] },
  quotes: QuotesByModel,
): OfferingQuote[] {
  return (quotes.get(offering.id) ?? [])
    .filter((q) => !offering.tasks.length || q.tasks.some((t) => offering.tasks.includes(t)))
    .map((q) => {
      const rate_card = sameConfigCard(q, offering.rates);
      return { ...q, ...(rate_card ? { rate_card } : {}) };
    });
}

/** What `show` adds for one offering, without holding up its answer: its third-party quotes with the feed's credit. */
export async function offeringQuotes(
  offering: Parameters<typeof quotesForOffering>[0],
  deps: PriceFeedDeps,
): Promise<{ feed: FeedSource; notice: string; quotes: OfferingQuote[] }> {
  const view = await loadPriceFeed({ ...deps, brief: true });
  return {
    feed: feedSource(view, (deps.now ?? Date.now)()),
    notice: FEED_NOTICE,
    quotes: quotesForOffering(offering, quotesByModel(view)),
  };
}
