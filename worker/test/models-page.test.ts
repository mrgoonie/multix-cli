import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { catalogQuery } from "../../src/catalog/catalog-query.js";
import type { WorkerEnv } from "../src/config.js";
import { HTML_SECURITY_HEADERS } from "../src/http-responses.js";
import { LANGS, messagesFor } from "../src/pages/i18n.js";
import { MODELS_SCRIPT, MODELS_SCRIPT_HASH } from "../src/pages/models-page-script.js";
import {
  FAL_BOOK_KV_KEY,
  SNAPSHOT_KV_KEY,
  buildModelsData,
  liveSnapshot,
} from "../src/routes/models-catalog-data.js";
import { handleModels } from "../src/routes/models-routes.js";

const snapshot = {
  schema: "multix.live-prices/v1" as const,
  fetched_at: "2026-11-19T00:00:00.000Z",
  sources: [
    {
      provider: "atlas",
      url: "https://api.atlascloud.ai/api/v1/models",
      state: "fresh" as const,
      fetched_at: "2026-11-19T00:00:00.000Z",
      count: 2,
    },
  ],
  listings: [
    {
      provider: "atlas",
      model: "acme/listed-video",
      task: "video" as const,
      name: "Acme <b>Video</b>",
      prices: [{ label: "base_price", usd: 0.2, unit: null }],
    },
    { provider: "atlas", model: "acme/unpriced", task: "3d" as const, prices: [] },
  ],
};

describe("models page data", () => {
  const data = buildModelsData(snapshot, new Date("2026-11-19T00:00:00Z"));

  it("keeps verified rate cards, adds listing rows and command rows", () => {
    expect(data.rows.some((r) => r.kind === "verified")).toBe(true);
    expect(
      data.rows.some((r) => r.kind === "catalog" && r.rates.some((x) => x.status === "current")),
    ).toBe(true);
    const listed = data.rows.find((r) => r.id === "atlas:acme/listed-video");
    expect(listed).toMatchObject({
      kind: "listed",
      tasks: ["video"],
      listed: [{ usd: 0.2, unit: null }],
    });
    expect(listed?.price_link).toBeUndefined();
    expect(data.rows.some((r) => r.kind === "command" && r.provider === "leonardo")).toBe(true);
  });

  it("labels every task of every row, so no row is left out of the grouped list", () => {
    const tasks = new Set(data.rows.flatMap((r) => r.tasks));
    expect(tasks).toContain("upscale");
    expect(tasks).toContain("lipsync");
    for (const lang of LANGS) {
      const labels: Record<string, string> = messagesFor(lang).models.client.tasks;
      expect([...tasks].filter((t) => !labels[t])).toEqual([]);
    }
  });

  it("links every row without a price to the provider instead of showing $0", () => {
    for (const r of data.rows) {
      const priced = r.rates.some((x) => x.status === "current") || r.listed.length > 0;
      if (!priced) expect(r.price_link, r.id).toMatch(/^https:\/\//);
      expect(r.listed.every((p) => p.usd > 0)).toBe(true);
    }
    expect(data.rows.find((r) => r.id === "atlas:acme/unpriced")?.price_link).toBe(
      "https://www.atlascloud.ai/pricing/models",
    );
  });

  it("falls back to OpenRouter's price only where the row's own price is unknown", () => {
    const withOr = buildModelsData(
      {
        ...snapshot,
        listings: [
          ...snapshot.listings,
          {
            provider: "openrouter",
            model: "meta/muse-image-2",
            task: "image" as const,
            prices: [{ label: "image_output", usd: 0.0000024, unit: "output image token" }],
          },
          {
            provider: "openrouter",
            model: "acme/listed-video",
            task: "video" as const,
            prices: [{ label: "duration_seconds", usd: 9, unit: "second" }],
          },
        ],
      },
      new Date("2026-11-19T00:00:00Z"),
    );
    expect(withOr.rows.find((r) => r.id === "meta:muse-image-2.0")?.openrouter_fallback).toEqual({
      model: "meta/muse-image-2",
      prices: [{ label: "image_output", usd: 0.0000024, unit: "output image token" }],
      url: "https://openrouter.ai/meta/muse-image-2",
    });
    // The Atlas row has its own listed price: OpenRouter never replaces it.
    expect(
      withOr.rows.find((r) => r.id === "atlas:acme/listed-video")?.openrouter_fallback,
    ).toBeUndefined();
    for (const r of withOr.rows) {
      if (r.openrouter_fallback) {
        expect(
          r.rates.some((x) => x.status === "current"),
          r.id,
        ).toBe(false);
        expect(r.listed, r.id).toEqual([]);
      }
    }
  });

  it("still lists shipped prices when no live snapshot could be read", () => {
    const offline = buildModelsData(undefined);
    expect(offline.sources).toEqual([]);
    expect(offline.rows.filter((r) => r.kind !== "command").length).toBeGreaterThan(100);
  });
});

describe("/models routes", () => {
  const env = {} as WorkerEnv;
  const offlineFetch = (async () =>
    new Response("down", { status: 503 })) as unknown as typeof fetch;

  it("serves the HTML page with the script allowed by hash and the data escaped", async () => {
    const res = await handleModels(new Request("https://mcp.example.com/models?lang=vi"), env, {
      fetch: offlineFetch,
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('id="mx-models-data"');
    expect(body).toContain("Model và <em>giá</em>");
    expect(body).not.toMatch(/<script type="application\/json" id="mx-models-data">[\s\S]*<\/b>/);
    expect(res.headers.get("content-security-policy")).toContain(`'${MODELS_SCRIPT_HASH}'`);
  });

  it("serves JSON with CORS and rejects writes", async () => {
    const res = await handleModels(new Request("https://mcp.example.com/models.json"), env, {
      fetch: offlineFetch,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await res.json()) as { schema: string; rows: unknown[] };
    expect(body.schema).toBe("multix.models-page/v1");
    expect(body.rows.length).toBeGreaterThan(100);
    const post = await handleModels(
      new Request("https://mcp.example.com/models", { method: "POST" }),
      env,
      {},
    );
    expect(post.status).toBe(405);
  });

  it("keeps the CSP hash in sync with the script", () => {
    expect(MODELS_SCRIPT_HASH).toBe(
      `sha256-${createHash("sha256").update(MODELS_SCRIPT).digest("base64")}`,
    );
    expect(HTML_SECURITY_HEADERS["content-security-policy"]).toContain(`'${MODELS_SCRIPT_HASH}'`);
  });
});

describe("live snapshot cache", () => {
  function memoryKv() {
    const store = new Map<string, string>();
    return {
      store,
      get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k) as string) : null),
      put: async (k: string, v: string) => {
        store.set(k, v);
      },
    };
  }
  const now = new Date("2026-11-19T00:00:00Z");

  it("reuses a snapshot from KV without asking providers", async () => {
    const kv = memoryKv();
    kv.store.set(
      SNAPSHOT_KV_KEY,
      JSON.stringify({ ...snapshot, fetched_at: "2026-11-18T22:00:00.000Z" }),
    );
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return new Response("{}", { status: 500 });
    }) as unknown as typeof fetch;
    const snap = await liveSnapshot(fetchFn, undefined, kv as never, now);
    expect(calls).toBe(0);
    expect(snap.listings).toHaveLength(2);
  });

  it("refreshes an old snapshot, keeps the fal book in KV and never stores it in the snapshot", async () => {
    const kv = memoryKv();
    kv.store.set(
      SNAPSHOT_KV_KEY,
      JSON.stringify({ ...snapshot, fetched_at: "2026-11-18T00:00:00.000Z" }),
    );
    const fetchFn = (async (input: string) => {
      const url = String(input);
      if (url.includes("/pricing"))
        return new Response(
          JSON.stringify({
            prices: [{ endpoint_id: "fal-ai/x", unit_price: 0.02, unit: "image", currency: "USD" }],
          }),
        );
      if (url.includes("api.fal.ai"))
        return new Response(
          JSON.stringify({ models: [{ endpoint_id: "fal-ai/x", metadata: {} }], has_more: false }),
        );
      return new Response("{}", { status: 503 });
    }) as unknown as typeof fetch;
    const snap = await liveSnapshot(fetchFn, "k", kv as never, now);
    expect(snap.fetched_at).toBe(now.toISOString());
    expect("fal_prices" in snap).toBe(false);
    expect(JSON.parse(kv.store.get(FAL_BOOK_KV_KEY) as string)["fal-ai/x"].price.usd).toBe(0.02);
    expect(kv.store.get(SNAPSHOT_KV_KEY)).not.toContain("fal_prices");
  });

  it("serves the last good snapshot when every provider fails", async () => {
    const kv = memoryKv();
    kv.store.set(
      SNAPSHOT_KV_KEY,
      JSON.stringify({ ...snapshot, fetched_at: "2026-11-01T00:00:00.000Z" }),
    );
    const down = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    const snap = await liveSnapshot(down, undefined, kv as never, now);
    expect(snap.fetched_at).toBe("2026-11-01T00:00:00.000Z");
  });
});

describe("models page: Kling 4.5 Preview", () => {
  const AT = new Date("2026-12-27T12:00:00Z");
  const listing = {
    ...snapshot,
    listings: [
      {
        provider: "atlas",
        model: "kwaivgi/kling-v4.5-preview/text-to-video",
        task: "video" as const,
        prices: [{ label: "base_price", usd: 0.06, unit: "second" }],
      },
    ],
  };
  const data = buildModelsData(listing, AT);
  const ids = [
    "fal:kling/v4.5-preview/text-to-video",
    "fal:kling/v4.5-preview/image-to-video",
    "fal:kling/v4.5-preview/draft-to-video",
    "atlas:kwaivgi/kling-v4.5-preview/text-to-video",
    "atlas:kwaivgi/kling-v4.5-preview/image-to-video",
    "atlas:kwaivgi/kling-v4.5-preview/draft-complete",
    "fal:kling/v4.5-preview/reference-to-video",
  ];

  it("agrees with the catalogue on ids and keeps list, estimate and listing apart", () => {
    const offerings = catalogQuery(
      { view: "models", family: "kling-v4.5-preview", at: AT },
      () => false,
      [],
    ).offerings as Array<{ id: string; rates: Array<{ id: string }> }>;
    expect(offerings.map((o) => o.id).sort()).toEqual([...ids].sort());
    for (const id of ids) {
      const row = data.rows.find((r) => r.id === id);
      const offering = offerings.find((o) => o.id === id);
      expect(row, id).toMatchObject({ kind: "verified", preview: true });
      expect(row?.rates.map((r) => r.id)).toEqual(offering?.rates.map((r) => r.id));
      const basis = id.startsWith("fal:") ? "list" : "estimated";
      expect(row?.rates.every((r) => r.basis === basis && r.status === "current")).toBe(true);
      expect(row?.price_link).toBeUndefined();
    }
    // The listing's figure stays a provider-listed figure next to the rate cards.
    expect(data.rows.find((r) => r.id === ids[3])?.listed).toEqual([
      { label: "base_price", usd: 0.06, unit: "second" },
    ]);
  });

  it("marks stale prices instead of showing them as current", () => {
    const later = buildModelsData(undefined, new Date("2027-09-01T00:00:00Z"));
    const row = later.rows.find((r) => r.id === ids[0]);
    expect(row?.rates.every((r) => r.status === "stale")).toBe(true);
    expect(row?.price_link).toMatch(/^https:\/\//);
  });
});
