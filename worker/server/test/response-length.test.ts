/**
 * Responses over a real socket whose body is not as long as announced: the
 * extra bytes must never reach the client, which would read them as the next
 * answer on the connection, and a missing part must not leave it waiting.
 * Library previews are the case where somebody else decides on the body.
 */

import { connect } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { storageBindingOf } from "../../src/library/storage-binding.js";
import { SETTINGS } from "../../test/library-helpers.js";
import { librarySetup } from "../../test/library-rest.js";
import { type MultixHttpServer, createHttpServer } from "../http-server.js";
import type { StandaloneApp } from "../standalone-app.js";

const INJECTED =
  "HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: 21\r\n\r\n<html>ATTACKER</html>";
const encode = (text: string) => new TextEncoder().encode(text);

let http: MultixHttpServer | undefined;
afterEach(async () => {
  await http?.close(100);
  http = undefined;
  vi.restoreAllMocks();
});

/** Two requests on one connection, `/` and then `/next`; everything that came back. */
async function exchange(
  fetch: (request: Request) => Promise<Response>,
  first = "/",
): Promise<string> {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const app = {
    fetch: async (request: Request) =>
      new URL(request.url).pathname === "/next" ? new Response("NEXT") : fetch(request),
  } as unknown as StandaloneApp;
  const running = createHttpServer(app, {
    origin: "http://127.0.0.1",
    trustProxyHops: 0,
    maxBodyBytes: 1024,
  });
  http = running;
  await new Promise<void>((resolve) => running.server.listen(0, "127.0.0.1", resolve));
  const { port } = running.server.address() as { port: number };
  return new Promise((resolve, reject) => {
    let received = "";
    const socket = connect(port, "127.0.0.1");
    const late = setTimeout(() => reject(new Error(`still waiting after: ${received}`)), 3000);
    socket.on("data", (data) => {
      received += data;
      if (received.includes("NEXT")) socket.destroy();
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(late);
      resolve(received);
    });
    for (const path of [first, "/next"]) {
      socket.write(`GET ${path} HTTP/1.1\r\nhost: 127.0.0.1\r\n\r\n`);
    }
  });
}

const chunks = (...parts: string[]) =>
  new ReadableStream<Uint8Array>({
    async pull(controller) {
      const part = parts.shift();
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (part === undefined) controller.close();
      else controller.enqueue(encode(part));
    },
  });
const declared = (body: ReadableStream | null, length: number) =>
  new Response(body, { headers: { "content-length": String(length) } });

describe("a body and its declared length", () => {
  it("keeps the connection for the next request when they agree", async () => {
    const all = await exchange(async () => declared(chunks("0123", "456789"), 10));
    expect(all).toMatch(/\r\n\r\n0123456789HTTP\/1\.1 200 OK[\s\S]*NEXT/);
  });

  it.each([
    ["in the same part", [`0123456789${INJECTED}`]],
    ["in a later part", ["0123456789", INJECTED]],
  ])("never sends more than was announced, %s", async (_name, parts) => {
    const all = await exchange(async () => declared(chunks(...parts), 10));
    expect(all.split("HTTP/1.1").length).toBeLessThanOrEqual(2);
    expect(all).not.toContain("ATTACKER");
    expect(all).not.toContain("NEXT");
  });

  it("closes the connection when the body is shorter, missing or breaks off", async () => {
    const broken = () =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error("lost"));
        },
      });
    for (const body of [chunks("0123"), null, broken()]) {
      const all = await exchange(async () => declared(body, 10));
      expect(all).not.toContain("NEXT");
      await http?.close(100);
    }
    // Without a length the end marker is what must be missing.
    const all = await exchange(async () => new Response(broken()));
    expect(all).not.toContain("0\r\n\r\n");
  });
});

describe("a preview of an object that changed in the bucket", () => {
  async function preview(
    stored: string,
    indexed: number,
    headers: Record<string, string> = {},
    range?: string,
  ) {
    const w = await librarySetup();
    await w.a.connect(SETTINGS);
    const key = "multix/p/pic.png";
    const id = w.core(w.a.userId).index.record({
      bindingId: (await storageBindingOf(SETTINGS)).id,
      key,
      name: "pic.png",
      mime: "image/png",
      bytes: indexed,
      source: "uploaded",
      storedAt: 1,
    }).assetId;
    w.s3.objects.set(`media/${key}`, { body: encode(stored), mime: "image/png", storedAt: 1 });
    w.s3.failWith((method) =>
      method === "GET"
        ? new Response(encode(stored), { status: range ? 206 : 200, headers })
        : undefined,
    );
    return exchange(
      (request) =>
        w.a.browser.request(new URL(request.url).pathname, { headers: range ? { range } : {} }),
      `/dashboard/library/${id}/preview`,
    );
  }

  it("is framed by what the bucket sends, not by the size in the index", async () => {
    const longer = await preview(`0123456789${INJECTED}`, 10);
    expect(longer).toContain("NEXT");
    // One answer, in one chunk that holds all of it.
    const [head, size] = longer.split("\r\n\r\n");
    expect(head?.toLowerCase()).toContain("transfer-encoding: chunked");
    expect(head?.toLowerCase()).not.toContain("content-length");
    expect(size?.split("\r\n")[0]).toBe((10 + INJECTED.length).toString(16));

    const shorter = await preview("0123", 10);
    expect(shorter).toMatch(/\r\n4\r\n0123\r\n0\r\n\r\nHTTP\/1\.1 200 OK[\s\S]*NEXT/);
  });

  it("does not trust a length that is wrong", async () => {
    const all = await preview(`0123456789${INJECTED}`, 10, { "content-length": "10" });
    expect(all).not.toContain("ATTACKER");
    const large = await preview("0123", 10, { "content-length": String(200 * 1024 * 1024) });
    expect(large).toContain("HTTP/1.1 502");
    expect(large).toContain("NEXT");
  });

  it("holds for a part of a file too", async () => {
    const part = "bytes=0-9";
    // No length and more than the part: cut off, and the connection ends with it.
    const longer = await preview(`0123456789${INJECTED}`, 100, {}, part);
    expect(longer).not.toContain("ATTACKER");
    expect(longer).not.toContain("NEXT");
    const wrong = { "content-length": "10", "content-range": "bytes 0-9/100" };
    expect(await preview(`0123456789${INJECTED}`, 100, wrong, part)).not.toContain("ATTACKER");
    // The object got shorter: what is there is sent as what it is.
    const less = { "content-length": "4", "content-range": "bytes 0-3/4" };
    const shorter = await preview("0123", 100, less, part);
    expect(shorter).toMatch(/content-range: bytes 0-3\/4/i);
    expect(shorter).toMatch(/\r\n\r\n0123HTTP\/1\.1 200 OK[\s\S]*NEXT/);
    const other = { "content-length": "500", "content-range": "bytes 0-499/500" };
    expect(await preview("0123", 100, other, part)).toContain("HTTP/1.1 502");
  });

  it("stops at the preview limit when the bucket gives no length", async () => {
    const all = await preview("x".repeat(61 * 1024 * 1024), 10);
    expect(all.length).toBeLessThan(61 * 1024 * 1024);
    expect(all).not.toContain("NEXT");
  });
});
