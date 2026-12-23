/** Uploads into the media library: direct to the bucket over a link, and small files through the server. */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cleanFileName } from "../src/library/upload-input.js";
import { UPLOAD_GRACE_MS } from "../src/library/upload-store.js";
import { DAY, OTHER_BUCKET, SETTINGS } from "./library-helpers.js";
import { READ, librarySetup } from "./library-rest.js";

const HOUR = 3_600_000;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const file = (name: string, content: string, extra = {}) => ({
  name,
  bytes: Buffer.byteLength(content),
  sha256: sha256(content),
  ...extra,
});

async function setup() {
  const w = await librarySetup();
  await w.a.connect(SETTINGS);
  const post = (path: string, body: unknown = {}, key?: string) =>
    w.a.call(path, { method: "POST", body: JSON.stringify(body) }, key);
  // biome-ignore lint/suspicious/noExplicitAny: untyped JSON
  const send = async (upload: any, content: string) =>
    (
      await w.s3.fetch(upload.send.url, {
        method: "PUT",
        headers: upload.send.headers,
        body: content,
      })
    ).status;
  const assets = async () => (await w.a.call("/library/assets")).body.assets;
  return { ...w, post, send, assets };
}

describe("library uploads", () => {
  it("sends a file straight to the bucket and adds it once, however often a step repeats", async () => {
    const { a, post, send, assets, s3 } = await setup();
    const announced = file("Ảnh (1).png", "PIXELS", { project: "site", provider: "gemini" });
    const started = await post("/library/uploads", announced);
    expect(started).toMatchObject({ status: 201, body: { state: "pending", asset: null } });
    const upload = started.body;
    expect((await post(`/library/uploads/${upload.id}/finish`)).body.error.code).toBe(
      "upload_incomplete",
    );
    expect(await assets()).toEqual([]);

    // Interrupted: announcing the same file continues the same upload.
    expect((await post("/library/uploads", announced)).body.id).toBe(upload.id);
    expect(await send(upload, "PIXELS")).toBe(200);
    const [one, two] = await Promise.all([
      post(`/library/uploads/${upload.id}/finish`),
      post(`/library/uploads/${upload.id}/finish`),
    ]);
    expect([one.status, two.status]).toEqual([200, 200]);
    expect(two.body.id).toBe(one.body.id);
    expect(one.body).toMatchObject({
      name: "Ảnh (1).png",
      kind: "image",
      bytes: 6,
      sha256: sha256("PIXELS"),
      source: "uploaded",
      origin: { job_id: null, project: "site", provider: "gemini" },
    });
    const again = await post("/library/uploads", announced);
    expect(again).toMatchObject({
      status: 200,
      body: { state: "done", asset: { id: one.body.id } },
    });
    expect(await assets()).toHaveLength(1);
    expect(s3.objects.size).toBe(1);
    // Neither the link nor a secret is kept: the state read back has none.
    expect((await a.call(`/library/uploads/${upload.id}`)).body).toMatchObject({
      state: "done",
      send: null,
    });
  });

  it("refuses an oversized or malformed announcement before anything is stored", async () => {
    const { post, s3, a } = await setup();
    const before = s3.requests.length;
    const big = await post("/library/uploads", { name: "a.mp4", bytes: 500 * 1024 * 1024 + 1 });
    expect(big).toMatchObject({ status: 413, body: { error: { code: "upload_too_large" } } });
    for (const body of [
      { bytes: 1 },
      { name: "..", bytes: 1 },
      { name: "a.png", bytes: 0 },
      { name: "a.png", bytes: 1, sha256: "x" },
      { name: "a.png", bytes: 1, source: "generated" },
      { name: "a.png", bytes: 1, mime: "text/html\r\nx: y" },
    ]) {
      expect((await post("/library/uploads", body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(s3.requests).toHaveLength(before);
    expect((await a.call("/library")).body.uploads).toEqual({ pending: 0 });
    const reader = await a.key(READ);
    expect((await post("/library/uploads", file("a.png", "x"), reader)).status).toBe(403);
  });

  it("does not add a file other than the announced one, and deletes it", async () => {
    const { a, post, assets, s3, settle } = await setup();
    // This service ignores the signed size and checksum.
    const { body } = await post("/library/uploads", { name: "a.png", bytes: 6 });
    const key = decodeURIComponent(new URL(body.send.url).pathname.slice(1));
    s3.seed(key, "something else");
    const finished = await post(`/library/uploads/${body.id}/finish`);
    expect(finished).toMatchObject({ status: 422, body: { error: { code: "content_mismatch" } } });
    expect(await assets()).toEqual([]);
    await settle(a.userId);
    expect(s3.objects.size).toBe(0);
    expect((await a.call(`/library/uploads/${body.id}`)).body).toMatchObject({
      state: "failed",
      error: "content_mismatch",
    });
  });

  it("settles uploads nobody finished: keeps a whole file, deletes the rest", async () => {
    const { a, post, send, assets, s3, clock, settle } = await setup();
    const whole = (await post("/library/uploads", file("whole.png", "WHOLE"))).body;
    const never = (await post("/library/uploads", file("never.png", "NEVER"))).body;
    expect(await send(whole, "WHOLE")).toBe(200);
    clock.advance(HOUR + UPLOAD_GRACE_MS + 60_000);
    await settle(a.userId);
    expect((await assets()).map((f: { name: string }) => f.name)).toEqual(["whole.png"]);
    for (const path of ["", "/finish"]) {
      expect((await post(`/library/uploads/${never.id}${path}`)).body.error.code).toBe(
        "upload_expired",
      );
    }
    expect((await a.call("/library")).body.uploads.pending).toBe(0);
    // Announced again, it is a new upload. (Links are signed at the real time.)
    clock.set(Date.now());
    const retry = (await post("/library/uploads", file("never.png", "NEVER"))).body;
    expect(retry.id).not.toBe(never.id);
    expect(await send(retry, "NEVER")).toBe(200);
    expect((await post(`/library/uploads/${retry.id}/finish`)).status).toBe(200);
    expect(s3.objects.size).toBe(2);
    clock.advance(200 * DAY);
    await settle(a.userId);
    expect(await assets()).toHaveLength(2);
  });

  it("gives a new link after the first one expired, and none to a key that may only read", async () => {
    const { a, post, send, s3 } = await setup();
    const { body } = await post("/library/uploads", { name: "a.txt", bytes: 5 });
    const renewed = (await post(`/library/uploads/${body.id}`)).body;
    expect(renewed).toMatchObject({ id: body.id, state: "pending", send: { method: "PUT" } });
    const reader = await a.key(READ);
    expect((await a.call(`/library/uploads/${body.id}`, {}, reader)).body.send).toBeNull();
    expect((await post(`/library/uploads/${body.id}`, {}, reader)).status).toBe(403);
    expect(await send(renewed, "hello")).toBe(200);
    s3.failWith(() => "unreachable");
    expect((await post(`/library/uploads/${body.id}/finish`)).body.error.code).toBe(
      "storage_error",
    );
    s3.failWith(undefined);
    expect((await post(`/library/uploads/${body.id}/finish`)).status).toBe(200);
  });

  it("uploads again when the bucket lost the file, and refuses a changed bucket", async () => {
    const { a, post, send, s3, assets } = await setup();
    const announced = file("a.png", "PIXELS");
    const first = (await post("/library/uploads", announced)).body;
    await send(first, "PIXELS");
    await post(`/library/uploads/${first.id}/finish`);
    s3.objects.clear();
    const second = (await post("/library/uploads", announced)).body;
    expect(second.state).toBe("pending");
    await a.connect(OTHER_BUCKET);
    expect((await post(`/library/uploads/${second.id}/finish`)).body.error.code).toBe(
      "storage_disconnected",
    );
    expect((await assets()).map((f: { status: string }) => f.status)).toEqual(["disconnected"]);
  });

  it("keeps uploads of two accounts apart and limits how many are under way", async () => {
    const { account, post } = await setup();
    const { body } = await post("/library/uploads", file("a.png", "PIXELS"));
    const b = await account({ id: 2, login: "hubot" });
    await b.connect(SETTINGS);
    for (const [method, path] of [
      ["GET", ""],
      ["POST", ""],
      ["POST", "/finish"],
    ] as const) {
      const foreign = await b.call(`/library/uploads/${body.id}${path}`, { method });
      expect(foreign).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    }
    for (let i = 1; i < 100; i++) await post("/library/uploads", { name: `${i}.png`, bytes: 1 });
    expect(await post("/library/uploads", { name: "x.png", bytes: 1 })).toMatchObject({
      status: 429,
      body: { error: { code: "busy" } },
    });
    expect((await post("/library/uploads", file("a.png", "PIXELS"))).body.id).toBe(body.id);
  });
});

describe("file names", () => {
  it("keeps only a safe base name", () => {
    expect(cleanFileName("C:\\Users\\me\\a b.png")).toBe("a b.png");
    expect(cleanFileName("/etc/../x\u0000\n.png")).toBe("x.png");
    expect(cleanFileName(`${"🎬".repeat(300)}.mp4`)?.endsWith("🎬.mp4")).toBe(true);
    for (const bad of ["", "..", "a/..", "\ud800", 3, "\n"]) {
      expect(cleanFileName(bad)).toBeUndefined();
    }
  });
});
