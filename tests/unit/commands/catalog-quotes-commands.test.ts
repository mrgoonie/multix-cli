/**
 * `multix catalog quotes` and the quotes in `catalog show`, with a fixture feed
 * and a private cache directory, and proof that a cached feed changes neither
 * `compare`, `recommend` nor a --max-cost check.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../../../src/agent/run-state.js";
import { checkBudget, estimateCommand } from "../../../src/budget/command-cost.js";
import { catalogQuery } from "../../../src/catalog/catalog-query.js";
import { registerCommands } from "../../../src/commands/index.js";
import { type FeedFetch, feedFetch, videoRow } from "../../helpers/price-feed-fixtures.js";

// biome-ignore lint/suspicious/noExplicitAny: payloads are checked field by field
type Payload = any;

const SEEDANCE = "bytedance/seedance-2.5/text-to-video";
const EXACT = [
  "--feed-model",
  "clip-2-0",
  "--mode",
  "generate",
  "--resolution",
  "1080p",
  "--audio",
  "on",
  "--duration",
  "10",
];
let tmp: string;
let stdout: string[];
let http: FeedFetch;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-quotes-cmd-"));
  vi.stubEnv("MULTIX_CACHE_DIR", tmp);
  vi.stubEnv("MULTIX_PRICE_FEED", "");
  vi.useFakeTimers({ now: Date.parse("2026-12-15T00:00:00Z"), toFake: ["Date"] });
  http = feedFetch();
  vi.stubGlobal("fetch", http.fetch);
  stdout = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
    stdout.push(a.map(String).join(" "));
  });
});

afterEach(() => {
  run.json = false;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function text(...args: string[]): Promise<string> {
  const program = new Command().name("multix").enablePositionalOptions();
  program.exitOverride();
  registerCommands(program);
  stdout = [];
  await program.parseAsync(["node", "multix", "catalog", ...args]);
  return stdout.join("\n");
}

async function json(...args: string[]): Promise<Payload> {
  run.json = true;
  try {
    return JSON.parse(await text(...args));
  } finally {
    run.json = false;
  }
}

describe("multix catalog quotes", () => {
  it("ranks one exact request and always prints the credit, licence and notice", async () => {
    const payload = await json("quotes", ...EXACT);
    expect(payload.quotes[0]).toMatchObject({ provider: "Atlas Cloud", price_rank: 1 });
    expect(payload.feed.attribution).toMatchObject({ license: "CC BY 4.0" });

    const shown = await text("quotes", ...EXACT);
    expect(shown).toContain("#1 $0.8000  Atlas Cloud");
    expect(shown).toContain("not ranked: for audio off");
    expect(shown).toContain("no USD price (0.14 CNY per second)");
    expect(shown).toContain("Jutsu Studio, jutsustudio.com");
    expect(shown).toContain("https://creativecommons.org/licenses/by/4.0/");
    expect(shown).toContain("not verified by multix");
    // Both answers came from one read of the two files.
    expect(http.calls).toHaveLength(2);
  });

  it("lists changes with the page to check", async () => {
    await json("quotes");
    http.data.video[0] = videoRow({ usdPerSec: 0.2, listed: "0.2 USD per second" });
    await json("quotes", "--refresh");
    const { changes } = await json("quotes", "--changes");
    expect(changes).toMatchObject([
      { kind: "price_increase", from_usd: 0.1, to_usd: 0.2, check_official: true },
    ]);
    expect(await text("quotes", "--changes")).toContain("check on the provider's page: https://");
  });

  it("refuses bad options and reads nothing when turned off", async () => {
    await expect(text("quotes", "--audio", "maybe")).rejects.toThrow(/--audio/);
    await expect(text("quotes", "--duration", "-1")).rejects.toThrow(/--duration/);
    vi.stubEnv("MULTIX_PRICE_FEED", "off");
    expect(await text("quotes")).toContain("turned off by MULTIX_PRICE_FEED");
    expect(http.calls).toEqual([]);
  });
});

describe("multix catalog show", () => {
  it("adds the quotes of the same provider and model id, apart from the rate cards", async () => {
    http.data.video = [
      videoRow({ source: `https://fal.ai/models/${SEEDANCE}` }),
      videoRow({ provider: "WaveSpeed", source: `https://wavespeed.ai/models/${SEEDANCE}` }),
    ];
    const { offering, external_quotes } = await json("show", `fal:${SEEDANCE}`);
    expect(external_quotes.quotes.map((q: Payload) => q.provider)).toEqual(["fal"]);
    expect(external_quotes.feed.attribution.credit).toContain("Jutsu Studio");
    expect(JSON.stringify(offering)).not.toContain("jutsu");
    const without = await json("show", `fal:${SEEDANCE}`, "--no-quotes");
    expect(without.offering).toEqual(offering);
    expect(without.external_quotes).toBeUndefined();
  });
});

describe("display only", () => {
  it("leaves compare, recommend and --max-cost as they were", async () => {
    const request = { view: "compare" as const, task: "video", resolution: "1080p", duration_s: 5 };
    const before = catalogQuery(request, () => true, []);
    const recommended = await json("recommend", "--task", "video");
    http.data.video = [
      videoRow({ usdPerSec: 0.0001, listed: "0.0001 USD per second" }),
      videoRow({
        usdPerSec: 0.0001,
        listed: "0.0001 USD per second",
        source: `https://fal.ai/models/${SEEDANCE}`,
      }),
    ];
    expect((await json("quotes", "--provider", "fal")).total).toBe(2);
    expect(catalogQuery(request, () => true, [])).toEqual(before);
    expect(await json("recommend", "--task", "video")).toEqual(recommended);

    // A quoted model without a rate card stays unknown, so a limit refuses it.
    const unknown = estimateCommand(
      "fal run",
      { input: '{"prompt":"x","duration":5}' },
      { model: "acme/clip-2/text-to-video" },
    );
    expect(unknown.high_usd ?? null).toBeNull();
    expect(() => checkBudget(unknown, 100, "strict")).toThrow();
  });
});
