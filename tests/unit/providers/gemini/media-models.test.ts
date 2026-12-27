/**
 * Gemini media model discovery: paginated Models API reads, canonical ids and
 * deduplication, classification by documented family (media in, text-only
 * and unknown out), the per-key cache with its offline fallback, and the
 * merge with the verified registry. fetch is mocked; no network.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mergeModelViews } from "../../../../src/capabilities/model-views.js";
import {
  discoverGeminiCatalog,
  geminiKeyScope,
} from "../../../../src/commands/agent/gemini-model-discovery.js";
import {
  canonicalGeminiId,
  geminiCommandFor,
  geminiMediaFamily,
  listGeminiMediaModels,
} from "../../../../src/providers/gemini/media-models.js";

const PAGE_1 = {
  models: [
    { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] },
    { name: "models/gemini-2.5-flash-image", displayName: "Nano Banana" },
    { name: "models/gemini-2.5-flash-preview-tts" },
    { name: "models/lyria-4", displayName: "Lyria 4" },
    { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
  ],
  nextPageToken: "p2",
};
const PAGE_2 = {
  models: [
    { name: "models/lyria-4" }, // duplicate across pages
    { name: "models/veo-3.1-generate-preview" },
    { name: "models/gemini-omni-1.1-flash" },
    { name: "models/imagen-4.0-generate-001" },
    { name: "models/gemini-2.5-flash-native-audio-preview-09-2025" },
    { name: "models/gemini-3-pro-preview" }, // text-only, accepts images and audio
    { name: "models/brand-new-family-1" }, // unknown modality
    { name: "models/../evil" },
  ],
};

function server(pages: unknown[], status = 200) {
  const urls: string[] = [];
  const keys: (string | null)[] = [];
  const fn = (async (url: string, init: RequestInit = {}) => {
    urls.push(url);
    keys.push(new Headers(init.headers).get("x-goog-api-key"));
    const token = new URL(url).searchParams.get("pageToken");
    const body = token ? pages[1] : pages[0];
    return new Response(JSON.stringify(status === 200 ? body : { error: { code: status } }), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fn, urls, keys };
}

describe("Gemini media classification", () => {
  it("canonicalises ids and refuses unsafe ones", () => {
    expect(canonicalGeminiId("models/Lyria-4")).toBe("lyria-4");
    expect(canonicalGeminiId("models/../x")).toBeUndefined();
    expect(canonicalGeminiId(42)).toBeUndefined();
  });

  it("routes current Gemini IDs only to compatible commands", () => {
    for (const model of ["gemini-nano-banana-3", "gemini-nano-banana-2.1"]) {
      expect(geminiMediaFamily(model)?.tasks).toEqual(["image", "image-edit"]);
    }
    for (const model of [
      "gemini-helium",
      "gemini-4-neon",
      "gemini-4-hydrogen",
      "gemini-4-carbon",
      "gemini-3.8-flash",
    ]) {
      expect(geminiMediaFamily(model)?.tasks).toEqual(["analysis", "transcription"]);
      expect(geminiCommandFor(model, "analysis")).toBe("gemini analyze");
    }
    expect(geminiMediaFamily("gemini-3x8-flash")).toBeUndefined();
    expect(geminiCommandFor("gemini-transcribe-1", "transcription")).toBe("gemini transcribe");
    expect(geminiCommandFor("gemini-transcribe-1", "analysis")).toBeUndefined();
    for (const id of ["gemini-transcribe-live-1", "gemini-3.5-transcribe-live"]) {
      expect(geminiMediaFamily(id)?.tasks).toEqual(["transcription"]);
      expect(geminiCommandFor(id, "transcription")).toBeUndefined();
    }
    expect(geminiCommandFor("gemini-live-1", "speech")).toBeUndefined();
    expect(geminiMediaFamily("gemini-live-duplex-1")?.output).toBe("audio");
  });

  it("classifies documented media families and leaves text-only models out", () => {
    expect(geminiMediaFamily("lyria-4")?.output).toBe("music");
    expect(geminiMediaFamily("gemini-3-pro-image-preview")?.tasks).toEqual(["image", "image-edit"]);
    expect(geminiMediaFamily("gemini-2.5-pro-preview-tts")?.output).toBe("speech");
    expect(geminiMediaFamily("veo-3.1-generate-preview")?.output).toBe("video");
    expect(geminiMediaFamily("gemini-2.5-flash")).toBeUndefined();
    expect(geminiMediaFamily("gemini-3-pro-preview")).toBeUndefined();
    expect(geminiMediaFamily("gemini-embedding-001")).toBeUndefined();
    expect(geminiMediaFamily("brand-new-family-1")).toBeUndefined();
  });
});

describe("listGeminiMediaModels", () => {
  it("reads every page with the key in a header and dedupes by canonical id", async () => {
    const { fn, urls, keys } = server([PAGE_1, PAGE_2]);
    const listing = await listGeminiMediaModels("disc-key-1", { fetch: fn });
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain("pageToken=p2");
    expect(urls.every((u) => !u.includes("disc-key-1"))).toBe(true);
    expect(keys).toEqual(["disc-key-1", "disc-key-1"]);
    const ids = [...new Set(listing.models.map((m) => m.model))].sort();
    expect(ids).toEqual([
      "gemini-2.5-flash-image",
      "gemini-2.5-flash-native-audio-preview-09-2025",
      "gemini-2.5-flash-preview-tts",
      "gemini-omni-1.1-flash",
      "imagen-4.0-generate-001",
      "lyria-4",
      "veo-3.1-generate-preview",
    ]);
    expect(listing.models.filter((m) => m.model === "lyria-4")).toEqual([
      { provider: "gemini", model: "lyria-4", task: "music", name: "Lyria 4" },
    ]);
    // gemini-2.5-flash, gemini-3-pro-preview, the embedding and the unknown family.
    expect(listing.skipped).toBe(4);
    expect(listing.truncated).toBeUndefined();
  });

  it("reports a list that keeps promising the same page as truncated", async () => {
    const { fn, urls } = server([PAGE_1, { models: [], nextPageToken: "p2" }]);
    const listing = await listGeminiMediaModels("k", { fetch: fn });
    expect(listing.truncated).toBe(true);
    expect(urls.length).toBeLessThanOrEqual(3);
  });

  it("throws on an HTTP error so the caller can fall back", async () => {
    const { fn } = server([PAGE_1], 429);
    await expect(listGeminiMediaModels("k", { fetch: fn })).rejects.toThrow(/429/);
  });
});

describe("discoverGeminiCatalog", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-gemini-disc-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const keys = (value: string) => ({ GEMINI_API_KEY: value }) as NodeJS.ProcessEnv;

  it("is unavailable without a key and unsupported for tasks no media family serves", async () => {
    const none = await discoverGeminiCatalog("music", { dir, keySource: {} });
    expect(none.source).toMatchObject({ provider: "gemini", state: "unavailable" });
    expect(none.source.error).toMatch(/GEMINI_API_KEY/);
    const unsupported = await discoverGeminiCatalog("upscale", { dir, keySource: keys("k") });
    expect(unsupported.source.state).toBe("unsupported");
  });

  it("caches per key (never the key itself) and falls back to the cached copy on an outage", async () => {
    const { fn } = server([PAGE_1, PAGE_2]);
    const fresh = await discoverGeminiCatalog("music", {
      dir,
      keySource: keys("disc-key-1"),
      fetchFn: fn,
    });
    expect(fresh.source.state).toBe("fresh");
    expect(fresh.models.map((m) => m.model)).toEqual(["lyria-4"]);
    const files = fs.readdirSync(dir);
    expect(files).toEqual([`gemini-music-${geminiKeyScope("disc-key-1")}.json`]);
    expect(fs.readFileSync(path.join(dir, files[0] as string), "utf8")).not.toContain("disc-key-1");

    const down = server([PAGE_1], 503).fn;
    const stale = await discoverGeminiCatalog("music", {
      dir,
      keySource: keys("disc-key-1"),
      fetchFn: down,
      refresh: true,
    });
    expect(stale.source.state).toBe("stale");
    expect(stale.models.map((m) => m.model)).toEqual(["lyria-4"]);

    // Another key has its own cache: an outage there has nothing to fall back to.
    const other = await discoverGeminiCatalog("music", {
      dir,
      keySource: keys("disc-key-2"),
      fetchFn: down,
    });
    expect(other.source.state).toBe("unavailable");
  });

  it("merges with the verified registry: discovered is not runnable, unknown is not missing", async () => {
    const { fn } = server([PAGE_1, PAGE_2]);
    const music = await discoverGeminiCatalog("music", {
      dir,
      keySource: keys("k1"),
      fetchFn: fn,
    });
    const views = mergeModelViews("music", [music], "gemini");
    expect(views.find((v) => v.model === "lyria-4")).toMatchObject({
      verified: true,
      listed: true,
      command: "gemini generate-music",
    });
    expect(music.source.scope).toBe("key");
    // A verified model this key does not list is out of this key's reach, not removed.
    const notListed = views.find((v) => v.model === "lyria-3.5");
    expect(notListed).toMatchObject({ listed: false, status: "not-listed-for-key" });
    expect(notListed?.note).toMatch(/key may lack access/);
    expect(notListed?.note).not.toMatch(/removed or renamed/);

    const offline = await discoverGeminiCatalog("music", { dir, keySource: {} });
    const unknown = mergeModelViews("music", [offline], "gemini");
    expect(unknown.find((v) => v.model === "lyria-4")?.listed).toBeNull();

    const video = await discoverGeminiCatalog("video", { dir, keySource: keys("k1"), fetchFn: fn });
    const veo = mergeModelViews("video", [video], "gemini").find(
      (v) => v.model === "veo-3.1-generate-preview",
    );
    expect(veo).toMatchObject({ verified: false, listed: true });
  });

  it("names gemini generate for a new Gemini image id that is not in the static list", () => {
    expect(geminiCommandFor("gemini-4-flash-image", "image")).toBe("gemini generate");
    expect(geminiCommandFor("gemini-4-flash-image", "image-edit")).toBe("gemini image-to-image");
    expect(geminiCommandFor("imagen-4.0-generate-001", "image")).toBeUndefined();
    expect(geminiCommandFor("models/imagen-4.0-generate-001", "image-edit")).toBeUndefined();
  });

  it("names the gemini command that runs a discovered id, and says so when none does", async () => {
    const { fn } = server([PAGE_1, PAGE_2]);
    const image = await discoverGeminiCatalog("image", { dir, keySource: keys("k1"), fetchFn: fn });
    const views = mergeModelViews("image", [image], "gemini");
    expect(views.find((v) => v.model === "gemini-2.5-flash-image")).toMatchObject({
      verified: false,
      listed: true,
      command: "gemini generate",
    });
    expect(views.find((v) => v.model === "gemini-2.5-flash-image")?.note).toMatch(
      /gemini generate takes this id/,
    );
    // Imagen is listed by the key, but no multix command runs it any more.
    const imagen = views.find((v) => v.model === "imagen-4.0-generate-001");
    expect(imagen).toMatchObject({ command: null, listed: true });
    expect(imagen?.note).toBe("no multix command runs this Gemini model");

    const edit = await discoverGeminiCatalog("image-edit", {
      dir,
      keySource: keys("k1"),
      fetchFn: fn,
    });
    expect(
      mergeModelViews("image-edit", [edit], "gemini").find(
        (v) => v.model === "gemini-2.5-flash-image",
      )?.command,
    ).toBe("gemini image-to-image");

    const speech = await discoverGeminiCatalog("speech", {
      dir,
      keySource: keys("k1"),
      fetchFn: fn,
    });
    const speechViews = mergeModelViews("speech", [speech], "gemini");
    expect(speechViews.find((v) => v.model === "gemini-2.5-flash-preview-tts")?.command).toBe(
      "gemini generate-speech",
    );
    expect(
      speechViews.find((v) => v.model === "gemini-2.5-flash-native-audio-preview-09-2025"),
    ).toMatchObject({ command: null, note: "no multix command runs this Gemini model" });

    const video = await discoverGeminiCatalog("video", { dir, keySource: keys("k1"), fetchFn: fn });
    expect(
      mergeModelViews("video", [video], "gemini").find((v) => v.model === "gemini-omni-1.1-flash")
        ?.command,
    ).toBe("gemini generate-video");
  });
});
