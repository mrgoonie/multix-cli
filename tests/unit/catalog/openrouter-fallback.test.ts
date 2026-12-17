import { afterEach, describe, expect, it, vi } from "vitest";
import type { LiveListing } from "../../../src/catalog/live-listings.js";
import {
  bookListings,
  candidateIds,
  normalizeModelId,
  oldestRead,
  openRouterFallback,
  openRouterIndex,
  partialDetail,
  readOpenRouterPrices,
  refreshBook,
} from "../../../src/catalog/openrouter-fallback.js";

const price = [{ label: "image_output", usd: 0.00003, unit: "output image token" }];
const or = (model: string, prices = price): LiveListing => ({
  provider: "openrouter",
  model,
  task: "image",
  prices,
});

describe("normalizeModelId", () => {
  it("lowercases and drops a .0 that ends a version number only", () => {
    expect(normalizeModelId("Muse-Image-2.0")).toBe("muse-image-2");
    expect(normalizeModelId("qwen-image-3.0-pro")).toBe("qwen-image-3-pro");
    expect(normalizeModelId("model-2.0.1")).toBe("model-2.0.1");
    expect(normalizeModelId("veo-3.1")).toBe("veo-3.1");
    expect(normalizeModelId("flux-2.05")).toBe("flux-2.05");
  });
});

describe("candidateIds", () => {
  it("uses a vendor-prefixed id as is (with known vendor aliases) and the provider's vendor", () => {
    expect(candidateIds("replicate", "google/veo-3.1")).toEqual(["google/veo-3.1"]);
    expect(candidateIds("iteracompute", "gemini/gemini-x")).toEqual(["google/gemini-x"]);
    expect(candidateIds("meta", "muse-image-2.0")).toEqual(["meta/muse-image-2.0"]);
    expect(candidateIds("byteplus", "seedance-2.0")).toEqual([
      "bytedance/seedance-2.0",
      "bytedance-seed/seedance-2.0",
    ]);
    expect(candidateIds("wavespeed", "plain-model")).toEqual([]);
  });
});

describe("openRouterFallback", () => {
  const index = openRouterIndex([
    or("meta/muse-image-2"),
    or("meta/muse-image-2:free", []),
    or("openai/gpt-image-2.6-flare"),
    or("openai/gpt-image-2.6-flare:batch"),
    or("acme/twin-1"),
    or("acme/Twin-1.0"),
    or("acme/unpriced", []),
    { provider: "fal", model: "google/veo-3.1", task: "video", prices: price },
  ]);

  it("matches by id after normalizing case and .0, with the OpenRouter page", () => {
    expect(openRouterFallback(index, "meta", "muse-image-2.0")).toEqual({
      model: "meta/muse-image-2",
      prices: price,
      url: "https://openrouter.ai/meta/muse-image-2",
    });
    expect(openRouterFallback(index, "iteracompute", "openai/GPT-Image-2.6-flare")?.model).toBe(
      "openai/gpt-image-2.6-flare",
    );
  });

  it("never matches by loose name, ambiguity, variants, unpriced or non-OpenRouter listings", () => {
    expect(openRouterFallback(index, "meta", "muse-image")).toBeUndefined();
    expect(openRouterFallback(index, "meta", "muse-image-2-pro")).toBeUndefined();
    expect(openRouterFallback(index, "wavespeed", "muse-image-2")).toBeUndefined();
    expect(openRouterFallback(index, "replicate", "acme/twin-1")).toBeUndefined();
    expect(openRouterFallback(index, "replicate", "acme/unpriced")).toBeUndefined();
    expect(openRouterFallback(index, "replicate", "google/veo-3.1")).toBeUndefined();
    expect(openRouterFallback(index, "openrouter", "meta/muse-image-2")).toBeUndefined();
  });

  it("refuses two candidates that name different OpenRouter models", () => {
    const both = openRouterIndex([or("bytedance/seedance-9"), or("bytedance-seed/seedance-9")]);
    expect(openRouterFallback(both, "byteplus", "seedance-9")).toBeUndefined();
    const one = openRouterIndex([or("bytedance-seed/seedance-9")]);
    expect(openRouterFallback(one, "byteplus", "seedance-9")?.model).toBe(
      "bytedance-seed/seedance-9",
    );
  });
});

describe("refreshBook", () => {
  const read = (at: string, parts: Array<[string, boolean, LiveListing[]]>) => ({
    fetched_at: at,
    parts: parts.map(([key, ok, listings]) => ({
      key,
      ok,
      listings,
      ...(ok ? {} : { detail: "HTTP 503" }),
    })),
  });
  const week = 7 * 24 * 60 * 60 * 1000;

  it("replaces listings read now and keeps a failed listing's copy with its own read time", () => {
    const first = refreshBook(
      undefined,
      read("2026-12-01T00:00:00.000Z", [
        ["image", true, [or("meta/muse-image-2")]],
        ["video", true, [or("meta/muse-video-2")]],
      ]),
      week,
    );
    const second = refreshBook(
      first.book,
      read("2026-12-03T00:00:00.000Z", [
        ["image", true, [or("meta/muse-image-3")]],
        ["video", false, []],
      ]),
      week,
    );
    expect(second.failed).toEqual(["video"]);
    expect(second.detail).toBe("HTTP 503");
    expect(second.book.video?.fetched_at).toBe("2026-12-01T00:00:00.000Z");
    // A model the image listing dropped is not brought back from the old copy.
    expect(bookListings(second.book).map((l) => l.model)).toEqual([
      "meta/muse-image-3",
      "meta/muse-video-2",
    ]);
    expect(oldestRead(second.book)).toBe("2026-12-01T00:00:00.000Z");
    expect(partialDetail(second.failed, second.detail)).toBe(
      "OpenRouter listing(s) unavailable: video (HTTP 503)",
    );
  });

  it("ages a listing that keeps failing out after the limit, however often it is refreshed", () => {
    let book = refreshBook(
      undefined,
      read("2026-12-01T00:00:00.000Z", [["video", true, [or("meta/muse-video-2")]]]),
      week,
    ).book;
    for (const day of ["03", "05", "07"]) {
      book = refreshBook(
        book,
        read(`2026-12-${day}T00:00:00.000Z`, [["video", false, []]]),
        week,
      ).book;
      expect(book.video?.fetched_at).toBe("2026-12-01T00:00:00.000Z");
    }
    book = refreshBook(book, read("2026-12-09T00:00:00.000Z", [["video", false, []]]), week).book;
    expect(book.video).toBeUndefined();
  });
});

describe("readOpenRouterPrices", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("still bounds each read where AbortSignal.any is missing (Node 20.0-20.2)", async () => {
    const real = AbortSignal;
    vi.stubGlobal(
      "AbortSignal",
      Object.assign(Object.create(real), { timeout: real.timeout.bind(real), any: undefined }),
    );
    const signals: Array<AbortSignal | null | undefined> = [];
    const read = await readOpenRouterPrices((async (
      _u: string | URL | Request,
      init?: RequestInit,
    ) => {
      signals.push(init?.signal);
      return new Response(
        JSON.stringify({ data: [{ id: "meta/muse-image-2", pricing: { image_output: "1" } }] }),
      );
    }) as typeof fetch);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s instanceof real)).toBe(true);
    expect(read.parts.find((p) => p.key === "image")?.ok).toBe(true);
  });
});
