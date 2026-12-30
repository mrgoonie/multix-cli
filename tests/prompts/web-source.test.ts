import { describe, expect, it } from "vitest";
import { classifyError } from "../../src/core/error-classify.js";
import type { FetchLike } from "../../src/core/redirect-fetch.js";
import { mediaCandidates, publishedPrompt } from "../../src/prompts/sources/anymd-markdown.js";
import { createPublicLookup, isPublicAddress } from "../../src/prompts/sources/fetch-media-node.js";
import { assertPublicUrl, fetchMedia, sniffMedia } from "../../src/prompts/sources/fetch-media.js";
import { resolveUrlSource } from "../../src/prompts/sources/web-source.js";

const bytes = (head: number[] | string) => {
  const out = new Uint8Array(32);
  out.set(typeof head === "string" ? new TextEncoder().encode(head) : head);
  return out;
};
const PNG = bytes([0x89, 0x50, 0x4e, 0x47]);
const JPEG = bytes([0xff, 0xd8, 0xff]);
const MP4 = bytes("\0\0\0\x18ftypisom");

interface Call {
  url: string;
  init?: RequestInit;
}

function fake(routes: Record<string, () => Response>) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const route = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
    if (!route) throw new Error(`unexpected fetch: ${url}`);
    return route[1]();
  };
  return { fetch, calls };
}

const ANYMD = "https://anymd.cc/api/v1/convert";
const page =
  (content: string, extra: Record<string, unknown> = {}) =>
  () =>
    Response.json({ content, title: "Post", author: "@someone", ...extra });
const file = (body: Uint8Array) => () => new Response(body as Uint8Array<ArrayBuffer>);

describe("resolveUrlSource", () => {
  it("takes the video of an X post, not its thumbnail, and asks AnyMD for nothing extra", async () => {
    const { fetch, calls } = fake({
      [ANYMD]: page(
        "Prompt: a slow dolly shot of a neon street at night\n\n![Thumbnail](https://pbs.twimg.com/t.jpg)\n[Video (15s)](https://video.twimg.com/v/a.mp4?tag=1)",
      ),
      "https://video.twimg.com/": file(MP4),
    });
    const result = await resolveUrlSource("https://x.com/a/status/1#frag", {
      apiKey: "amd_test",
      fetch,
    });

    expect(result.media).toEqual([{ kind: "video", mime: "video/mp4", bytes: MP4 }]);
    expect(result.source).toMatchObject({
      type: "social",
      platform: "x",
      url: "https://x.com/a/status/1",
      author: "@someone",
      title: "Post",
    });
    expect(result.source.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.source_prompt).toBe("a slow dolly shot of a neon street at night");
    expect(result.warnings).toEqual([]);
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({
      save: false,
      expandThread: false,
      includeComments: false,
      analyzeImages: false,
      downloadVideo: false,
      analyzeVideo: false,
      maxCredits: 10,
    });
    expect(new Headers(calls[1]?.init?.headers).has("authorization")).toBe(false);
  });

  it("falls back to the still when the video cannot be downloaded", async () => {
    const { fetch } = fake({
      [ANYMD]: page(
        "![Post image](<https://cdn.instagram.com/p.jpg?x=1>)\n[Video](<https://cdn.instagram.com/v.mp4?sig=secret>)",
      ),
      "https://cdn.instagram.com/v.mp4": () => new Response("gone", { status: 403 }),
      "https://cdn.instagram.com/p.jpg": file(JPEG),
    });
    const result = await resolveUrlSource("https://www.instagram.com/reel/x/", {
      apiKey: "amd_test",
      fetch,
    });

    expect(result.media.map((m) => m.kind)).toEqual(["image"]);
    expect(result.warnings).toEqual(["Could not download a video from cdn.instagram.com"]);
    expect(JSON.stringify(result.warnings)).not.toContain("secret");
  });

  it("returns text only for a page without media", async () => {
    const { fetch } = fake({ [ANYMD]: page("Just words about lighting.", { author: null }) });
    const result = await resolveUrlSource("https://blog.example.com/post", {
      apiKey: "amd_test",
      fetch,
    });
    expect(result.source).toMatchObject({ type: "web" });
    expect(result.source.author).toBeUndefined();
    expect(result.media).toEqual([]);
    expect(result.text).toBe("Just words about lighting.");
    expect(result.warnings).toHaveLength(1);
  });

  it("downloads a direct media URL without AnyMD or a key", async () => {
    const { fetch, calls } = fake({ "https://example.com/a.png": file(PNG) });
    const result = await resolveUrlSource("https://example.com/a.png", { fetch });
    expect(result.media[0]?.mime).toBe("image/png");
    expect(result.source.type).toBe("url");
    expect(calls).toHaveLength(1);
  });

  it("needs a key for pages and explains empty_content", async () => {
    const { fetch, calls } = fake({
      [ANYMD]: () =>
        Response.json({ error: { code: "empty_content", message: "x" } }, { status: 422 }),
    });
    await expect(resolveUrlSource("https://tiktok.com/@a/video/1", { fetch })).rejects.toThrow(
      "ANYMD_API_KEY",
    );
    expect(calls).toHaveLength(0);
    await expect(
      resolveUrlSource("https://tiktok.com/@a/video/1", { fetch, apiKey: "amd_test" }),
    ).rejects.toThrow("TikTok");
  });
});

describe("download safety", () => {
  it.each([
    "http://example.com/a.png",
    "https://localhost/a.png",
    "https://127.0.0.1/a.png",
    "https://[::1]/a.png",
    "https://2130706433/a.png",
    "https://intranet/a.png",
    "https://db.internal/a.png",
    "https://user:pw@example.com/a.png",
    "https://example.com:8443/a.png",
    "file:///etc/passwd",
  ])("refuses %s", (url) => {
    expect(() => assertPublicUrl(url)).toThrow();
  });

  it("checks every redirect hop before requesting it", async () => {
    const { fetch, calls } = fake({
      "https://example.com/": () =>
        new Response(null, { status: 302, headers: { location: "https://169.254.169.254/x" } }),
    });
    await expect(fetchMedia("https://example.com/a.png", { fetch })).rejects.toThrow("public host");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init?.redirect).toBe("manual");
  });

  it("caps the size and refuses content that is not the expected media", async () => {
    const big = fake({ "https://example.com/": file(PNG) });
    await expect(
      fetchMedia("https://example.com/a.png", { fetch: big.fetch, maxBytes: 8 }),
    ).rejects.toThrow("larger than");
    const html = fake({ "https://example.com/": () => new Response("<html></html>") });
    await expect(
      fetchMedia("https://example.com/a.png", { fetch: html.fetch, expected: "image" }),
    ).rejects.toThrow("not image");
  });

  it("decides the type by the bytes", () => {
    expect(sniffMedia(bytes("ID3"), "audio")).toEqual({ kind: "audio", mime: "audio/mpeg" });
    expect(sniffMedia(bytes("\0\0\0\x18ftypM4A "))).toEqual({ kind: "audio", mime: "audio/mp4" });
    expect(sniffMedia(bytes("GIF89a"))).toBeUndefined();
    expect(sniffMedia(bytes([0xff, 0xfe]), "video")).toBeUndefined();
  });

  it("refuses names that resolve to a private address", async () => {
    for (const address of ["10.0.0.1", "127.0.0.1", "::1", "fd00::1", "::ffff:192.168.0.1"]) {
      expect(isPublicAddress(address)).toBe(false);
    }
    expect(isPublicAddress("93.184.216.34")).toBe(true);
    expect(isPublicAddress("2606:2800:220:1:248:1893:25c8:1946")).toBe(true);

    const resolve = ((_host: string, _opts: unknown, cb: (...args: unknown[]) => void) =>
      cb(null, [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.1", family: 4 },
      ])) as unknown as Parameters<typeof createPublicLookup>[0];
    const error = await new Promise((done) => {
      createPublicLookup(resolve)("rebind.example.com", {}, (err) => done(err));
    });
    expect(error).toMatchObject({ code: "EBLOCKEDADDRESS" });
  });
});

describe("AnyMD Markdown", () => {
  const base = "https://blog.example.com/p";

  it("skips avatars, icons, code examples and ordinary links", () => {
    const markdown = [
      "![avatar](https://pbs.twimg.com/profile_images/1/a.jpg)",
      "![logo](https://example.com/l.png)",
      "[read more](https://example.com/page.png)",
      "```",
      "![x](https://example.com/code.png)",
      "```",
      "[![](/img/hero.png)](https://example.com/)",
    ].join("\n");
    expect(mediaCandidates(markdown, base).map((c) => c.url)).toEqual([
      "https://blog.example.com/img/hero.png",
    ]);
  });

  it.each([
    ["**Prompt:** a watercolor fox in morning fog", "a watercolor fox in morning fog"],
    ["## Prompt\n\n```\na watercolor fox in morning fog\n```", "a watercolor fox in morning fog"],
    ["Prompt 👇\n\na watercolor fox in morning fog\n\nbye", "a watercolor fox in morning fog"],
    ["Full prompt:\n> a watercolor fox\n> in morning fog", "a watercolor fox\nin morning fog"],
    ["Prompt engineering is a skill worth learning well.", undefined],
    ["## Prompt\n\nThis section talks about prompting.", undefined],
  ])("reads the published prompt of %j", (markdown, expected) => {
    expect(publishedPrompt(markdown)).toBe(expected);
  });
});

describe("an article's main image", () => {
  const markdown = "![Figure](https://example.org/wiki/File:Figure.jpg)";
  const cover = "https://img.example.org/main.jpg";

  it("comes before images of the text, which may be file pages", () => {
    expect(mediaCandidates(markdown, "https://example.org/a", cover, true)[0]?.url).toBe(cover);
    expect(mediaCandidates(markdown, "https://example.org/a", cover)[0]?.url).not.toBe(cover);
  });
});

describe("an AnyMD refusal", () => {
  it("tells a low credit cap from an empty quota", async () => {
    for (const [code, message] of [
      ["credit_limit", /costs more credits than one read may spend/],
      ["quota_exceeded", /monthly credit quota is exhausted/],
    ] as const) {
      const fetch: FetchLike = async () =>
        new Response(JSON.stringify({ error: { code } }), { status: 402 });
      const error = await resolveUrlSource("https://www.instagram.com/reel/x/", {
        apiKey: "amd_test",
        fetch,
      }).catch((e: unknown) => e);
      expect((error as Error).message).toMatch(message);
      expect(classifyError(error).code).toBe("QUOTA_EXCEEDED");
    }
  });
});
