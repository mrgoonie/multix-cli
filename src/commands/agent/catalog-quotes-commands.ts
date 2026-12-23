/**
 * `multix catalog quotes`: prices a third-party feed reports for image and
 * video APIs at many providers, apart from multix's rate cards and provider
 * listings, and what changed between reads. Display only: no estimate, budget
 * or run reads them. The payloads are those of the MCP tool
 * multix_model_catalog and /api/v1/model-catalog (views quotes, quote_changes).
 *
 * Cache: ~/.multix/cache/discovery (MULTIX_CACHE_DIR), read at most once a day.
 */

import { type Command, Option } from "commander";
import { usd } from "../../agent/cost-preflight.js";
import { run } from "../../agent/run-state.js";
import { TASKS } from "../../capabilities/capability-types.js";
import {
  FEED_KINDS,
  FEED_NOTICE,
  type FeedQuery,
  type FeedSource,
  QUOTES_DEFAULT_LIMIT,
  QUOTES_MAX_LIMIT,
  type QuoteChange,
  type QuoteResult,
  priceFeedQuery,
} from "../../catalog/feeds/price-feed-query.js";
import { type PriceFeedDeps, priceFeedEnabled } from "../../catalog/feeds/price-feed.js";
import { ValidationError } from "../../core/errors.js";
import { fileStore } from "./discovery-cache.js";

export function localPriceFeed(opts: { refresh?: boolean } = {}): PriceFeedDeps {
  const off = priceFeedEnabled(process.env.MULTIX_PRICE_FEED)
    ? undefined
    : "turned off by MULTIX_PRICE_FEED";
  return {
    store: fileStore(),
    fetch: (input, init) => globalThis.fetch(input, init),
    ...(opts.refresh ? { refresh: true } : {}),
    ...(off ? { off } : {}),
  };
}

function positive(name: string, value: string | undefined, whole = false): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || (whole && !Number.isInteger(n))) {
    throw new ValidationError(`${name} must be a positive ${whole ? "whole " : ""}number.`);
  }
  return n;
}

function count(name: string, value: string): number {
  if (!/^\d+$/.test(value)) throw new ValidationError(`${name} must be a whole number.`);
  return Number(value);
}

function audio(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === "on") return true;
  if (value === "off") return false;
  throw new ValidationError(`Invalid --audio: ${value}. Use on or off.`);
}

const UNIT = { second_of_video: "s of video", image: "image" } as const;

function priceText(q: QuoteResult): string {
  const { status, usd: figure, unit } = q.price;
  if (figure === null) return `no USD price (${q.original ?? "price not stated"})`;
  const label = status === "stated" ? "" : status === "starting" ? "from " : "about ";
  return `${label}${usd(figure)}/${UNIT[unit]}${status === "converted" ? ` (converted from: ${q.original})` : ""}`;
}

export function printQuotes(quotes: readonly QuoteResult[], feed: FeedSource, indent = ""): void {
  for (const q of quotes) {
    const config = [
      q.config.resolution ?? (q.config.any_resolution ? "any size" : ""),
      q.config.audio === undefined ? "" : `audio ${q.config.audio ? "on" : "off"}`,
      q.config.quality ?? "",
      q.variant ?? "",
      q.mode,
    ].filter(Boolean);
    const rank = q.price_rank ? `#${q.price_rank} ${usd(q.total_usd ?? null)}  ` : "";
    console.log(
      `${indent}${rank}${q.provider}  ${q.model} [${config.join(", ")}]  ${priceText(q)}${q.promo ? "  promotion" : ""}${q.gone ? "  no longer sold" : ""}  confirmed ${q.evidence_date}  ${q.evidence_url}`,
    );
    if (q.reasons?.length) console.log(`${indent}    not ranked: ${q.reasons.join("; ")}`);
  }
  printCredit(feed, indent);
}

function printCredit(feed: FeedSource, indent: string): void {
  const a = feed.attribution;
  const state = [
    feed.state,
    feed.fetched_at ? `read ${feed.fetched_at}` : "",
    feed.feed_updated ? `feed dated ${feed.feed_updated.video ?? feed.feed_updated.image}` : "",
    feed.feed_is_old ? "the feed has not been updated for over a week" : "",
    feed.error ?? "",
  ].filter(Boolean);
  console.log(`${indent}Prices: ${a.credit}, ${a.url}, ${a.license} (${a.license_url}).`);
  console.log(`${indent}${a.changes} ${state.join(", ")}.`);
}

function printChanges(rows: readonly QuoteChange[]): void {
  for (const c of rows) {
    const move =
      c.from_usd !== undefined || c.to_usd !== undefined
        ? `  ${usd(c.from_usd ?? null)} -> ${usd(c.to_usd ?? null)}${c.change_pct !== undefined ? ` (${c.change_pct > 0 ? "+" : ""}${c.change_pct}%)` : ""}`
        : "";
    console.log(
      `${c.at.slice(0, 10)}  ${c.kind}  ${c.provider ?? ""} ${c.model ?? ""}${move}  ${c.id}`,
    );
    if (c.check_official) console.log(`    check on the provider's page: ${c.evidence_url}`);
  }
}

interface QuotesFlags {
  provider?: string;
  query?: string;
  kind?: string;
  task?: string;
  feedModel?: string;
  mode?: string;
  resolution?: string;
  audio?: string;
  quality?: string;
  duration?: string;
  images?: string;
  changes?: boolean;
  since?: string;
  limit: string;
  offset: string;
  refresh?: boolean;
}

function queryOf(o: QuotesFlags): FeedQuery {
  const sound = audio(o.audio);
  const duration = positive("--duration", o.duration);
  const images = positive("--images", o.images, true);
  return {
    view: o.changes ? "quote_changes" : "quotes",
    ...(o.provider ? { provider: o.provider } : {}),
    ...(o.query ? { query: o.query } : {}),
    ...(o.kind ? { kind: o.kind } : {}),
    ...(o.task ? { task: o.task } : {}),
    ...(o.feedModel ? { feed_model: o.feedModel } : {}),
    ...(o.mode ? { mode: o.mode } : {}),
    ...(o.resolution ? { resolution: o.resolution } : {}),
    ...(sound !== undefined ? { audio: sound } : {}),
    ...(o.quality ? { quality: o.quality } : {}),
    ...(duration !== undefined ? { duration_s: duration } : {}),
    ...(images !== undefined ? { images } : {}),
    ...(o.since ? { since: o.since } : {}),
    limit: count("--limit", o.limit),
    offset: count("--offset", o.offset),
  };
}

export function registerQuoteCommands(catalog: Command): void {
  catalog
    .command("quotes")
    .description(
      "Third-party image and video API prices at many providers (Jutsu Studio, CC BY 4.0): display only, not verified by multix and never used for budgets",
    )
    .option("-q, --query <text>", "Text in the model, provider or model id")
    .option("-p, --provider <name>", "Only this provider (multix group or the feed's name)")
    .addOption(new Option("--kind <kind>", "Only video or image prices").choices([...FEED_KINDS]))
    .option("-t, --task <task>", `Only this task: ${TASKS.join(", ")}`)
    .option(
      "--feed-model <id>",
      "One exact model version (feed_model in the output); ranks quotes for the exact request",
    )
    .option("--mode <mode>", 'Feed mode, e.g. generate, "video input", edit')
    .option("--resolution <res>", "Output resolution, e.g. 1080p, 1k")
    .option("--audio <on|off>", "Generated audio on or off")
    .option("--quality <tier>", "Image quality tier, e.g. high")
    .option("-d, --duration <seconds>", "Video length in seconds")
    .option("--images <n>", "Images to return")
    .option("--changes", "Price changes, additions and removals since multix first read the feed")
    .option("--since <age>", "With --changes: only those newer than 30m, 12h, 7d or an ISO date")
    .option("--limit <n>", `Rows to return (max ${QUOTES_MAX_LIMIT})`, String(QUOTES_DEFAULT_LIMIT))
    .option("--offset <n>", "Rows to skip", "0")
    .option("--refresh", "Read the feed again instead of using today's copy on disk")
    .action(async (opts: QuotesFlags) => {
      const q = queryOf(opts);
      const payload = await priceFeedQuery(
        q,
        localPriceFeed(opts.refresh ? { refresh: true } : {}),
      );
      if (run.json) return console.log(JSON.stringify(payload));
      const feed = payload.feed as FeedSource;
      const rows = (payload.changes ?? payload.quotes) as unknown[];
      if (!rows.length) {
        console.log(
          feed.state === "unavailable"
            ? `The price feed could not be read: ${feed.error}`
            : opts.changes
              ? "No changes since multix first read the feed on this machine."
              : "No matching quotes. Try fewer filters.",
        );
      }
      if (opts.changes) {
        printChanges(rows as QuoteChange[]);
        printCredit(feed, "");
      } else printQuotes(rows as QuoteResult[], feed);
      console.log(`${FEED_NOTICE} ${rows.length} of ${payload.total} shown.`);
    });
}
