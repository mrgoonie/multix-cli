/** Showing stored files in the browser: what is sent, as what, and to whom. */

import { describe, expect, it } from "vitest";
import { MAX_THUMBNAIL_BYTES, byteRange, previewOf } from "../src/library/preview-types.js";
import { storageBindingOf } from "../src/library/storage-binding.js";
import CLIENT_ASSETS from "../src/pages/client-assets.json";
import { SETTINGS } from "./library-helpers.js";
import { librarySetup } from "./library-rest.js";
import { githubFetch, newBrowser } from "./oauth-harness.js";

const MIB = 1024 * 1024;
const encode = (value: string) => new TextEncoder().encode(value);

async function setup() {
  const w = await librarySetup();
  await w.a.connect(SETTINGS);
  const bindingId = (await storageBindingOf(SETTINGS)).id;
  const { index } = w.core(w.a.userId);
  const put = (name: string, mime: string | null, body = name, bytes?: number) => {
    const key = `multix/p/${name}`;
    w.s3.objects.set(`media/${key}`, { body: encode(body), mime, storedAt: 1 });
    return index.record({
      bindingId,
      key,
      name,
      ...(mime === null ? {} : { mime }),
      bytes: bytes ?? encode(body).byteLength,
      source: "uploaded",
      storedAt: 1,
    }).assetId;
  };
  const preview = (id: string, headers: Record<string, string> = {}, browser = w.a.browser) =>
    browser.request(`/dashboard/library/${id}/preview`, { headers });
  const detail = async (id: string) =>
    (await w.a.browser.request(`/dashboard/library?file=${id}`)).text();
  return { ...w, put, preview, detail };
}

describe("files sent to the viewer", () => {
  it.each([
    ["a.png", "image/png", "image", "image/png"],
    ["a.mp4", "video/mp4", "video", "video/mp4"],
    ["a.mov", "video/quicktime", "video", "video/mp4"],
    ["a.mp3", "audio/mpeg", "audio", "audio/mpeg"],
    ["a.glb", "model/gltf-binary", "model", "model/gltf-binary"],
    ["b.glb", "application/octet-stream", "model", "model/gltf-binary"],
    ["a.pdf", "application/pdf", "pdf", "application/pdf"],
    ["a.md", "text/markdown", "markdown", "text/plain; charset=utf-8"],
    ["a.srt", "application/x-subrip", "transcript", "text/plain; charset=utf-8"],
    ["a.vtt", "text/vtt", "transcript", "text/plain; charset=utf-8"],
    ["a.json", "application/json; charset=utf-8", "text", "text/plain; charset=utf-8"],
  ])("sends %s (%s) for the %s viewer", async (name, mime, family, type) => {
    const w = await setup();
    // Whatever the bytes are, the type is ours and the page they make can do nothing.
    const id = w.put(name, mime, "<script>alert(1)</script>");
    const response = await w.preview(id);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<script>alert(1)</script>");
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": type,
      "content-disposition": "inline",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "same-origin",
      "accept-ranges": "bytes",
    });
    const html = await w.detail(id);
    expect(html).toMatch(
      new RegExp(`data-file="[^"]*family[^\\w"]*(?:quot|34);:[^\\w"]*(?:quot|34);${family}&`),
    );
    expect(html).toContain("data-full");
  });

  it("only offers to download files that can run code or that no viewer knows", async () => {
    const w = await setup();
    const files: [string, string | null][] = [
      ["a.svg", "image/svg+xml"],
      ["a.html", "text/html"],
      ["b.html", null],
      ["a.xml", "application/xml"],
      ["a.xhtml", "application/xhtml+xml"],
      ["a.js", "text/javascript"],
      ["a.fbx", "application/octet-stream"],
      // The stored type counts, not a harmless name.
      ["fake.png", "text/html"],
      ["constructor", "constructor"],
    ];
    for (const [name, mime] of files) {
      const id = w.put(name, mime);
      expect((await w.preview(id)).status, name).toBe(404);
      const html = await w.detail(id);
      expect(html).not.toContain("data-full");
      expect(html).not.toMatch(/<(?:img|video|audio|iframe)\b/);
      expect(html).toContain(`/dashboard/library/${id}/open`);
    }
  });

  it("does not load files that would fill the browser's memory", async () => {
    const w = await setup();
    expect((await w.preview(w.put("a.pdf", "application/pdf", "x", 61 * MIB))).status).toBe(404);
    expect((await w.preview(w.put("a.glb", "model/gltf-binary", "x", 101 * MIB))).status).toBe(404);
    // Video plays while it loads.
    const video = { name: "a.mp4", mime: "video/mp4", bytes: 9000 * MIB, status: "ready" };
    expect(previewOf(video)?.family).toBe("video");
    expect(previewOf({ ...video, status: "pending" })).toBeNull();
    // A large picture can be opened, but the grid does not load it.
    const large = w.put("large.png", "image/png", "x", MAX_THUMBNAIL_BYTES + 1);
    const grid = await (await w.a.browser.request("/dashboard/library")).text();
    expect(grid).not.toMatch(new RegExp(`<img[^>]*${large}`));
  });

  it("says when the bucket no longer has a file", async () => {
    const w = await setup();
    const id = w.put("a.mp4", "video/mp4");
    w.s3.objects.clear();
    expect((await w.preview(id, { range: "bytes=0-0" })).status).toBe(410);
    const html = await w.detail(id);
    expect(html).toContain("The bucket no longer has this file.");
    expect(html).not.toContain("<video");
  });

  it("is for the owner of the file only", async () => {
    const w = await setup();
    const id = w.put("a.png", "image/png");
    const other = await w.account({ id: 2, login: "hubot" });
    await other.connect(SETTINGS);
    expect((await w.preview(id, {}, other.browser)).status).toBe(404);
    const visitor = await w.preview(
      id,
      {},
      newBrowser(w.env, githubFetch({ id: 3, login: "visitor" }).fetch),
    );
    expect(visitor.headers.get("content-type")).not.toBe("image/png");
    expect(await visitor.text()).not.toBe("a.png");
  });

  it("does not count looking at a file as using it", async () => {
    const w = await setup();
    const id = w.put("a.png", "image/png");
    await w.preview(id);
    expect((await w.a.call(`/library/assets/${id}`)).body.last_used_at).toBeNull();
  });
});

describe("parts of a file", () => {
  it("sends what a player asks for", async () => {
    const w = await setup();
    const id = w.put("a.mp4", "video/mp4", "0123456789");
    const part = async (range: string) => {
      const r = await w.preview(id, { range });
      return [r.status, r.headers.get("content-range"), await r.text()];
    };
    expect(await part("bytes=2-4")).toEqual([206, "bytes 2-4/10", "234"]);
    expect(await part("bytes=7-")).toEqual([206, "bytes 7-9/10", "789"]);
    expect(await part("bytes=-2")).toEqual([206, "bytes 8-9/10", "89"]);
    expect(await part("bytes=0-1,4-5")).toEqual([200, null, "0123456789"]);
    expect(await part("bytes=10-")).toEqual([416, "bytes */10", ""]);
  });

  it("reads a range like a web server does", () => {
    expect(byteRange(null, 10)).toBeUndefined();
    expect(byteRange("items=0-1", 10)).toBeUndefined();
    expect(byteRange("bytes=-", 10)).toBeUndefined();
    expect(byteRange("bytes=5-2", 10)).toBeUndefined();
    expect(byteRange("bytes=0-99", 10)).toEqual({ start: 0, end: 9 });
    expect(byteRange("bytes=-99", 10)).toEqual({ start: 0, end: 9 });
    expect(byteRange("bytes=-0", 10)).toBeNull();
    expect(byteRange("bytes=0-", 0)).toBeNull();
  });
});

describe("the isolated page and the scripts", () => {
  it("has no origin, may only load the server's scripts and only be framed here", async () => {
    const w = await setup();
    const app = "/dashboard/library/app";
    const frame = await w.a.browser.request(`${app}/frame?lang=vi&theme="><script>`);
    const html = await frame.text();
    expect(html).toContain('<html lang="vi">');
    expect(html).not.toContain('"><script>');
    const csp = frame.headers.get("content-security-policy") ?? "";
    expect(csp).toMatch(/^sandbox allow-scripts; default-src 'none'; /);
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("frame-ancestors 'self'");
    const script = /script-src ([^;]*)/.exec(csp)?.[1];
    expect(script).toBe(`https://mcp.example.com${app}/ 'wasm-unsafe-eval'`);
    expect(csp).toContain(`connect-src https://mcp.example.com${app}/ blob: data:`);
  });

  it("serves every script and decoder from here, to be kept while it does not change", async () => {
    const w = await setup();
    const names = Object.keys(CLIENT_ASSETS);
    expect(names).toEqual(expect.arrayContaining(["library.js", "viewer.js", "frame-pdf.js"]));
    for (const name of names) {
      const { hash, type } = (CLIENT_ASSETS as Record<string, { hash: string; type: string }>)[
        name
      ] as { hash: string; type: string };
      const url = `/dashboard/library/app/${name}`;
      const kept = await w.a.browser.request(`${url}?v=${hash}`);
      expect(kept.headers.get("content-type")).toBe(type);
      expect(kept.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      const bytes = new Uint8Array(await kept.arrayBuffer());
      expect(bytes.byteLength).toBeGreaterThan(100);
      if (name.endsWith(".wasm")) expect([...bytes.slice(0, 4)]).toEqual([0, 0x61, 0x73, 0x6d]);
      const old = await w.a.browser.request(`${url}?v=old`);
      expect(old.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("loads the viewers when they are needed, not with the page", async () => {
    const w = await setup();
    w.put("a.png", "image/png");
    const html = await (await w.a.browser.request("/dashboard/library")).text();
    const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
    expect(scripts.join(" ")).not.toMatch(/viewer\.js|frame/);
  });
});
