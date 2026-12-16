/**
 * The cached TopView API Platform catalog: a cache-only read (an ordinary run
 * that did not ask for a price) never fetches, and a fresh read is cached.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readPlatformCatalog } from "../../../../src/providers/topview/node-catalog-cache.js";

const BASE = "https://platform-backend.topview.ai";
const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "multix-topview-cache-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const page = {
  code: 200,
  data: { items: [{ displayName: "Topview T1", offers: [] }], nextCursor: "" },
};

describe("readPlatformCatalog", () => {
  it("cacheOnly never fetches: nothing cached is unavailable, a cached copy is returned", async () => {
    const dir = tempDir();
    let calls = 0;
    const fetch = async () => {
      calls++;
      return new Response(JSON.stringify(page), {
        headers: { "content-type": "application/json" },
      });
    };
    const none = await readPlatformCatalog({ baseUrl: BASE, dir, fetch, cacheOnly: true });
    expect(none).toMatchObject({ state: "unavailable", models: [] });
    expect(calls).toBe(0);
    const fresh = await readPlatformCatalog({ baseUrl: BASE, dir, fetch });
    expect(fresh.state).toBe("fresh");
    expect(calls).toBe(1);
    const later = Date.now() + 2 * 86_400_000;
    const cached = await readPlatformCatalog({
      baseUrl: BASE,
      dir,
      fetch,
      cacheOnly: true,
      ttlSeconds: 60,
      now: () => later,
    });
    expect(cached).toMatchObject({ state: "stale", models: [{ displayName: "Topview T1" }] });
    expect(calls).toBe(1);
  });
});
