import { describe, expect, it } from "vitest";
import { BackfillStore } from "../src/library/backfill-store.js";
import { LibraryIndex, isAssetCursor } from "../src/library/library-index.js";
import { LIBRARY_SCHEMA_VERSION, migrateLibrary } from "../src/library/library-schema.js";
import type { ObjectRecord } from "../src/library/library-types.js";
import { storageBindingOf } from "../src/library/storage-binding.js";
import { OTHER_BUCKET, SETTINGS } from "./library-helpers.js";
import { memorySql, testClock } from "./usage-sql.js";

const object = (key: string, extra: Partial<ObjectRecord> = {}): ObjectRecord => ({
  bindingId: "sb_a",
  key,
  name: key.split("/").at(-1) as string,
  source: "generated",
  bytes: 10,
  storedAt: 1_000,
  ...extra,
});

describe("library schema", () => {
  it("applies once, and again without changing anything", () => {
    const sql = memorySql();
    const tables = () =>
      sql.exec("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name");
    const index = new LibraryIndex(sql);
    const { assetId } = index.record(object("a.png"));
    const before = tables();
    migrateLibrary(sql);
    const again = new LibraryIndex(sql);
    expect(tables()).toEqual(before);
    expect(again.get(assetId)?.name).toBe("a.png");
    expect(sql.exec("SELECT key, value FROM library_meta ORDER BY key")).toEqual([
      { key: "schema_version", value: String(LIBRARY_SCHEMA_VERSION) },
      { key: "snapshot_format", value: "multix.library/v1" },
    ]);
  });

  it("keeps an unfinished scan apart from checks when it gains the trash", () => {
    const sql = memorySql();
    migrateLibrary(sql, 7);
    sql.exec(
      `INSERT INTO backfills (id, binding_id, dry_run, state, prefixes_json, started_at, updated_at)
       VALUES ('bf_1', 'sb_a', 0, 'running', '["multix/a"]', 1, 1)`,
    );
    migrateLibrary(sql);
    const clock = testClock();
    expect(new BackfillStore(sql, clock.now).latest()).toMatchObject({ id: "bf_1", missing: 0 });
    expect(new BackfillStore(sql, clock.now, "check").latest()).toBeNull();
  });

  it("leaves a database written by a newer version alone", () => {
    const sql = memorySql();
    migrateLibrary(sql);
    sql.exec("UPDATE library_meta SET value = '99' WHERE key = 'schema_version'");
    migrateLibrary(sql);
    expect(sql.exec("SELECT value FROM library_meta WHERE key = 'schema_version'")).toEqual([
      { value: "99" },
    ]);
  });
});

describe("storage binding", () => {
  it("names the bucket, not the credentials, directory or public URL", async () => {
    const id = (await storageBindingOf(SETTINGS)).id;
    const same = {
      ...SETTINGS,
      accessKeyId: "ANOTHERACCESSKEY0002",
      secretAccessKey: "another-secret-0123456789",
      prefix: "elsewhere",
      publicBaseUrl: "https://media.example.com",
      linkExpirySeconds: 60,
    };
    expect((await storageBindingOf(same)).id).toBe(id);
    expect(JSON.stringify(await storageBindingOf(SETTINGS))).not.toContain(SETTINGS.accessKeyId);
    expect((await storageBindingOf(OTHER_BUCKET)).id).not.toBe(id);
    const s3 = { ...SETTINGS, accountId: undefined, endpoint: "https://s3.example.com" };
    const ids = await Promise.all(
      [s3, { ...s3, region: "eu-west-1" }, { ...s3, addressing: "virtual" as const }].map(
        async (settings) => (await storageBindingOf(settings)).id,
      ),
    );
    expect(new Set([id, ...ids]).size).toBe(4);
    expect((await storageBindingOf({ ...s3, region: "us-east-1" })).id).toBe(ids[0]);
  });
});

describe("library index", () => {
  it("keeps one asset per object and only fills in what was unknown", () => {
    const clock = testClock();
    const index = new LibraryIndex(memorySql(), clock.now);
    const first = index.record(object("job/cat.png"));
    expect(first.outcome).toBe("added");
    expect(index.get(first.assetId)).toMatchObject({
      provider: null,
      model: null,
      sha256: null,
      durationS: null,
      mime: null,
      kind: "image",
    });
    const details = { provider: "gemini", model: "nano", sha256: "ab", etag: "e1" };
    expect(index.record(object("job/cat.png", details))).toEqual({
      outcome: "existing",
      assetId: first.assetId,
      version: 1,
    });
    index.record(object("job/cat.png", { provider: "fal", etag: "e1" }));
    expect(index.get(first.assetId)).toMatchObject({ ...{ provider: "gemini", model: "nano" } });
    expect(index.list({ provider: "gemini", query: "NANO" }).assets).toHaveLength(1);
  });

  it("reports an object that changed under its key and keeps the first record", () => {
    const index = new LibraryIndex(memorySql());
    const { assetId } = index.record(object("k", { etag: "e1" }));
    expect(index.record(object("k", { bytes: 11 })).outcome).toBe("size_changed");
    expect(index.record(object("k", { etag: "e2" })).outcome).toBe("content_changed");
    expect(index.get(assetId)?.bytes).toBe(10);
  });

  it("gives the same key in another bucket its own id", () => {
    const index = new LibraryIndex(memorySql());
    const a = index.record(object("multix/x/a.png"));
    const b = index.record(object("multix/x/a.png", { bindingId: "sb_b" }));
    expect(b.outcome).toBe("added");
    expect(b.assetId).not.toBe(a.assetId);
    expect(index.get(a.assetId)?.bindingId).toBe("sb_a");
  });

  it("finds Vietnamese names with and without diacritics", () => {
    const index = new LibraryIndex(memorySql());
    index.record(object("j/Ảnh Đẹp Đà Nẵng.png"));
    for (const query of ["ảnh đẹp", "anh dep", "DA nang"]) {
      expect(index.list({ query }).assets).toHaveLength(1);
    }
    expect(index.list({ query: "ha noi" }).assets).toHaveLength(0);
    expect(index.list({ query: "100%" }).assets).toHaveLength(0);
  });

  it("marks an object missing and found again", () => {
    const index = new LibraryIndex(memorySql(), () => 5);
    const { assetId } = index.record(object("k"));
    index.markMissing(assetId, true);
    expect(index.get(assetId)?.missingAt).toBe(5);
    index.markMissing(assetId, false);
    expect(index.get(assetId)?.missingAt).toBeNull();
    index.markMissing(assetId, true);
    index.record(object("k"));
    expect(index.get(assetId)?.missingAt).toBeNull();
  });

  it("pages through 10,000 assets by index, without gaps while new ones arrive", () => {
    const sql = memorySql();
    const index = new LibraryIndex(sql);
    sql.transaction(() => {
      for (let i = 0; i < 10_000; i++) {
        // Ten assets share each timestamp, so the id has to break ties.
        const extra = { storedAt: Math.floor(i / 10), project: i % 2 ? "web" : "ads" };
        index.record(object(`job/${i}.${i % 4 ? "png" : "mp4"}`, extra));
      }
    });
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: ReturnType<LibraryIndex["list"]> = index.list({}, cursor, 100);
      for (const asset of page.assets) seen.add(asset.id);
      cursor = page.nextCursor;
      if (cursor) expect(isAssetCursor(cursor)).toBe(true);
      if (pages++ === 3) index.record(object("job/new.png", { storedAt: 99_999 }));
    } while (cursor);
    expect(pages).toBe(100);
    expect(seen.size).toBe(10_000);
    expect(index.list({ kind: "video", project: "ads" }, null, 5).assets).toHaveLength(5);
  });

  it("answers each page from an index, never by sorting the library", () => {
    const sql = memorySql();
    const index = new LibraryIndex(sql);
    index.record(object("a"));
    const exec = sql.exec.bind(sql);
    let detail = "";
    sql.exec = ((query: string, ...params: never[]) => {
      const rows = sql.db.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...params);
      detail = rows.map((row) => row.detail).join("\n");
      return exec(query, ...params);
    }) as typeof sql.exec;
    const cursor = `5.med_${"0".repeat(32)}`;
    for (const [filter, name] of [
      [{}, "assets_created"],
      [{ kind: "image" }, "assets_kind"],
      [{ source: "synced" }, "assets_source"],
      [{ provider: "fal" }, "assets_provider"],
      [{ project: "web" }, "assets_project"],
    ] as const) {
      index.list(filter, cursor);
      expect(detail).toContain(`USING INDEX ${name}`);
      expect(detail).not.toContain("TEMP B-TREE");
    }
  });
});
