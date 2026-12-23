/** Public links end to end: made over REST, opened by a visitor who has no account. */

import { describe, expect, it } from "vitest";
import { SHARED_PAGE } from "../src/library/share-types.js";
import { DAY, OTHER_BUCKET, SETTINGS } from "./library-helpers.js";
import { BOTH, READ, librarySetup } from "./library-rest.js";
import { lineageSetup } from "./lineage-setup.js";
import {
  ORIGIN,
  authorizeAndGetToken,
  mcpCall,
  newBrowser,
  registerClient,
} from "./oauth-harness.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON response bodies are untyped in tests
type Json = any;

const SHARE = ["library:read", "library:write", "library:share"];
const PASSWORD = "correct horse battery";
const send = (method: string, body: object): RequestInit => ({
  method,
  body: JSON.stringify(body),
});
const srcOf = (html: string): string[] =>
  [...html.matchAll(/href="(\/share\/[^"?]+\/[0-9a-f]{16})\?download=1"/g)].map(
    (m) => m[1] as string,
  );

async function setup(names = ["fox.png", "clip.mp4"], overrides = {}) {
  const w = await librarySetup(overrides);
  await w.a.connect(SETTINGS);
  for (const name of names) await w.a.seed("11111111-2222-4333-8444-555555555555", name);
  await w.a.scan();
  const key = await w.a.key(SHARE);
  const { assets } = (await w.a.call("/library/assets?limit=100")).body;
  const idOf = (name: string): string => assets.find((a: Json) => a.name === name).id;
  const share = async (body: object): Promise<{ id: string; url: string; path: string }> => {
    const made = await w.a.call("/library/shares", send("POST", body), key);
    if (made.status !== 201) throw new Error(JSON.stringify(made));
    return { id: made.body.share.id, url: made.body.url, path: made.body.url.slice(ORIGIN.length) };
  };
  const visitor = () => newBrowser(w.env, w.s3.fetch as never);
  const collection = async (...files: string[]): Promise<string> => {
    const { body } = await w.a.call("/library/collections", send("POST", { name: "Spring" }));
    const ids = files.map(idOf);
    if (ids.length > 0) {
      const changes = { add_to_collections: [body.id] };
      await w.a.call("/library/assets/edit", send("POST", { ids, changes }));
    }
    return body.id;
  };
  return { ...w, key, idOf, share, visitor, collection };
}

function expectNotKept(response: Response): void {
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-robots-tag")).toContain("noindex");
  expect(response.headers.get("etag")).toBeNull();
  expect(response.headers.get("last-modified")).toBeNull();
}

describe("public links", () => {
  it("lets an anonymous visitor see and save exactly the shared file, from this server", async () => {
    const w = await setup();
    const id = w.idOf("fox.png");
    const { url, path } = await w.share({ id, title: "For the client" });
    expect(url).toMatch(/^https:\/\/mcp\.example\.com\/share\/[\w-]{80,}$/);

    const visitor = w.visitor();
    const page = await visitor.request(path);
    expect(page.status).toBe(200);
    expectNotKept(page);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await page.text();
    expect(html).toContain("For the client");
    expect(html).toContain("fox.png");
    expect(html).not.toContain("clip.mp4");
    // Neither the file's id nor anything about the bucket is on the page.
    for (const secret of [
      id,
      "r2.cloudflarestorage.com",
      `${SETTINGS.bucket}/`,
      "X-Amz-",
      "Prompt",
    ])
      expect(html).not.toContain(secret);

    const [src] = srcOf(html) as [string];
    const shown = await visitor.request(src);
    expect(shown.status).toBe(200);
    expectNotKept(shown);
    expect(await shown.text()).toBe("fox.png");
    expect(Object.fromEntries(shown.headers)).toMatchObject({
      "content-type": "image/png",
      "content-disposition": "inline",
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
    });
    expect(shown.headers.get("location")).toBeNull();
    const saved = await visitor.request(`${src}?download=1`);
    expect(saved.headers.get("content-disposition")).toMatch(/^attachment; filename="fox\.png"/);
    const head = await visitor.request(src, { method: "HEAD" });
    expect([head.status, await head.text()]).toEqual([200, ""]);
  });

  it("never runs a file: types outside the preview list are only saved", async () => {
    const w = await setup(["logo.svg", "page.html"]);
    const col = await w.collection("logo.svg", "page.html");
    const { path } = await w.share({ collection_id: col });
    const visitor = w.visitor();
    const files = srcOf(await (await visitor.request(path)).text());
    expect(files).toHaveLength(2);
    for (const src of files) {
      const response = await visitor.request(src);
      expect(response.headers.get("content-type")).toBe("application/octet-stream");
      expect(response.headers.get("content-disposition")).toMatch(/^attachment/);
    }
  });

  it("stores only a hash of the secret, and never gives the link again", async () => {
    const w = await setup();
    const { id, path } = await w.share({ id: w.idOf("fox.png"), password: PASSWORD });
    const token = path.split("/")[2] as string;
    const rows = JSON.stringify(w.dump("shares"));
    expect(rows).toMatch(/[0-9a-f]{64}/);
    expect(rows).not.toContain(token.slice(0, 43));
    expect(rows).not.toContain(PASSWORD);
    for (const answer of ["/library/shares", `/library/shares/${id}`]) {
      const text = JSON.stringify((await w.a.call(answer)).body);
      expect(text).toContain(id);
      expect(text).not.toContain("/share/");
      expect(text).not.toContain("hash");
    }
  });

  it("answers made-up, altered and foreign links like one that is gone, without asking any library", async () => {
    const w = await setup();
    const { path } = await w.share({ id: w.idOf("fox.png") });
    const visitor = w.visitor();
    const [src] = srcOf(await (await visitor.request(path)).text()) as [string];
    const token = path.split("/")[2] as string;
    const flipped = (at: number) =>
      `${token.slice(0, at)}${token[at] === "A" ? "B" : "A"}${token.slice(at + 1)}`;
    for (const bad of [
      flipped(3),
      flipped(60),
      "x",
      "A".repeat(100),
      `${token}/0123456789abcdef`,
    ]) {
      const response = await visitor.request(`/share/${bad}`);
      expect(response.status).toBe(404);
      expectNotKept(response);
    }
    expect((await visitor.request(src.replace(token, flipped(3)))).status).toBe(404);
    expect((await visitor.request(path, { method: "DELETE" })).status).toBe(405);
  });

  it("closes a protected link to everyone who has not given the password", async () => {
    const w = await setup();
    const { path } = await w.share({
      id: w.idOf("fox.png"),
      title: "Secret plan",
      password: PASSWORD,
    });
    const visitor = w.visitor();
    const locked = await visitor.request(path);
    expect(locked.status).toBe(401);
    expectNotKept(locked);
    const form = await locked.text();
    expect(form).toContain('type="password"');
    expect(form).not.toContain("Secret plan");
    expect(form).not.toContain("fox.png");

    const wrong = await visitor.post(path, { password: "not the password" });
    expect(wrong.status).toBe(401);
    expect(visitor.cookies.size).toBe(0);
    expect((await visitor.post(path, { password: PASSWORD }, "https://evil.example")).status).toBe(
      403,
    );

    const right = await visitor.post(path, { password: PASSWORD });
    expect([right.status, right.headers.get("location")]).toEqual([303, path]);
    expect(right.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Lax/);
    const html = await (await visitor.request(path)).text();
    const [src] = srcOf(html) as [string];
    expect((await visitor.request(src)).status).toBe(200);
    // The address of the bytes is useless to somebody without the password, also for a part of them.
    const other = w.visitor();
    expect((await other.request(src)).status).toBe(401);
    const part = await other.request(src, { headers: { range: "bytes=0-1" } });
    expect([part.status, await part.text()]).toEqual([401, "Password needed"]);
    // Nor does the password of one link open another.
    const second = await w.share({ id: w.idOf("clip.mp4"), password: "another password" });
    expect((await visitor.request(second.path)).status).toBe(401);
  });

  it("makes everyone wait after ten wrong passwords, also with the right one", async () => {
    const w = await setup();
    const { path } = await w.share({ id: w.idOf("fox.png"), password: PASSWORD });
    const visitor = w.visitor();
    const tries = await Promise.all(
      Array.from({ length: 12 }, (_, i) => visitor.post(path, { password: `wrong ${i}` })),
    );
    expect(tries.map(({ status }) => status).sort()).toEqual([...Array(10).fill(401), 429, 429]);
    const refused = await visitor.post(path, { password: PASSWORD });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    w.clock.advance(15 * 60_000);
    expect((await visitor.post(path, { password: PASSWORD })).status).toBe(303);
  });

  it("refuses an expired link at once, for pages, files, parts and conditional requests", async () => {
    const w = await setup();
    const { path, id } = await w.share({ id: w.idOf("clip.mp4"), expires_in_seconds: 3_600 });
    const visitor = w.visitor();
    const [src] = srcOf(await (await visitor.request(path)).text()) as [string];
    const part = await visitor.request(src, { headers: { range: "bytes=1-3" } });
    expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([
      206,
      "bytes 1-3/8",
      "lip",
    ]);
    expectNotKept(part);
    expect((await visitor.request(src, { headers: { range: "bytes=90-" } })).status).toBe(416);

    w.clock.advance(3_600_000);
    const conditional = { "if-none-match": "*", "if-modified-since": new Date().toUTCString() };
    const before = w.s3.requests.length;
    const kinds: Record<string, string>[] = [{}, { range: "bytes=1-3" }, conditional];
    for (const headers of kinds) {
      expect((await visitor.request(path, { headers })).status).toBe(404);
      expect((await visitor.request(src, { headers })).status).toBe(404);
    }
    expect(w.s3.requests).toHaveLength(before);
    expect((await w.a.call(`/library/shares/${id}`)).body.state).toBe("expired");
  });

  it("refuses a revoked link at once, also in a browser that had opened it", async () => {
    const w = await setup();
    const { path, id } = await w.share({ id: w.idOf("fox.png"), password: PASSWORD });
    const visitor = w.visitor();
    await visitor.post(path, { password: PASSWORD });
    const [src] = srcOf(await (await visitor.request(path)).text()) as [string];
    // A conditional request gets the full answer: nothing can be shown from a cache unasked.
    const again = await visitor.request(src, { headers: { "if-none-match": "*" } });
    expect(again.status).toBe(200);

    const revoked = await w.a.call(`/library/shares/${id}`, { method: "DELETE" }, w.key);
    expect(revoked.body).toMatchObject({ revoked: true, share: { state: "revoked", files: null } });
    expect((await visitor.request(path)).status).toBe(404);
    expect((await visitor.request(src)).status).toBe(404);
    expect((await visitor.request(src, { headers: { range: "bytes=0-1" } })).status).toBe(404);
    expect((await visitor.post(path, { password: PASSWORD })).status).toBe(404);
    expect((await w.a.call(`/library/shares/${id}`, { method: "DELETE" }, w.key)).status).toBe(200);
  });

  it("keeps the files a collection had, unless the link was made to follow it", async () => {
    const w = await setup(["a.png", "b.png", "c.png"]);
    const col = await w.collection("a.png", "b.png");
    const pinned = await w.share({ collection_id: col });
    const follows = await w.share({ collection_id: col, pinned: false });
    const names = async (path: string) => {
      const html = await (await w.visitor().request(path)).text();
      return ["a.png", "b.png", "c.png"].filter((name) => html.includes(`<p>${name}</p>`));
    };
    const followed = srcOf(await (await w.visitor().request(follows.path)).text());
    const kept = srcOf(await (await w.visitor().request(pinned.path)).text());
    expect(followed).toHaveLength(2);
    const edit = (name: string, changes: object) =>
      w.a.call("/library/assets/edit", send("POST", { ids: [w.idOf(name)], changes }));
    await edit("c.png", { add_to_collections: [col] });
    await edit("a.png", { remove_from_collections: [col] });
    expect(await names(pinned.path)).toEqual(["a.png", "b.png"]);
    expect(await names(follows.path)).toEqual(["b.png", "c.png"]);
    // The address of a file that left the collection stops working in the link that follows it.
    const open = async (sources: string[]) =>
      Promise.all(sources.map(async (src) => (await w.visitor().request(src)).status));
    expect((await open(followed)).sort()).toEqual([200, 404]);
    expect(await open(kept)).toEqual([200, 200]);

    // Without the collection, nobody could see what its links still show: they end with it.
    await w.a.call(`/library/collections/${col}`, { method: "DELETE" });
    expect((await w.visitor().request(pinned.path)).status).toBe(404);
    expect((await w.visitor().request(follows.path)).status).toBe(404);
    expect((await w.visitor().request(kept[0] as string)).status).toBe(404);
  });

  it("shows large collections in pages", async () => {
    const count = SHARED_PAGE + 5;
    const names = Array.from({ length: count }, (_, i) => `f${String(i).padStart(3, "0")}.png`);
    const w = await setup(names);
    const all = (await w.a.call("/library/assets?limit=100")).body.assets.map((a: Json) => a.id);
    const { body: col } = await w.a.call("/library/collections", send("POST", { name: "Many" }));
    const changes = { add_to_collections: [col.id] };
    await w.a.call("/library/assets/edit", send("POST", { ids: all, changes }));
    for (const pinned of [true, false]) {
      const { path } = await w.share({ collection_id: col.id, pinned });
      const first = await (await w.visitor().request(path)).text();
      const second = await (await w.visitor().request(`${path}?page=2`)).text();
      expect(first).toContain("?page=2");
      expect(srcOf(first)).toHaveLength(SHARED_PAGE);
      expect(srcOf(second)).toHaveLength(5);
      expect(new Set([...srcOf(first), ...srcOf(second)]).size).toBe(count);
    }
  });

  it("never shows prompts, costs, tags or providers", async () => {
    const w = await lineageSetup();
    const job = await w.start(w.image);
    const [id] = (await w.finish(job, ["out.png"])) as [string];
    await w.a.call(`/library/assets/${id}`, send("PATCH", { tags: ["codename-x"], rating: 5 }));
    const key = await w.a.key(SHARE);
    const made = await w.a.call("/library/shares", send("POST", { id }), key);
    const visitor = newBrowser(w.env, w.s3.fetch as never);
    const response = await visitor.request(made.body.url.slice(ORIGIN.length));
    const text = `${await response.text()}${JSON.stringify([...response.headers])}`;
    expect(text).toContain("out.png");
    for (const hidden of [
      "red fox",
      "watermark",
      "seedream",
      "atlas",
      "codename-x",
      job,
      id,
      w.a.userId,
    ])
      expect(text).not.toContain(hidden);
  });

  it("says when the bucket is public too, and stays closed about the bucket's own errors", async () => {
    const w = await setup();
    const { path, id } = await w.share({ id: w.idOf("fox.png") });
    expect((await w.a.call(`/library/shares/${id}`)).body.originals_public).toBe(false);
    await w.a.connect({ ...SETTINGS, publicBaseUrl: "https://cdn.example.com" });
    expect((await w.a.call(`/library/shares/${id}`)).body.originals_public).toBe(true);
    const html = await (await w.visitor().request(path)).text();
    expect(html).not.toContain("cdn.example.com");

    const [src] = srcOf(html) as [string];
    w.s3.failWith(() => new Response("bucket-internal-detail", { status: 500 }));
    const failed = await w.visitor().request(src);
    expect(failed.status).toBe(502);
    expectNotKept(failed);
    expect(await failed.text()).not.toMatch(/bucket|detail|media/);
    w.s3.failWith(undefined);
    w.s3.objects.clear();
    expect((await w.visitor().request(src)).status).toBe(410);
    // A link never looks for its files in another bucket.
    await w.a.connect(OTHER_BUCKET);
    const before = w.s3.requests.length;
    expect((await w.visitor().request(src)).status).toBe(410);
    expect(await (await w.visitor().request(path)).text()).toContain("cannot be opened right now");
    expect(w.s3.requests).toHaveLength(before);
  });

  it("closes every link of an account that lost access or whose library is off", async () => {
    const w = await setup();
    const { path } = await w.share({ id: w.idOf("fox.png") });
    const as = (env: object) => newBrowser({ ...w.env, ...env }, w.s3.fetch as never);
    expect((await as({}).request(path)).status).toBe(200);
    expect((await as({ MULTIX_ALLOWED_USERS: "hubot" }).request(path)).status).toBe(404);
    expect((await as({ MULTIX_LIBRARY_ENABLED: "false" }).request(path)).status).toBe(404);
  });

  it("limits password tries per address before any library is asked", async () => {
    const seen: string[] = [];
    const limiter = {
      limit: async ({ key }: { key: string }) => ({ success: seen.push(key) < 2 }),
    };
    const w = await setup(undefined, {});
    const { path } = await w.share({ id: w.idOf("fox.png"), password: PASSWORD });
    const visitor = newBrowser(
      { ...w.env, AUTH_RATE_LIMITER: limiter } as never,
      w.s3.fetch as never,
    );
    expect((await visitor.request(path)).status).toBe(401);
    expect(seen).toEqual([]);
    expect((await visitor.post(path, { password: "wrong password" })).status).toBe(401);
    expect((await visitor.post(path, { password: PASSWORD })).status).toBe(429);
  });
});

describe("managing public links", () => {
  it("needs the share scope, which no key has unless it was chosen", async () => {
    const w = await setup();
    const { id } = await w.share({ id: w.idOf("fox.png") });
    const legacy = await w.a.key(["account", "jobs", "skills", "workflows"]);
    const body = send("POST", { id: w.idOf("fox.png") });
    for (const key of [legacy, await w.a.key(READ), await w.a.key(BOTH)]) {
      expect((await w.a.call("/library/shares", body, key)).status).toBe(403);
      const revoked = await w.a.call(`/library/shares/${id}`, { method: "DELETE" }, key);
      expect([revoked.status, revoked.body.error.code]).toEqual([403, "insufficient_scope"]);
    }
    expect((await w.a.call(`/library/shares/${id}`)).body.state).toBe("active");
    expect((await w.a.call("/library/shares", {}, legacy)).status).toBe(403);
  });

  it("checks what it is asked for", async () => {
    const w = await setup();
    const file = w.idOf("fox.png");
    const empty = await w.collection();
    const refused: [object, number, string][] = [
      [{}, 400, "bad_request"],
      [{ id: file, collection_id: empty }, 400, "bad_request"],
      [{ id: file, password: "short" }, 400, "bad_request"],
      [{ id: file, expires_in_seconds: 1 }, 400, "bad_request"],
      [{ id: file, expires_in_seconds: 400 * 86_400 }, 400, "bad_request"],
      [{ id: file, version: 1, pinned: false }, 400, "bad_request"],
      [{ id: file, version: 9 }, 404, "not_found"],
      [{ id: `med_${"0".repeat(32)}` }, 404, "not_found"],
      [{ collection_id: `col_${"0".repeat(32)}` }, 404, "collection_not_found"],
      [{ collection_id: empty }, 409, "share_empty"],
    ];
    for (const [body, status, code] of refused) {
      const answer = await w.a.call("/library/shares", send("POST", body), w.key);
      expect([answer.status, answer.body.error.code], JSON.stringify(body)).toEqual([status, code]);
    }
    expect((await w.a.call("/library/shares")).body).toEqual({ shares: [] });
    const none = `/library/shares/shr_${"0".repeat(32)}`;
    expect((await w.a.call(none)).body.error.code).toBe("share_not_found");
    expect((await w.a.call(none, { method: "DELETE" }, w.key)).status).toBe(404);
  });

  it("keeps the links of accounts apart", async () => {
    const w = await setup();
    const { id } = await w.share({ id: w.idOf("fox.png") });
    const other = await w.account({ id: 2, login: "hubot" });
    const key = await other.key(SHARE);
    expect((await other.call("/library/shares")).body.shares).toEqual([]);
    expect((await other.call(`/library/shares/${id}`, { method: "DELETE" }, key)).status).toBe(404);
  });

  it("forgets ended links after 30 days", async () => {
    const w = await setup();
    const { id } = await w.share({ id: w.idOf("fox.png"), expires_in_seconds: 60 });
    w.clock.advance(29 * DAY);
    expect((await w.a.call("/library/shares")).body.shares).toMatchObject([
      { id, state: "expired" },
    ]);
    w.clock.advance(2 * DAY);
    expect((await w.a.call("/library/shares")).body.shares).toEqual([]);
    expect(w.dump("share_items")).toEqual([]);
  });

  it("lets an MCP client share only when the user allowed it on the consent page", async () => {
    const w = await setup();
    const { browser } = w.a;
    const connect = async (share?: boolean) => {
      const token = await authorizeAndGetToken(
        browser,
        await registerClient(browser),
        share ? { share: "true" } : {},
      );
      return async (args: object): Promise<Json> => {
        const body = { name: "multix_library_share", arguments: args };
        const answer = (await (await mcpCall(browser, token, "tools/call", body)).json()) as Json;
        return answer.result;
      };
    };
    const [plain, allowed] = [await connect(), await connect(true)];
    const file = { action: "create", id: w.idOf("fox.png"), expires_in_seconds: 600 };
    const refused = await plain(file);
    expect(refused.structuredContent.error.code).toBe("insufficient_scope");
    const made = (await allowed(file)).structuredContent;
    expect((await w.visitor().request(made.url.slice(ORIGIN.length))).status).toBe(200);
    const { id } = made.share;
    expect((await plain({ action: "list" })).structuredContent.shares).toMatchObject([{ id }]);
    expect((await plain({ action: "revoke", id })).isError).toBe(true);
    expect((await allowed({ action: "revoke", id })).structuredContent.revoked).toBe(true);
    expect((await w.visitor().request(made.url.slice(ORIGIN.length))).status).toBe(404);
  });
});
