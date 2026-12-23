/** The third-party price feed: normalization, exact comparison, history and fallbacks. */

import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildOfferings } from "../../../../src/catalog/catalog-build.js";
import type { RateView } from "../../../../src/catalog/catalog-types.js";
import { type JsonStore, snapshotKey } from "../../../../src/catalog/discovery/snapshot.js";
import {
  type FeedQuery,
  type QuoteChange,
  type QuoteResult,
  offeringQuotes,
  priceFeedQuery,
  quotesByModel,
  quotesForOffering,
} from "../../../../src/catalog/feeds/price-feed-query.js";
import { modelIdOf, normalizeRows } from "../../../../src/catalog/feeds/price-feed-quote.js";
import {
  FEED_ATTRIBUTION,
  type PriceFeedDeps,
  loadPriceFeed,
  priceFeedEnabled,
} from "../../../../src/catalog/feeds/price-feed.js";
import { memoryStore } from "../../../helpers/discovery-fixtures.js";
import {
  type FeedFetch,
  feedFetch,
  imageRow,
  neverAnswers,
  videoRow,
} from "../../../helpers/price-feed-fixtures.js";

const DAY = 24 * 60 * 60 * 1000;
let http: FeedFetch;
let store: JsonStore;
let now: number;
let deps: PriceFeedDeps;

beforeEach(() => {
  http = feedFetch();
  store = memoryStore();
  now = Date.parse("2026-12-15T00:00:00Z");
  deps = { store, fetch: http.fetch, now: () => now };
});

afterEach(() => vi.restoreAllMocks());

// biome-ignore lint/suspicious/noExplicitAny: payloads are checked field by field
type Json = any;
const ask = async (q: Partial<FeedQuery>): Promise<Json> =>
  priceFeedQuery({ view: "quotes", ...q }, deps);
const EXACT = {
  feed_model: "clip-2-0",
  mode: "generate",
  resolution: "1080p",
  audio: true,
  duration_s: 10,
};

const one = (row: Record<string, unknown>, kind: "video" | "image" = "video") =>
  normalizeRows(kind, [row]).quotes[0];

describe("normalization", () => {
  it("keeps the provider's wording, unit, page and check date", () => {
    expect(one(videoRow({ usdPerSec: 0.4253, listed: "0.4252 USD per second" }))).toMatchObject({
      provider: "fal",
      multix_provider: "fal",
      model_id: "acme/clip-2/text-to-video",
      feed_model: "clip-2-0",
      config: { resolution: "1080p", audio: true },
      price: { status: "stated", usd: 0.4252, unit: "second_of_video" },
      original: "0.4252 USD per second",
      evidence_url: "https://fal.ai/models/acme/clip-2/text-to-video",
      evidence_date: "2026-12-14",
    });
  });

  it("never turns another currency or an unstated price into a USD figure", () => {
    for (const listed of ["0.14 CNY per second", "¥3 per clip", null]) {
      expect(one(videoRow({ listed }))?.price).toEqual({
        status: "unknown",
        usd: null,
        unit: "second_of_video",
      });
    }
  });

  it("separates figures the feed worked out and starting prices from stated ones", () => {
    const status = (listed: string, extra = {}) =>
      one(videoRow({ listed, ...extra }))?.price.status;
    expect(status("7 USD per 1M tokens")).toBe("converted");
    expect(status("1 USD per 10 s video")).toBe("converted");
    expect(status("0.9 USD per second")).toBe("converted");
    expect(status("0.1 USD per second (from)")).toBe("starting");
    expect(one(imageRow({ from: true }), "image")?.price.status).toBe("starting");
  });

  it("drops rows without a price, a page or a date instead of guessing", () => {
    const rows = [
      videoRow({ usdPerSec: 0 }),
      videoRow({ usdPerSec: null }),
      videoRow({ source: "http://fal.ai/models/a/b" }),
      videoRow({ source: "javascript:alert(1)" }),
      videoRow({ checked: null }),
      null,
      "text",
    ];
    expect(normalizeRows("video", rows)).toEqual({ quotes: [], skipped: rows.length });
  });

  it("takes a model id only from the provider's own model page", () => {
    expect(modelIdOf("fal", "https://fal.ai/models/acme/clip/api")).toBe("acme/clip");
    expect(modelIdOf("fal", "https://fal.ai/pricing")).toBeUndefined();
    expect(modelIdOf("fal", "https://fal.ai.evil.example/models/acme/clip")).toBeUndefined();
    expect(modelIdOf("replicate", "https://replicate.com/pricing")).toBeUndefined();
    expect(modelIdOf(undefined, "https://fal.ai/models/acme/clip")).toBeUndefined();
  });

  it("marks prices that contradict each other for one configuration", () => {
    const { quotes } = normalizeRows("video", [
      videoRow(),
      videoRow({ usdPerSec: 0.2, listed: "0.2 USD per second" }),
      videoRow(),
    ]);
    expect(quotes.map((q) => [q.price.usd, q.ambiguous])).toEqual([
      [0.1, true],
      [0.2, true],
    ]);
    expect(new Set(quotes.map((q) => q.id)).size).toBe(2);
  });
});

describe("exact comparison", () => {
  it("ranks three providers for one configuration and says why the others are not ranked", async () => {
    const { quotes, feed, notice } = await ask(EXACT);
    const rankedRows = quotes.filter((q: QuoteResult) => q.price_rank);
    expect(rankedRows.map((q: QuoteResult) => [q.price_rank, q.provider, q.total_usd])).toEqual([
      [1, "Atlas Cloud", 0.8],
      [2, "fal", 1],
      [3, "WaveSpeed", 1.2],
    ]);
    const why = Object.fromEntries(
      quotes
        .filter((q: QuoteResult) => !q.price_rank)
        .map((q: QuoteResult) => [q.provider, q.reasons?.join("; ")]),
    );
    expect(why).toEqual({
      Replicate: "for audio off",
      Runware: "another tier or route: Fast",
      "Token Shop": "the USD figure is the feed's own conversion, not the provider's wording",
      "Clip China": "no USD price without a currency rate or a unit the source does not state",
      "Silent Shop": "the source does not state audio",
    });
    expect(quotes.find((q: QuoteResult) => q.provider === "Clip China").total_usd).toBeNull();
    expect(feed.attribution).toEqual(FEED_ATTRIBUTION);
    expect(notice).toContain("not verified by multix");
  });

  it("does not rank until the whole configuration is given", async () => {
    for (const missing of ["mode", "resolution", "audio", "duration_s"] as const) {
      const { quotes } = await ask({ ...EXACT, [missing]: undefined });
      expect(
        quotes.filter((q: QuoteResult) => q.price_rank),
        missing,
      ).toEqual([]);
      expect(
        quotes.every((q: QuoteResult) => q.reasons?.length),
        missing,
      ).toBe(true);
    }
  });

  it("never ranks prices of different work together", async () => {
    const top = async (q: Partial<FeedQuery>) =>
      (await ask(q)).quotes
        .filter((r: QuoteResult) => r.price_rank)
        .map((r: QuoteResult) => [r.price_rank, r.provider, r.mode]);
    const open = await ask({ ...EXACT, mode: undefined });
    const reasonsOf = (provider: string) =>
      open.quotes.find((r: QuoteResult) => r.provider === provider).reasons;
    expect(reasonsOf("fal")).toEqual(["pin mode generate"]);
    expect(reasonsOf("Edit Shop")).toEqual(["pin mode video input"]);
    // A task only one mode serves settles it, and so does the mode itself.
    expect((await top({ ...EXACT, mode: undefined, task: "video" })).map((r) => r[2])).toEqual([
      "generate",
      "generate",
      "generate",
    ]);
    expect(await top({ ...EXACT, mode: "video input" })).toEqual([[1, "Edit Shop", "video input"]]);
  });

  it("takes one price for generating and editing as the price of either", async () => {
    http.data.image = [
      imageRow(),
      imageRow({ provider: "fal", mode: "edit", usdPerImage: 0.01, listed: "0.01 USD per image" }),
      imageRow({
        provider: "Runware",
        mode: "generate + edit",
        usdPerImage: 0.02,
        listed: "0.02 USD per image",
      }),
    ];
    const providers = async (q: Partial<FeedQuery>) =>
      (await ask({ feed_model: "paint-1", ...q })).quotes
        .filter((r: QuoteResult) => r.price_rank)
        .map((r: QuoteResult) => r.provider);
    expect(await providers({})).toEqual([]);
    expect(await providers({ mode: "generate" })).toEqual(["Runware", "Replicate"]);
    expect(await providers({ task: "image" })).toEqual(["Runware", "Replicate"]);
    expect(await providers({ mode: "edit" })).toEqual(["fal", "Runware"]);
    expect(await providers({ task: "image-edit" })).toEqual(["fal", "Runware"]);
    expect(await providers({ mode: "generate + edit" })).toEqual(["Runware"]);
  });

  it("does not rank old, ended or withdrawn prices", async () => {
    http.data.video = [
      videoRow({ checked: "2026-10-01" }),
      videoRow({ provider: "WaveSpeed", promo: true, promoUntil: "2026-12-01" }),
      videoRow({ provider: "Atlas Cloud", gone: true }),
    ];
    const { quotes } = await ask(EXACT);
    expect(quotes).toHaveLength(3);
    expect(quotes.some((q: QuoteResult) => q.price_rank)).toBe(false);
  });

  it("filters, pages and refuses bad input", async () => {
    expect((await ask({ provider: "fal" })).total).toBe(1);
    expect((await ask({ provider: "Clip China" })).total).toBe(1);
    expect((await ask({ kind: "image" })).quotes[0].feed_model).toBe("paint-1");
    expect((await ask({ task: "image-to-video" })).total).toBe(8);
    const second = await ask({ limit: 2, offset: 2 });
    expect([second.total, second.quotes.length]).toEqual([10, 2]);
    await expect(ask({ kind: "audio" })).rejects.toThrow(/Invalid kind/);
    await expect(ask({ limit: 101 })).rejects.toThrow(/limit/);
    await expect(ask({ since: "soon" })).rejects.toThrow(/Invalid since/);
  });
});

describe("history", () => {
  const changes = async () => (await ask({ view: "quote_changes" })).changes as QuoteChange[];
  const nextDay = () => {
    now += DAY + 1;
  };

  it("records increases, decreases and removals once, with the page and the last price", async () => {
    await ask({});
    expect(await changes()).toEqual([]);
    nextDay();
    http.data.video = http.data.video
      .map((r) =>
        r.provider === "fal"
          ? { ...r, usdPerSec: 0.12, listed: "0.12 USD per second" }
          : r.provider === "WaveSpeed"
            ? { ...r, usdPerSec: 0.118, listed: "0.118 USD per second" }
            : r,
      )
      .filter((r) => r.provider !== "Atlas Cloud");
    const first = await changes();
    const by = (p: string) => first.find((c) => c.provider === p);
    expect(by("fal")).toMatchObject({
      kind: "price_increase",
      from_usd: 0.1,
      to_usd: 0.12,
      change_pct: 20,
      check_official: true,
      evidence_url: "https://fal.ai/models/acme/clip-2/text-to-video",
    });
    expect(by("WaveSpeed")).toMatchObject({ kind: "price_decrease", check_official: false });
    expect(by("Atlas Cloud")).toMatchObject({
      kind: "removed",
      from_usd: 0.08,
      check_official: true,
      evidence_url: "https://www.atlascloud.ai/models/acme/clip-2/text-to-video",
    });
    expect(first).toHaveLength(3);
    // Reading the same data again, or only a newer check date, adds nothing.
    nextDay();
    http.data.video = http.data.video.map((r) => ({ ...r, checked: "2026-12-16" }));
    expect(await changes()).toEqual(first);
    nextDay();
    expect(await changes()).toEqual(first);
  });

  it("reads each file once a day, and an unchanged file costs no download", async () => {
    await ask({});
    await ask(EXACT);
    expect(http.calls).toHaveLength(2);
    nextDay();
    const { feed, total } = await ask({});
    expect(http.calls.slice(2).every((c) => c.etag)).toBe(true);
    expect(http.calls).toHaveLength(4);
    expect([feed.state, total]).toEqual(["fresh", 10]);
  });

  it("normalizes an unchanged feed again when its copy has an older form, without reporting changes", async () => {
    await ask({});
    const key = snapshotKey("price-feed-jutsu");
    const copy = (await store.get(key)) as Json;
    const old = copy.items.map((q: Json) => ({ ...q, provider: q.provider.toUpperCase() }));
    await store.put(key, { ...copy, items: old, meta: { ...copy.meta, format: "0" } });
    nextDay();
    const { feed, quotes } = await ask({ provider: "fal" });
    expect(http.calls.slice(2).map((c) => c.etag)).toEqual([undefined, undefined]);
    expect(feed.state).toBe("fresh");
    expect(quotes[0].provider).toBe("fal");
    expect(await changes()).toEqual([]);
  });
});

describe("failures", () => {
  it.each([
    ["an error answer", () => new Response("down", { status: 503 })],
    ["a file that is not JSON", () => new Response("<html>")],
    ["a file without prices", () => new Response(JSON.stringify({ rows: [] }))],
    ["a file of another shape", () => new Response(JSON.stringify({ prices: {} }))],
  ])("keeps the last good copy, marked stale, after %s", async (_name, answer) => {
    const good = await ask(EXACT);
    now += DAY + 1;
    http.intercept = (url) => (url.endsWith("/prices.json") ? answer() : undefined);
    const after = await ask(EXACT);
    expect(after.feed).toMatchObject({ state: "stale", error: expect.any(String) });
    expect(after.feed.fetched_at).toBe(good.feed.fetched_at);
    expect(after.quotes).toEqual(good.quotes);
    expect((await ask({ view: "quote_changes" })).changes).toEqual([]);
  });

  it("gives up on a feed that never answers after 5 s in `show`, without blocking `quotes`", async () => {
    // Run each limit a hundred times faster and keep the limit that was asked for.
    const real = AbortSignal.timeout.bind(AbortSignal);
    const limits: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      limits.push(ms);
      return real(ms / 100);
    });
    const offering = { id: "fal:acme/clip-2/text-to-video", tasks: ["video"], rates: [] };
    http.intercept = neverAnswers;
    expect(await offeringQuotes(offering, deps)).toMatchObject({
      feed: { state: "unavailable", error: expect.any(String) },
      quotes: [],
    });
    expect(limits).toEqual([5_000, 5_000]);
    // The pause holds for the next `show`, not for a reader that waits longer.
    await offeringQuotes(offering, deps);
    expect(limits).toHaveLength(2);
    http.intercept = undefined;
    expect((await ask({})).feed.state).toBe("fresh");
    expect(limits.slice(2)).toEqual([30_000, 30_000]);
    // Once there is a copy, a feed that hangs again leaves it in place.
    now += DAY + 1;
    http.intercept = neverAnswers;
    const again = await offeringQuotes(offering, deps);
    expect(again).toMatchObject({ feed: { state: "stale" }, quotes: [{ provider: "fal" }] });
  });

  it("answers without quotes when the feed was never read or is off", async () => {
    http.intercept = () => new Response("down", { status: 503 });
    expect(await ask({})).toMatchObject({ feed: { state: "unavailable" }, total: 0, quotes: [] });
    const calls = http.calls.length;
    expect(await loadPriceFeed({ ...deps, off: "turned off" })).toEqual({
      state: "unavailable",
      error: "turned off",
    });
    expect(http.calls).toHaveLength(calls);
    expect(["off", "0", "FALSE", " no "].map(priceFeedEnabled)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect([undefined, "", "on"].map(priceFeedEnabled)).toEqual([true, true, true]);
  });

  it("says when the feed itself has stopped updating", async () => {
    now = Date.parse("2026-12-23T00:00:00Z");
    expect((await ask({})).feed).toMatchObject({ state: "fresh", feed_is_old: true });
  });
});

describe("next to multix's own data", () => {
  it("matches an offering by exact provider model id and task only", async () => {
    const quotes = quotesByModel(await loadPriceFeed(deps));
    const forModel = (model: string, tasks = ["video"]) =>
      quotesForOffering({ id: `fal:${model}`, tasks, rates: [] }, quotes);
    expect(forModel("acme/clip-2/text-to-video")).toHaveLength(1);
    expect(forModel("acme/clip-2")).toEqual([]);
    expect(forModel("acme/clip-2/text-to-video/fast")).toEqual([]);
    expect(forModel("acme/clip-2/text-to-video", ["speech"])).toEqual([]);
  });

  it("shows the rate card of the same configuration and never changes it", async () => {
    const usable = (r: RateView) =>
      r.status === "current" &&
      r.components?.length === 1 &&
      r.components[0]?.meter === "output_video_seconds" &&
      r.config.resolution !== undefined &&
      r.config.variant === undefined;
    const offering = buildOfferings(new Date(now)).find(
      (o) => o.provider === "fal" && o.rates.some(usable),
    );
    const card = offering?.rates.find(usable);
    const part = card?.components?.[0];
    if (!offering || !card || !part) throw new Error("no fal rate card to compare with");
    const usd = part.usd / part.per;
    const row = (extra = {}) =>
      videoRow({
        res: card.config.resolution,
        audio: card.config.audio ?? true,
        mode: offering.tasks.includes("video-edit") ? "video input" : "generate",
        usdPerSec: usd * 2,
        listed: `${usd * 2} USD per second`,
        source: `https://fal.ai/models/${offering.model}`,
        ...extra,
      });
    http.data.video = [row(), row({ res: "1p" })];
    const before = JSON.stringify(buildOfferings(new Date(now)));
    const { quotes } = await offeringQuotes(offering, deps);
    expect(quotes.map((q) => [q.config.resolution, q.rate_card?.difference_pct])).toContainEqual([
      card.config.resolution,
      100,
    ]);
    expect(quotes.filter((q) => q.rate_card)).toHaveLength(1);
    expect(JSON.stringify(buildOfferings(new Date(now)))).toBe(before);
  });

  it("is not imported by budgets, estimates, compare, recommend or a provider", () => {
    const files = execFileSync(
      "grep",
      ["-rlE", String.raw`from "[^"]*(/feeds/|price-feed)`, "src"],
      {
        encoding: "utf8",
      },
    )
      .trim()
      .split("\n")
      .filter((f) => !f.startsWith("src/catalog/feeds/"))
      .sort();
    expect(files).toEqual([
      "src/commands/agent/catalog-command.ts",
      "src/commands/agent/catalog-quotes-commands.ts",
    ]);
  });
});
