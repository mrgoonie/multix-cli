/**
 * The Jutsu Studio price feed: third-party prices of image and video APIs at
 * many providers, read into the shared snapshot store (last good copy, stale
 * states, changes). Display only: nothing here reaches rate cards, `compare`,
 * `recommend`, estimates or budgets, and a quote never says that multix can
 * run a model. Runtime-neutral.
 *
 * Licence: CC BY 4.0. Every payload that carries a quote carries
 * FEED_ATTRIBUTION (credit, licence and what multix changed).
 */

import type { FetchFn } from "../../capabilities/model-discovery.js";
import { catalogText } from "../../capabilities/model-discovery.js";
import { HttpError } from "../../core/errors.js";
import { type JsonStore, type SnapshotView, loadSnapshot } from "../discovery/snapshot.js";
import { type ExternalQuote, type FeedKind, normalizeRows } from "./price-feed-quote.js";

export const PRICE_FEED_SCHEMA = "multix.price-feed/v1";
export const PRICE_FEED_TTL_MS = 24 * 60 * 60 * 1000;
/** The feed says it is updated daily; older than this, its own date is reported as old. */
export const FEED_OLD_DAYS = 7;

export const FEED_ATTRIBUTION = {
  title: "AI video and image API prices",
  credit: "Jutsu Studio, jutsustudio.com",
  url: "https://github.com/jutsuhq/ai-media-api-prices",
  license: "CC BY 4.0",
  license_url: "https://creativecommons.org/licenses/by/4.0/",
  changes:
    "multix restructured the rows, added provider model ids found in source URLs, and left out USD figures converted from other currencies.",
} as const;

const BASE = "https://raw.githubusercontent.com/jutsuhq/ai-media-api-prices/main";
const FILES: Readonly<Record<FeedKind, string>> = {
  video: `${BASE}/prices.json`,
  image: `${BASE}/image-prices.json`,
};
const KINDS = ["video", "image"] as const;
const TIMEOUT_MS = 30_000;
/** For answers the quotes are only an extra of (`show`, /models), as for the OpenRouter price. */
const BRIEF_TIMEOUT_MS = 5_000;
/**
 * How normalizeRows writes a quote. Raise it when that changes: copies in the
 * old form are then read and normalized again even if the feed did not change.
 */
const QUOTE_FORMAT = "1";
const MAX_CHARS = 12 * 1024 * 1024;

export interface PriceFeedDeps {
  store: JsonStore;
  fetch: FetchFn;
  ttl_ms?: number;
  now?: () => number;
  refresh?: boolean;
  /** The quotes are an extra: answer without them after BRIEF_TIMEOUT_MS. */
  brief?: boolean;
  /** Why the feed is not read (turned off by the operator or the caller). */
  off?: string;
}

/** True unless MULTIX_PRICE_FEED turns the feed off. */
export function priceFeedEnabled(value: string | undefined): boolean {
  return !["off", "0", "false", "no"].includes(value?.trim().toLowerCase() ?? "");
}

export type FeedView = SnapshotView<ExternalQuote>;

/** The feed as a snapshot; an unchanged file (same ETag) costs no download. Never throws. */
export async function loadPriceFeed(deps: PriceFeedDeps): Promise<FeedView> {
  if (deps.off) return { state: "unavailable", error: deps.off };
  return loadSnapshot<ExternalQuote>({
    source: "price-feed-jutsu",
    source_url: FEED_ATTRIBUTION.url,
    source_kind: "external_feed",
    store: deps.store,
    ttl_ms: deps.ttl_ms ?? PRICE_FEED_TTL_MS,
    // The date a price was last confirmed moves daily without a price change.
    volatile: ["evidence_date", "changed_at", "previous_usd"],
    record_removed: true,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.refresh ? { refresh: true } : {}),
    ...(deps.brief ? { brief: true } : {}),
    read: async (previous) => {
      const reformatted = previous !== undefined && previous.meta?.format !== QUOTE_FORMAT;
      const files = await Promise.all(
        KINDS.map((kind) =>
          readFile(kind, deps, reformatted ? undefined : previous?.meta?.[`etag_${kind}`]),
        ),
      );
      const meta: Record<string, string> = { format: QUOTE_FORMAT };
      const items: ExternalQuote[] = [];
      let skipped = 0;
      for (const f of files) {
        const kept = !f.body ? previous?.items.filter((q) => q.kind === f.kind) : undefined;
        const updated = f.body ? f.body.updated : previous?.meta?.[`updated_${f.kind}`];
        if (updated) meta[`updated_${f.kind}`] = updated;
        if (f.etag) meta[`etag_${f.kind}`] = f.etag;
        if (kept) {
          items.push(...kept);
          skipped += Number(previous?.meta?.[`skipped_${f.kind}`] ?? 0);
          meta[`skipped_${f.kind}`] = previous?.meta?.[`skipped_${f.kind}`] ?? "0";
          continue;
        }
        const read = normalizeRows(f.kind, f.body?.rows ?? []);
        // A file that no longer yields prices is a broken file, not a market that vanished.
        if (!read.quotes.length) throw new Error(`the price feed's ${f.kind} file has no prices`);
        items.push(...read.quotes);
        skipped += read.skipped;
        meta[`skipped_${f.kind}`] = String(read.skipped);
      }
      return {
        items,
        requests: files.length,
        meta,
        ...(reformatted ? { reformatted } : {}),
        ...(skipped ? { excluded: { unreadable: skipped } } : {}),
      };
    },
  });
}

interface FeedFile {
  kind: FeedKind;
  etag?: string;
  /** Absent when the file is unchanged since `etag`. */
  body?: { updated?: string; rows: unknown[] };
}

async function readFile(kind: FeedKind, deps: PriceFeedDeps, etag?: string): Promise<FeedFile> {
  const url = FILES[kind];
  const res = await deps.fetch(url, {
    signal: AbortSignal.timeout(deps.brief ? BRIEF_TIMEOUT_MS : TIMEOUT_MS),
    ...(etag ? { headers: { "if-none-match": etag } } : {}),
  });
  if (res.status === 304 && etag) {
    await res.body?.cancel();
    return { kind, etag };
  }
  if (!res.ok) {
    await res.body?.cancel();
    const after = Number(res.headers.get("retry-after"));
    throw new HttpError(
      res.status,
      url,
      "",
      Number.isFinite(after) && after > 0 ? after * 1000 : undefined,
    );
  }
  const text = await res.text();
  if (text.length > MAX_CHARS) throw new Error(`the price feed's ${kind} file is too large`);
  const data = JSON.parse(text) as { updated?: unknown; rows?: unknown } | null;
  if (!data || !Array.isArray(data.rows)) {
    throw new Error(`the price feed's ${kind} file has no rows`);
  }
  const updated = catalogText(data.updated);
  const tag = catalogText(res.headers.get("etag"));
  return {
    kind,
    ...(tag ? { etag: tag } : {}),
    body: { ...(updated ? { updated } : {}), rows: data.rows },
  };
}
