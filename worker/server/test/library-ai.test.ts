/** AI descriptions and search by meaning on the self-hosted server, over real HTTP, with SQLite and a provider in this process. */

import { afterAll, beforeAll, expect, it } from "vitest";
import { S3_KEYS } from "../../test/library-helpers.js";
import {
  type LibraryServer,
  answerFor,
  routeBuckets,
  startLibraryServer,
} from "./library-server.js";

let server: LibraryServer;
let restore: () => void;
const sent: string[] = [];

beforeAll(async () => {
  restore = routeBuckets();
  answerFor("generativelanguage.googleapis.com", async (_input, init) => {
    sent.push(String(init?.body));
    if (JSON.parse(String(init?.body)).content) {
      return Response.json({
        embedding: { values: new Array(768).fill(0.5) },
        usageMetadata: { promptTokenCount: 20 },
      });
    }
    const text = JSON.stringify({ description: "Một con cáo đỏ.", tags: ["cáo"] });
    return Response.json({
      candidates: [{ content: { parts: [{ text }] } }],
      usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 30 },
    });
  });
  server = await startLibraryServer({
    endpoint: "https://s3.ai.example",
    region: "us-east-1",
    bucket: "media",
    ...S3_KEYS,
  });
}, 60_000);

afterAll(async () => {
  await server?.stop();
  restore();
});

it("describes an uploaded file in the background, records the cost and finds it by meaning", async () => {
  const { api } = server;
  const bytes = "a red fox";
  const sha256 = Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bytes)),
  ).toString("hex");
  const upload = await api("POST", "/library/uploads", {
    name: "fox.png",
    bytes: bytes.length,
    sha256,
    mime: "image/png",
  });
  await fetch(upload.send.url, { method: "PUT", headers: upload.send.headers, body: bytes });
  const { id } = await api("POST", `/library/uploads/${upload.id}/finish`);

  await api("PATCH", "/provider-keys", { keys: { GEMINI_API_KEY: "gemini-test-value-1" } });
  await expect(api("POST", "/library/ai/jobs", { max_usd: 0.1 })).rejects.toThrow("ai_off");
  await api("PATCH", "/library/ai", { enabled: true, language: "vi" });
  expect(sent).toEqual([]);
  const job = await api("POST", "/library/ai/jobs", { ids: [id], max_usd: 0.1 });
  await expect
    .poll(async () => (await api("GET", `/library/ai/jobs/${job.id}`)).state, { timeout: 10_000 })
    .toBe("done");
  expect(sent).toHaveLength(1);
  // Case and accents do not matter in a search.
  const { assets } = await api("GET", "/library/assets?q=cao");
  expect(assets).toMatchObject([{ id, description: { text: "Một con cáo đỏ.", source: "ai" } }]);
  expect((await api("GET", `/library/assets/${id}/costs`)).enrichment.known_usd).toBeGreaterThan(0);

  await api("PATCH", "/library/ai", { semantic_search: true });
  const prepare = await api("POST", "/library/ai/jobs", { work: "embed", max_usd: 0.1 });
  await expect
    .poll(async () => (await api("GET", `/library/ai/jobs/${prepare.id}`)).state, {
      timeout: 10_000,
    })
    .toBe("done");
  const found = await api("POST", "/library/search", { q: "a wild animal in winter" });
  expect(found).toMatchObject({ by: "meaning", results: [{ asset: { id }, words: false }] });
  expect(sent).toHaveLength(3);
}, 30_000);
