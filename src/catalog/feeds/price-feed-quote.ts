/**
 * One third-party price as multix shows it, and how a feed row becomes one.
 * A row keeps the provider's own wording of the price. The USD figure is
 * "stated" only when that wording is a plain USD price per second or per
 * image; a figure the feed worked out (tokens, credits, clips, megapixels) is
 * "converted", a "from" price is "starting", and a price in another currency
 * or without a unit has no USD figure at all. Runtime-neutral.
 */

import type { Task } from "../../capabilities/capability-types.js";
import { catalogText } from "../../capabilities/model-discovery.js";

export type FeedKind = "video" | "image";

/**
 * stated: the provider's own USD price for this unit. converted: worked out by
 * the feed. starting: the lowest configuration, others cost more. unknown: no
 * USD figure without an exchange rate or a unit multix would have to assume.
 */
export type QuotePriceStatus = "stated" | "converted" | "starting" | "unknown";

export interface QuoteConfig {
  /** As the feed names it, lower-case; "720p/1080p" covers both. */
  resolution?: string;
  /** One price for every size (images only, as the feed states it). */
  any_resolution?: true;
  audio?: boolean;
  quality?: string;
}

export interface ExternalQuote {
  id: string;
  kind: FeedKind;
  /** Model name as the feed writes it. */
  model: string;
  /** The feed's id of the exact model version; the only key quotes are compared by. */
  feed_model: string;
  variant?: string;
  /** Provider name as the feed writes it. */
  provider: string;
  /** multix provider group of the same service; absent when multix has none. */
  multix_provider?: string;
  /** Exact provider model id, only when the page the price was read from names it. */
  model_id?: string;
  /** True only for the model maker's own API. */
  official: boolean;
  mode: string;
  tasks: Task[];
  config: QuoteConfig;
  price: {
    status: QuotePriceStatus;
    usd: number | null;
    unit: "second_of_video" | "image";
  };
  /** The price in the provider's own words, currency and unit. */
  original?: string;
  promo?: true;
  promo_until?: string;
  notes?: string;
  /** Page the feed read the price from, and when it last confirmed it. */
  evidence_url: string;
  evidence_date: string;
  /** The feed read it from the provider directly. */
  read_from_provider: boolean;
  /** When the feed last saw the price change, and the price before that. */
  changed_at?: string;
  previous_usd?: number;
  /** The provider no longer sells it. */
  gone?: true;
  /** Several different prices share this configuration in the feed: it does not say what tells them apart. */
  ambiguous?: true;
}

const MODE_TASKS: Readonly<Record<string, readonly Task[]>> = {
  "video:generate": ["video", "image-to-video"],
  "video:video input": ["video-edit"],
  "video:motion / avatar": ["avatar-video", "lipsync", "video-edit"],
  "image:generate": ["image"],
  "image:edit": ["image-edit"],
  "image:generate + edit": ["image", "image-edit"],
};

/** The kinds of work one feed mode covers: "generate + edit" is one price for both. */
export const modeParts = (mode: string): string[] => mode.split(" + ");

export const modeTasks = (kind: FeedKind, mode: string): readonly Task[] =>
  MODE_TASKS[`${kind}:${mode}`] ?? [];

/** Feed provider names that are a multix provider, by exact name. */
const PROVIDERS: Readonly<Record<string, string>> = {
  fal: "fal",
  "Atlas Cloud": "atlas",
  WaveSpeed: "wavespeed",
  Replicate: "replicate",
  OpenRouter: "openrouter",
  BytePlus: "byteplus",
  OpenAI: "openai",
  "Gemini API": "gemini",
  MiniMax: "minimax",
  Runway: "runway",
  Sume: "sume",
};

/** Hosts whose model pages carry the exact id the provider's API takes. */
const MODEL_PAGES: Readonly<Record<string, { host: RegExp; path: RegExp }>> = {
  fal: {
    host: /^(www\.)?fal\.ai$/,
    path: /^\/models\/([\w.-]+(?:\/[\w.-]+)+?)(?:\/(?:api|playground|llms\.txt))?\/?$/,
  },
  atlas: { host: /^www\.atlascloud\.ai$/, path: /^\/models\/([\w.-]+(?:\/[\w.-]+)+)\/?$/ },
  wavespeed: { host: /^wavespeed\.ai$/, path: /^\/models\/([\w.-]+(?:\/[\w.-]+)+)\/?$/ },
  replicate: { host: /^replicate\.com$/, path: /^\/([\w.-]+\/[\w.-]+)\/?$/ },
  openrouter: { host: /^openrouter\.ai$/, path: /^\/([\w.-]+\/[\w.-]+)\/?$/ },
};

/** The exact model id a provider's own model page is about; undefined for any other page. */
export function modelIdOf(provider: string | undefined, source: string): string | undefined {
  const page = provider ? MODEL_PAGES[provider] : undefined;
  if (!page || !URL.canParse(source)) return undefined;
  const url = new URL(source);
  if (!page.host.test(url.hostname)) return undefined;
  return page.path.exec(url.pathname)?.[1];
}

const NUMBER = String.raw`(\d+(?:\.\d+)?)`;
/** Wordings that are plainly USD per second of output, or USD per image. */
const STATED: Readonly<Record<FeedKind, RegExp>> = {
  video: new RegExp(
    `^${NUMBER} USD per second(?: of output(?: video)?)?(?: \\((?:model page|durationSecond|cost_per_second|Output Duration)\\))?$`,
  ),
  image: new RegExp(`^${NUMBER} USD (?:per (?:output |generated )?image|/ [Ii]mage)$`),
};
/** 'from', "from $X", (from), starting price; not "from token pricing table". */
const STARTING = /['"(]from['")\s](?!token)|\bstarting\b/i;
const OTHER_CURRENCY = /\bCNY\b|\bRMB\b|\bEUR\b|\bGBP\b|\bJPY\b|[¥元€£]/;

function priceOf(kind: FeedKind, usd: number, listed: string | undefined, from: boolean) {
  const unit = kind === "video" ? ("second_of_video" as const) : ("image" as const);
  if (!listed || OTHER_CURRENCY.test(listed))
    return { status: "unknown" as const, usd: null, unit };
  const stated = STATED[kind].exec(listed);
  // The feed rounds its own figure; the provider's wording is the price when both agree.
  const same = stated && Math.abs(Number(stated[1]) - usd) <= Math.max(1e-4, usd * 0.005);
  if (from || STARTING.test(listed)) return { status: "starting" as const, usd, unit };
  if (!same) return { status: "converted" as const, usd, unit };
  return { status: "stated" as const, usd: Number(stated[1]), unit };
}

const day = (v: unknown): string | undefined => {
  const s = catalogText(v);
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) && !Number.isNaN(Date.parse(s))
    ? s.slice(0, 10)
    : undefined;
};
const positive = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
const text = (v: unknown, max = 200) => catalogText(v)?.trim().slice(0, max) || undefined;

function toQuote(kind: FeedKind, row: unknown): ExternalQuote | undefined {
  if (typeof row !== "object" || row === null) return undefined;
  const r = row as Record<string, unknown>;
  const model = text(r.model);
  const feedModel = text(r.slug);
  const provider = text(r.provider);
  const mode = text(r.mode);
  const evidenceUrl = text(r.source, 500);
  const evidenceDate = day(r.checked);
  const usd = positive(kind === "video" ? r.usdPerSec : r.usdPerImage);
  if (!model || !feedModel || !provider || !mode || !evidenceDate || usd === undefined)
    return undefined;
  if (!evidenceUrl || !URL.canParse(evidenceUrl) || new URL(evidenceUrl).protocol !== "https:") {
    return undefined;
  }
  const multixProvider = Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : undefined;
  const modelId = modelIdOf(multixProvider, evidenceUrl);
  const variant = text(r.variant);
  const quality = text(r.quality)?.toLowerCase();
  const resolution = text(r.res)?.toLowerCase();
  const original = text(r.listed);
  const notes = text(r.notes, 300);
  const price = priceOf(kind, usd, original, r.from === true);
  const previous = positive(r.was);
  const changed = day(r.changed);
  const promoUntil = day(r.promoUntil);
  const config: QuoteConfig = {
    ...(resolution ? { resolution } : {}),
    ...(!resolution && kind === "image" && r.from !== true
      ? { any_resolution: true as const }
      : {}),
    ...(typeof r.audio === "boolean" ? { audio: r.audio } : {}),
    ...(quality ? { quality } : {}),
  };
  return {
    id: quoteId(kind, { provider, feedModel, variant, mode, config, evidenceUrl, original }),
    kind,
    model,
    feed_model: feedModel,
    ...(variant ? { variant } : {}),
    provider,
    ...(multixProvider ? { multix_provider: multixProvider } : {}),
    ...(modelId ? { model_id: modelId } : {}),
    official: r.official === true,
    mode,
    tasks: [...modeTasks(kind, mode)],
    config,
    price,
    ...(original ? { original } : {}),
    ...(r.promo === true ? { promo: true as const } : {}),
    ...(promoUntil ? { promo_until: promoUntil } : {}),
    ...(notes ? { notes } : {}),
    evidence_url: evidenceUrl,
    evidence_date: evidenceDate,
    read_from_provider: r.verified === true,
    ...(changed ? { changed_at: changed } : {}),
    ...(previous !== undefined && price.usd !== null ? { previous_usd: previous } : {}),
    ...(r.gone === true ? { gone: true as const } : {}),
  };
}

/** Everything that identifies an offer except its price, so a price change keeps the id. */
function quoteId(
  kind: FeedKind,
  q: {
    provider: string;
    feedModel: string;
    variant: string | undefined;
    mode: string;
    config: QuoteConfig;
    evidenceUrl: string;
    original: string | undefined;
  },
): string {
  const { hostname, pathname } = new URL(q.evidenceUrl);
  const parts = [
    kind,
    q.provider,
    q.feedModel,
    q.variant ?? "",
    q.mode,
    q.config.resolution ?? "",
    q.config.audio === undefined ? "" : `audio-${q.config.audio ? "on" : "off"}`,
    q.config.quality ?? "",
    `${hostname}${pathname}`.replace(/\/$/, ""),
    (q.original ?? "").replace(/\d+(?:[.,]\d+)*/g, "").trim(),
  ];
  return parts
    .map((p) =>
      p
        .toLowerCase()
        .replace(/[^\w./+-]+/g, "-")
        .replace(/^-+|-+$/g, ""),
    )
    .join("|");
}

/** Feed rows as quotes. Rows that repeat a price are one quote; rows that contradict each other are ambiguous. */
export function normalizeRows(
  kind: FeedKind,
  rows: readonly unknown[],
): { quotes: ExternalQuote[]; skipped: number } {
  const byId = new Map<string, ExternalQuote[]>();
  let skipped = 0;
  for (const row of rows) {
    const quote = toQuote(kind, row);
    if (!quote) {
      skipped++;
      continue;
    }
    const same = byId.get(quote.id) ?? [];
    if (!same.some((q) => q.price.usd === quote.price.usd && q.original === quote.original))
      same.push(quote);
    byId.set(quote.id, same);
  }
  const quotes = [...byId.values()].flatMap((same) =>
    same.length === 1
      ? same
      : same
          .sort((a, b) => (a.price.usd ?? 0) - (b.price.usd ?? 0))
          .map((q, i) => ({ ...q, id: `${q.id}|${i + 1}`, ambiguous: true as const })),
  );
  return { quotes, skipped };
}
