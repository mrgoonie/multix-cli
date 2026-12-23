/**
 * Third-party quotes on the server: MCP, REST and /models answer from one KV
 * copy of the feed with its credit, and the operator can turn it off.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FeedQuery, priceFeedQuery } from "../../src/catalog/feeds/price-feed-query.js";
import {
  FEED_HOST,
  type FeedFetch,
  feedFetch,
  neverAnswers,
  videoRow,
} from "../../tests/helpers/price-feed-fixtures.js";
import { ApiKeyStore } from "../src/accounts/api-key-store.js";
import type { WorkerEnv } from "../src/config.js";
import { serverPriceFeed } from "../src/jobs/server-price-feed.js";
import {
  type Browser,
  authorizeAndGetToken,
  githubFetch,
  mcpCall,
  newBrowser,
  oauthEnv,
  registerClient,
  signIn,
} from "./oauth-harness.js";

const MODEL = "bytedance/seedance-2.5/text-to-video";
const PROVIDERS = /^https:\/\/(api\.fal\.ai|(api|static)\.atlascloud\.ai|openrouter\.ai)\//;

// biome-ignore lint/suspicious/noExplicitAny: payloads are checked field by field
type Json = any;

let http: FeedFetch;
let env: WorkerEnv;
let browser: Browser;
let key: string;

beforeEach(async () => {
  http = feedFetch();
  http.data.video.push(videoRow({ source: `https://fal.ai/models/${MODEL}` }));
  env = oauthEnv();
  const github = githubFetch({ id: 1, login: "octocat" }).fetch;
  browser = newBrowser(env, async (input, init) => {
    if (input.startsWith(FEED_HOST)) return http.fetch(input, init);
    return PROVIDERS.test(input) ? new Response("{}", { status: 503 }) : github(input, init);
  });
  await signIn(browser);
  key = (await new ApiKeyStore(env.ACCOUNTS_KV).create("gh-1", "ci", ["jobs"])).key;
});

afterEach(() => vi.restoreAllMocks());

const rest = (path: string) =>
  browser.request(`/api/v1${path}`, { headers: { authorization: `Bearer ${key}` } });
const restJson = async (path: string): Promise<Json> => {
  const response = await rest(path);
  expect(response.status).toBe(200);
  return response.json();
};
async function tool(args: Record<string, unknown>): Promise<Json> {
  const token = await authorizeAndGetToken(browser, await registerClient(browser));
  const params = { name: "multix_model_catalog", arguments: args };
  return ((await (await mcpCall(browser, token, "tools/call", params)).json()) as Json).result;
}

describe("one answer on every surface", () => {
  it("returns the CLI's payload over MCP and REST from one read", async () => {
    const deps = serverPriceFeed(env, http.fetch);
    if (!deps) throw new Error("feed is off");
    const exact = {
      feed_model: "clip-2-0",
      resolution: "1080p",
      audio: true,
      duration_s: 10,
      mode: "generate",
    };
    const cases: Array<[FeedQuery, string]> = [
      [
        { view: "quotes", ...exact },
        "view=quotes&feed_model=clip-2-0&resolution=1080p&audio=true&duration_s=10&mode=generate",
      ],
      [{ view: "quotes", kind: "image", limit: 5 }, "view=quotes&kind=image&limit=5"],
      [{ view: "quote_changes" }, "view=quote_changes"],
    ];
    for (const [q, search] of cases) {
      const core = JSON.parse(JSON.stringify(await priceFeedQuery(q, deps)));
      expect(core.feed.attribution.license).toBe("CC BY 4.0");
      // The first read says fresh, the ones after it cached.
      const same = { ...core, feed: { ...core.feed, state: "cached" } };
      expect(await restJson(`/model-catalog?${search}`), search).toEqual(same);
      const answer = await tool({ ...q });
      expect(answer.isError, search).toBeFalsy();
      expect(answer.structuredContent, search).toEqual(same);
    }
    expect(http.calls).toHaveLength(2);
  });

  it("reads `since` as an age or a date in quote_changes, as in usage", async () => {
    const deps = serverPriceFeed(env, http.fetch);
    if (!deps) throw new Error("feed is off");
    const DAY = 86_400_000;
    const start = Date.now();
    const readAt = (daysAgo: number) =>
      priceFeedQuery({ view: "quotes" }, { ...deps, now: () => start - daysAgo * DAY });
    await readAt(20);
    const fal = http.data.video.find((r) => r.provider === "fal");
    if (!fal) throw new Error("no fal row");
    Object.assign(fal, { usdPerSec: 0.12, listed: "0.12 USD per second" });
    await readAt(10);
    http.data.video = http.data.video.filter((r) => r.provider !== "Atlas Cloud");
    await readAt(2);

    const old = new Date(start - 15 * DAY).toISOString();
    const recent = new Date(start - 5 * DAY).toISOString().slice(0, 10);
    const cases: Array<[string, string[]]> = [
      ["7d", ["removed"]],
      [recent, ["removed"]],
      ["2w", ["price_increase", "removed"]],
      [old, ["price_increase", "removed"]],
      ["12h", []],
    ];
    for (const [since, kinds] of cases) {
      const query = `view=quote_changes&since=${encodeURIComponent(since)}`;
      const answer = await restJson(`/model-catalog?${query}`);
      expect(answer.changes.map((c: Json) => c.kind).sort(), since).toEqual(kinds);
      const viaMcp = await tool({ view: "quote_changes", since });
      expect(viaMcp.structuredContent.changes, since).toEqual(answer.changes);
    }
    for (const view of ["quote_changes", "usage"]) {
      expect((await rest(`/model-catalog?view=${view}&since=soon`)).status, view).toBe(400);
      expect((await rest(`/model-catalog?view=${view}&since=7d`)).status, view).toBe(200);
      expect((await tool({ view, since: "soon" })).isError, view).toBe(true);
    }
  });

  it("adds quotes to one offering and to its /models row without touching its prices", async () => {
    const id = `fal:${MODEL}`;
    const shown = await restJson(`/model-catalog?view=show&offering=${id}`);
    expect(shown.external_quotes.quotes).toHaveLength(1);
    expect(shown.external_quotes.feed.attribution.credit).toContain("Jutsu Studio");

    const page: Json = await (await browser.request("/models.json")).json();
    expect(page.external_feed).toMatchObject({
      attribution: { url: "https://github.com/jutsuhq/ai-media-api-prices", license: "CC BY 4.0" },
      notice: expect.stringContaining("not verified by multix"),
    });
    const row = page.rows.find((r: Json) => r.id === id);
    expect(row.external_quotes).toHaveLength(1);
    expect(row.external_quotes[0]).toMatchObject({ price: { status: "stated", usd: 0.1 } });

    const html = await (await browser.request("/models")).text();
    expect(html).toContain("Third-party prices");
    expect(html).toContain("https://creativecommons.org/licenses/by/4.0/");
    expect(await (await browser.request("/models?lang=vi")).text()).toContain("Giá từ bên thứ ba");

    env.MULTIX_PRICE_FEED = "off";
    const off: Json = await (await browser.request("/models.json")).json();
    expect(off.external_feed).toBeUndefined();
    const { external_quotes, ...own } = row;
    expect(off.rows.find((r: Json) => r.id === id)).toEqual(own);
    expect(off.rows.map((r: Json) => r.id)).toEqual(page.rows.map((r: Json) => r.id));
  });
});

describe("failures", () => {
  it("answers the page and show without the feed, and says so", async () => {
    http.intercept = () => new Response("down", { status: 503 });
    const page: Json = await (await browser.request("/models.json")).json();
    expect(page.external_feed).toMatchObject({ state: "unavailable", error: expect.any(String) });
    expect(page.rows.some((r: Json) => r.external_quotes)).toBe(false);
    const shown = await restJson(`/model-catalog?view=show&offering=fal:${MODEL}`);
    expect(shown.external_quotes).toMatchObject({ feed: { state: "unavailable" }, quotes: [] });
  });

  it("does not hold /models up for a feed that never answers", async () => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    const limitOf = new Map<AbortSignal, number>();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const signal = real(ms / 100);
      limitOf.set(signal, ms);
      return signal;
    });
    const limits: unknown[] = [];
    http.intercept = (url, init) => {
      limits.push(limitOf.get(init?.signal as AbortSignal));
      return neverAnswers(url, init);
    };
    const page: Json = await (await browser.request("/models.json")).json();
    expect(limits).toEqual([5_000, 5_000]);
    expect(page.external_feed).toMatchObject({ state: "unavailable" });
    expect(page.rows.length).toBeGreaterThan(0);
  });

  it("refuses bad parameters, and the quote views when the operator turned the feed off", async () => {
    expect((await rest("/model-catalog?view=quotes&kind=audio")).status).toBe(400);
    expect((await rest("/model-catalog?view=quotes&limit=1000")).status).toBe(400);
    expect((await rest("/model-catalog?view=quote_changes&since=soon")).status).toBe(400);
    env.MULTIX_PRICE_FEED = "off";
    expect((await rest("/model-catalog?view=quotes")).status).toBe(503);
    expect((await tool({ view: "quotes" })).isError).toBe(true);
    const shown = await restJson(`/model-catalog?view=show&offering=fal:${MODEL}`);
    expect(shown.external_quotes).toBeUndefined();
    expect(http.calls).toEqual([]);
  });
});
