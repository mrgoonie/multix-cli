/** Snapshot rules on a feed that is not a model list: the primitives are generic. */

import { describe, expect, it } from "vitest";
import { contentRevision } from "../../../../src/catalog/discovery/provenance.js";
import {
  type JsonStore,
  type RefreshOptions,
  type SnapshotRead,
  loadSnapshot,
} from "../../../../src/catalog/discovery/snapshot.js";
import { HttpError } from "../../../../src/core/errors.js";
import { memoryStore } from "../../../helpers/discovery-fixtures.js";

interface Price {
  id: string;
  usd: number;
  seen?: string;
}

const MINUTE = 60_000;

function feed(store: JsonStore = memoryStore()) {
  const state = {
    now: Date.parse("2026-12-01T00:00:00Z"),
    reads: 0,
    next: (): SnapshotRead<Price> => ({ items: [{ id: "a", usd: 1 }], requests: 1 }),
  };
  const load = (extra: Partial<RefreshOptions<Price>> = {}) =>
    loadSnapshot<Price>({
      source: "price-feed",
      source_url: "https://feed.example.com/prices",
      source_kind: "external_feed",
      store,
      ttl_ms: 60 * MINUTE,
      now: () => state.now,
      volatile: ["seen"],
      read: async () => {
        state.reads++;
        return state.next();
      },
      ...extra,
    });
  return { state, load, store };
}

describe("loadSnapshot", () => {
  it("stamps source, kind, time and a content revision", async () => {
    const { load } = feed();
    const { state, snapshot } = await load();
    expect(state).toBe("fresh");
    expect(snapshot).toMatchObject({
      schema: "multix.snapshot/v1",
      source: "price-feed",
      source_url: "https://feed.example.com/prices",
      source_kind: "external_feed",
      fetched_at: "2026-12-01T00:00:00.000Z",
      revision: await contentRevision([{ id: "a", usd: 1 }]),
      changes: [],
    });
  });

  it("ignores volatile fields and item order, and lists changes by id", async () => {
    const { state, load } = feed();
    state.next = () => ({
      items: [
        { id: "b", usd: 2, seen: "x" },
        { id: "a", usd: 1 },
      ],
      requests: 1,
    });
    const first = await load();
    state.now += 61 * MINUTE;
    state.next = () => ({
      items: [
        { id: "a", usd: 1 },
        { id: "b", usd: 2, seen: "y" },
      ],
      requests: 1,
    });
    const same = await load();
    expect(same.snapshot?.revision).toBe(first.snapshot?.revision);
    expect(same.snapshot?.changes).toEqual([]);
    state.now += 61 * MINUTE;
    state.next = () => ({
      items: [
        { id: "c", usd: 3 },
        { id: "a", usd: 1.5 },
      ],
      requests: 1,
    });
    const next = await load();
    expect(next.snapshot?.changes.map((c) => [c.id, c.kind, c.fields])).toEqual([
      ["a", "changed", [{ field: "usd", from: 1, to: 1.5 }]],
      ["b", "removed", undefined],
      ["c", "added", undefined],
    ]);
  });

  it("backs off after failures, doubling the pause, and a forced refresh may retry", async () => {
    const { state, load } = feed();
    state.next = () => {
      throw new Error("connection reset");
    };
    expect(await load()).toEqual({
      state: "unavailable",
      error: "connection reset",
      retry_at: "2026-12-01T00:02:00.000Z",
    });
    await load();
    expect(state.reads).toBe(1);
    state.now += 2 * MINUTE;
    expect((await load()).retry_at).toBe("2026-12-01T00:06:00.000Z");
    await load({ refresh: true });
    expect(state.reads).toBe(3);
    state.next = () => ({ items: [{ id: "a", usd: 1 }], requests: 1 });
    expect((await load({ refresh: true })).state).toBe("fresh");
    state.now += 61 * MINUTE;
    state.next = () => {
      throw new Error("again");
    };
    expect((await load()).retry_at).toBe("2026-12-01T01:05:00.000Z"); // the count started over
  });

  it("does not trust an endless Retry-After", async () => {
    const { state, load } = feed();
    state.next = () => {
      throw new HttpError(429, "slow", "https://feed.example.com/prices", 90 * 24 * 60 * MINUTE);
    };
    expect((await load()).retry_at).toBe("2026-12-01T06:00:00.000Z");
  });

  it("treats a corrupt, foreign or future-dated copy as no copy", async () => {
    for (const value of [
      "text",
      { schema: "multix.snapshot/v9", source: "price-feed", items: [], changes: [] },
      {
        schema: "multix.snapshot/v1",
        source: "price-feed",
        fetched_at: "2030-01-01T00:00:00Z",
        items: [],
        changes: [],
      },
    ]) {
      const store = memoryStore();
      await store.put("snapshot-price-feed", value);
      const { state, load } = feed(store);
      state.next = () => {
        throw new Error("down");
      };
      expect(await load()).toMatchObject({ state: "unavailable" });
    }
  });

  it("still answers when the store cannot be read or written", async () => {
    const broken: JsonStore = {
      get: () => Promise.reject(new Error("no disk")),
      put: () => Promise.reject(new Error("no disk")),
    };
    expect((await feed(broken).load()).state).toBe("fresh");
  });

  it("looks up what a complete list lacks and records only confirmed removals", async () => {
    const { state, load } = feed();
    const item = (id: string) => ({ id, usd: 1 });
    state.next = () => ({ items: ["a", "gap", "gone", "z"].map(item), requests: 1 });
    await load();
    state.now += 61 * MINUTE;
    state.next = () => ({ items: [item("a")], requests: 1 });
    const { snapshot } = await load({
      expected: ["wanted"],
      lookup: async (id) => {
        if (id === "z") throw new Error("timeout");
        return id === "gap" ? item(id) : null;
      },
    });
    expect(snapshot?.items.map((i) => i.id)).toEqual(["a", "gap", "z"]);
    expect(snapshot?.unconfirmed).toEqual({ z: "2026-12-01T00:00:00.000Z" });
    expect(snapshot?.unresolved).toEqual(["wanted"]);
    expect(snapshot?.changes.map((c) => [c.id, c.kind])).toEqual([["gone", "removed"]]);
    expect(snapshot?.requests).toBe(4);
  });
});
