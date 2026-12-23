import { describe, expect, it } from "vitest";
import type { ProviderKeys } from "../src/provider-secret-names.js";
import { fetchProviderBalances } from "../src/usage/provider-balances.js";
import { jsonResponse, mockFetch, route } from "./helpers.js";

const NOW = Date.UTC(2026, 9, 26, 12);
const OPENROUTER_KEY = "sk-or-v1-secret-value-0123456789";
const ELEVENLABS_KEY = "sk_elevenlabs_secret_value_0123";

const openRouterOk = route("GET", /^https:\/\/openrouter\.ai\/api\/v1\/credits$/, () =>
  jsonResponse({ data: { total_credits: 25, total_usage: 7.5 } }),
);
const elevenLabsOk = route("GET", /^https:\/\/api\.elevenlabs\.io\/v1\/user\/subscription$/, () =>
  jsonResponse({ character_count: 1200, character_limit: 10000, tier: "starter" }),
);

describe("fetchProviderBalances", () => {
  it("reads OpenRouter credits and the ElevenLabs quota with the saved keys", async () => {
    const { fetch, calls } = mockFetch(openRouterOk, elevenLabsOk);
    const balances = await fetchProviderBalances(
      { OPENROUTER_API_KEY: OPENROUTER_KEY, ELEVENLABS_API_KEY: ELEVENLABS_KEY },
      fetch,
      NOW,
    );
    expect(balances).toEqual([
      {
        provider: "elevenlabs",
        status: "ok",
        checkedAt: NOW,
        kind: "subscription_quota",
        unit: "characters",
        remaining: 8800,
        used: 1200,
        limit: 10000,
        detail: null,
        observedAt: NOW,
        source: "api.elevenlabs.io/v1/user/subscription",
        keySavedAt: null,
      },
      {
        provider: "openrouter",
        status: "ok",
        checkedAt: NOW,
        kind: "cash",
        unit: "USD",
        remaining: 17.5,
        used: 7.5,
        limit: 25,
        detail: null,
        observedAt: NOW,
        source: "openrouter.ai/api/v1/credits",
        keySavedAt: null,
      },
    ]);
    const byHost = Object.fromEntries(calls.map((c) => [new URL(c.url).host, c.headers]));
    expect(byHost["openrouter.ai"]?.authorization).toBe(`Bearer ${OPENROUTER_KEY}`);
    expect(byHost["api.elevenlabs.io"]?.["xi-api-key"]).toBe(ELEVENLABS_KEY);
  });

  it("maps refused keys to forbidden and other failures to error without echoing the provider", async () => {
    const leaky = `{"error":"invalid key ${ELEVENLABS_KEY}"}`;
    const refused = mockFetch(
      route("GET", /elevenlabs/, () => new Response(leaky, { status: 401 })),
      route("GET", /openrouter/, () => new Response(`boom ${OPENROUTER_KEY}`, { status: 500 })),
    );
    const balances = await fetchProviderBalances(
      { OPENROUTER_API_KEY: OPENROUTER_KEY, ELEVENLABS_API_KEY: ELEVENLABS_KEY },
      refused.fetch,
      NOW,
    );
    expect(balances.map((b) => [b.provider, b.status])).toEqual([
      ["elevenlabs", "forbidden"],
      ["openrouter", "error"],
    ]);
    for (const b of balances) {
      expect(b).toMatchObject({ kind: null, remaining: null, used: null, limit: null });
    }
    const text = JSON.stringify(balances);
    expect(text).not.toContain(ELEVENLABS_KEY);
    expect(text).not.toContain(OPENROUTER_KEY);
    expect(text).not.toContain("invalid key");
  });

  it("reports unreachable providers and unexpected answers as errors", async () => {
    const failing = async (input: string): Promise<Response> => {
      if (input.includes("openrouter")) throw new TypeError("network down");
      return jsonResponse({ character_count: "lots" });
    };
    const balances = await fetchProviderBalances(
      { OPENROUTER_API_KEY: OPENROUTER_KEY, ELEVENLABS_API_KEY: ELEVENLABS_KEY },
      failing,
      NOW,
    );
    expect(balances).toMatchObject([
      { provider: "elevenlabs", status: "error", detail: "The provider sent an unexpected answer" },
      { provider: "openrouter", status: "error", detail: "The provider could not be reached" },
    ]);
  });

  it.each<[string, ProviderKeys, RegExp, unknown, Record<string, string>, object]>([
    [
      "fal",
      { FAL_KEY: "fal-id:secret" },
      /^https:\/\/api\.fal\.ai\/v1\/account\/billing\?expand=credits$/,
      { username: "me", credits: { current_balance: 24.5, currency: "USD" } },
      { authorization: "Key fal-id:secret" },
      { kind: "cash", unit: "USD", remaining: 24.5, source: "api.fal.ai/v1/account/billing" },
    ],
    [
      "fish",
      { FISH_API_KEY: "k1" },
      /^https:\/\/api\.fish\.audio\/wallet\/self\/api-credit$/,
      { credit: "9981.272641896667" },
      { authorization: "Bearer k1" },
      { kind: "cash", unit: "USD", remaining: 9981.272641896667 },
    ],
    [
      "heygen",
      { HEYGEN_API_KEY: "k1" },
      /^https:\/\/api\.heygen\.com\/v3\/users\/me$/,
      { data: { email: "a@b.c", wallet: { currency: "usd", remaining_balance: 125.5 } } },
      { "x-api-key": "k1" },
      { kind: "cash", unit: "USD", remaining: 125.5 },
    ],
    [
      "heygen",
      { HEYGEN_API_KEY: "k1" },
      /heygen/,
      { data: { wallet: null, usage_based: { remaining_credits: 4426.9 } } },
      { "x-api-key": "k1" },
      { kind: "credits", unit: "credits", remaining: 4426.9 },
    ],
    [
      "runway",
      { RUNWAYML_API_SECRET: "k1" },
      /^https:\/\/api\.dev\.runwayml\.com\/v1\/organization$/,
      { creditBalance: 900 },
      { authorization: "Bearer k1", "x-runway-version": "2024-11-06" },
      { kind: "credits", unit: "credits", remaining: 900 },
    ],
    [
      "sume",
      { SUME_API_KEY: "k1" },
      /^https:\/\/api\.sume\.com\/v1\/balance$/,
      { data: { balance: { available_credits: 12480 } } },
      { authorization: "Bearer k1" },
      { kind: "credits", unit: "credits", remaining: 12480 },
    ],
    [
      "topview",
      { TOPVIEW_API_KEY: "k1", TOPVIEW_UID: "u1" },
      /^https:\/\/api\.topview\.ai\/user\/credit\/detail$/,
      { code: "200", result: { remainCredit: 7, apiKeyMap: { "leaked-key": [] } } },
      { authorization: "Bearer k1", "topview-uid": "u1" },
      { kind: "credits", unit: "credits", remaining: 7 },
    ],
    [
      "vieneu",
      { VIENEU_API_KEY: "k1" },
      /^https:\/\/api\.vieneu\.io\/api\/v1\/balance$/,
      { remaining: 15000, spendableTokens: 20000 },
      { authorization: "Bearer k1" },
      { kind: "subscription_quota", unit: "tokens", remaining: 20000 },
    ],
    [
      "wavespeed",
      { WAVESPEED_API_KEY: "k1" },
      /^https:\/\/api\.wavespeed\.ai\/api\/v3\/balance$/,
      { code: 200, data: { balance: 50.25 } },
      { authorization: "Bearer k1" },
      { kind: "cash", unit: "USD", remaining: 50.25 },
    ],
  ])(
    "reads the documented balance of %s",
    async (provider, keys, url, answer, headers, expected) => {
      const { fetch, calls } = mockFetch(route("GET", url, () => jsonResponse(answer)));
      const balances = await fetchProviderBalances(keys, fetch, NOW);
      expect(balances).toEqual([
        expect.objectContaining({ provider, status: "ok", used: null, limit: null, ...expected }),
      ]);
      expect(calls[0]?.headers).toMatchObject(headers);
      expect(JSON.stringify(balances)).not.toMatch(/k1|leaked-key|a@b\.c|fal-id/);
    },
  );

  it("reports a missing amount as an error, never as 0", async () => {
    const { fetch } = mockFetch(route("GET", /./, () => jsonResponse({ data: null, credit: "" })));
    const balances = await fetchProviderBalances(
      { FAL_KEY: "k", FISH_API_KEY: "k", HEYGEN_API_KEY: "k", SUME_API_KEY: "k" },
      fetch,
      NOW,
    );
    expect(balances.map((b) => [b.status, b.remaining])).toEqual(
      Array.from({ length: 4 }, () => ["error", null]),
    );
  });

  it("does not follow a redirect with the key", async () => {
    const inits: (RequestInit | undefined)[] = [];
    const fetch = async (_input: string, init?: RequestInit) => {
      inits.push(init);
      return new Response(null, { status: 302, headers: { location: "https://evil.test/" } });
    };
    const [balance] = await fetchProviderBalances({ OPENROUTER_API_KEY: "k" }, fetch, NOW);
    expect(inits.map((i) => i?.redirect)).toEqual(["manual"]);
    expect(balance).toMatchObject({ status: "error", detail: "The provider answered HTTP 302" });
  });

  it("asks nothing of a skipped provider or of TopView without its account ID", async () => {
    const { fetch, calls } = mockFetch();
    const balances = await fetchProviderBalances(
      { OPENROUTER_API_KEY: "k", TOPVIEW_API_KEY: "k" },
      fetch,
      NOW,
      { skip: ["openrouter"], savedAt: { TOPVIEW_API_KEY: 5 } },
    );
    expect(calls).toHaveLength(0);
    expect(balances).toMatchObject([{ provider: "topview", status: "no_key", keySavedAt: 5 }]);
  });

  it("bounds every request with a timeout", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const fetch = async (_input: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return jsonResponse({ data: { total_credits: 1, total_usage: 0 } });
    };
    await fetchProviderBalances({ OPENROUTER_API_KEY: OPENROUTER_KEY }, fetch, NOW);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  it("lists other keyed providers as unsupported once each and omits providers without a key", async () => {
    const { fetch, calls } = mockFetch();
    const balances = await fetchProviderBalances(
      {
        GEMINI_API_KEY: "AIza-secret",
        REPLICATE_API_TOKEN: "r8_one",
        REPLICATE_API_KEY: "r8_two",
        CLOUDFLARE_ACCOUNT_ID: "acct",
        ATLASCLOUD_API_KEY: "  ",
      },
      fetch,
      NOW,
    );
    expect(calls).toHaveLength(0);
    expect(balances.map((b) => [b.provider, b.status])).toEqual([
      ["gemini", "unsupported"],
      ["replicate", "unsupported"],
    ]);
    expect(await fetchProviderBalances({}, fetch, NOW)).toEqual([]);
  });
});
