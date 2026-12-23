/** Backups made on one server and restored on another one with its own bucket. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiResults } from "../src/library/ai-results.js";
import {
  BackupCipher,
  type SnapshotPart,
  backupTime,
  newRecoveryKey,
  openHeader,
  parseHeader,
  sealHeader,
  sha256Of,
} from "../src/library/backup-format.js";
import { migrateLibrary } from "../src/library/library-schema.js";
import { NOT_IN_BACKUPS, SNAPSHOT_TABLES } from "../src/library/snapshot-tables.js";
import { columnType } from "../src/library/snapshot-values.js";
import { ELSEWHERE, type Server, backupServer, copyFiles, sendBackup } from "./backup-setup.js";
import { DAY, SETTINGS } from "./library-helpers.js";
import { send } from "./library-runs.js";
import { memorySql } from "./usage-sql.js";

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => void vi.useRealTimers());

const post = (body: object = {}) => send("POST", body);

/** A server with files, a run, places and names, and a backup of it. */
async function filled() {
  const from = await backupServer();
  const project = await from.project("Summer");
  const job = await from.start(from.image);
  const [hero = "", second = ""] = await from.finish(job, ["hero.png", "second.png"]);
  const folder = (await from.ok("/library/folders", post({ name: "Drafts" }))).id;
  const inner = (await from.ok("/library/folders", post({ name: "New", parent_id: folder }))).id;
  const picks = (await from.ok("/library/collections", post({ name: "Picks" }))).id;
  const smart = (
    await from.ok("/library/collections", post({ name: "Reds", filter: { tags: "red" } }))
  ).id;
  await from.edit(hero, {
    name: "Hero shot",
    project_id: project,
    alias: "hero",
    folder_id: inner,
    tags: ["red"],
    rating: 4,
    add_to_collections: [picks],
  });
  const rerun = await from.ok(`/library/assets/${hero}/rerun`, post({ options: { seed: 8 } }));
  await from.finish(rerun.job_id, ["hero.png"]);
  const child = await from.start({ ...from.image, inputs: { ref: "@Summer/hero" } });
  const [edited = ""] = await from.finish(child, ["edited.png"]);
  await from.ok(
    "/library/cost-alerts",
    post({ name: "Big", metric: "storage_bytes", threshold: 5 }),
  );
  await from.ok("/library/storage-rate", send("PUT", { usd_per_gb_month: 0.02 }));
  const { recovery_key: recoveryKey } = await from.ok("/library/recovery-key", post());
  const backup = await from.ok("/library/backups", post());
  return { from, project, hero, second, edited, picks, smart, inner, child, recoveryKey, backup };
}

/** Everything about the files a client can see, without what belongs to a server. */
async function contentsOf(server: Server) {
  const { assets } = await server.ok("/library/assets");
  const lineage = [];
  const versions = [];
  for (const { id } of assets) {
    lineage.push(await server.ok(`/library/assets/${id}/lineage`));
    versions.push((await server.ok(`/library/assets/${id}/versions`)).versions);
  }
  const places = [];
  for (const kind of ["projects", "folders", "collections", "tags"]) {
    places.push(await server.ok(`/library/${kind}`));
  }
  return { assets, versions, lineage, places };
}

describe("a restore on a clean second server with another bucket", () => {
  it("brings back ids, aliases, versions, relations, counts and checksums", async () => {
    const { from, backup, recoveryKey, hero, edited, child } = await filled();
    const to = await backupServer({ settings: ELSEWHERE });
    await sendBackup(from, to, backup.id);
    await copyFiles(from, to);
    to.pass(3 * DAY);
    const request = { backup_id: backup.id, recovery_key: recoveryKey };

    const refused = await to.call("/library/restores", post(request));
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("storage_map_needed");
    expect(refused.body.error.message).toContain(SETTINGS.bucket);

    const started = await to.ok(
      "/library/restores",
      post({ ...request, storage_map: "connected" }),
    );
    expect(started.state).toBe("checking");
    // Nobody has seen the files in this bucket yet, so none is offered.
    expect((await to.ok(`/library/assets/${hero}`)).status).toBe("missing");
    to.pass(5000);
    await to.settle(to.a.userId);
    const done = await to.ok(`/library/restores/${started.id}`);
    expect(done).toMatchObject({
      state: "complete",
      files: { total: 4, waiting: 0, missing: 0, different: 0, disconnected: 0 },
      recovery_seconds: 5,
      report: { conflict_count: 0, renamed: [], aliases_dropped: [] },
    });
    expect(done.files.ok + done.files.size_only).toBe(4);
    expect(done.snapshot.age_seconds).toBeGreaterThanOrEqual(3 * 86_400);
    for (const [table, n] of Object.entries(backup.counts)) {
      expect(done.report.tables[table], table).toMatchObject({ in_backup: n });
    }
    expect(backup.counts).toMatchObject({ assets: 3, asset_versions: 4, runs: 3, run_inputs: 1 });

    expect(await contentsOf(to)).toEqual(await contentsOf(from));
    expect((await to.ok("/library/resolve?ref=@Summer/hero")).pinned_ref).toBe(
      `multix://media/${hero}@2`,
    );
    const { runs } = await to.ok(`/library/assets/${edited}/lineage`);
    expect(runs.map((r: { id: string }) => r.id)).toContain(child);
    const link = await to.ok(`/library/assets/${hero}/download?version=1`);
    expect(link.url).toContain(new URL(ELSEWHERE.endpoint as string).host);
    const old = await from.ok(`/library/assets/${hero}/download?version=1`);
    const [a, b] = await Promise.all([to.s3.fetch(link.url), from.s3.fetch(old.url)]);
    expect(await a.text()).toBe(await b.text());
  });

  it("brings back the trash and its rules, but no public link", async () => {
    const from = await backupServer();
    const [kept, left] = [from.add("kept.png"), from.add("left.png")];
    const project = await from.project("Summer");
    await from.edit(left, { project_id: project, alias: "hero" });
    await from.ok("/library/trash", post({ ids: [left] }));
    await from.edit(kept, { project_id: project, alias: "hero" });
    const rules = { trash_days: 90, draft_days: 14 };
    await from.ok(`/library/policies/${project}`, send("PUT", rules));
    const sharer = await from.a.key(["account", "library:read", "library:share"]);
    const shared = await from.call("/library/shares", post({ id: kept }), sharer);
    expect(shared.status).toBe(201);
    const { recovery_key: recoveryKey } = await from.ok("/library/recovery-key", post());
    const backup = await from.ok("/library/backups", post());
    expect(Object.keys(backup.counts)).not.toContain("shares");

    const to = await backupServer({ settings: ELSEWHERE });
    await sendBackup(from, to, backup.id);
    await copyFiles(from, to);
    const { report } = await to.ok(
      "/library/restores",
      post({ backup_id: backup.id, recovery_key: recoveryKey, storage_map: "connected" }),
    );
    expect(report).toMatchObject({ aliases_dropped: [], conflict_count: 0 });
    await to.settle(to.a.userId);
    const { files } = await to.ok("/library/trash");
    expect(files).toEqual((await from.ok("/library/trash")).files);
    expect(files).toHaveLength(1);
    expect((await to.ok("/library/policies")).policies).toEqual(
      (await from.ok("/library/policies")).policies,
    );
    expect((await to.ok("/library/shares")).shares).toEqual([]);
    expect((await to.ok("/library/resolve?ref=@Summer/hero")).asset.id).toBe(kept);
  });

  it("brings back a file that was deleted for good, if somebody has a copy", async () => {
    const from = await backupServer();
    await from.a.seed("11111111-2222-4333-8444-555555555555", "fox.png");
    await from.a.scan();
    const [{ id }] = (await from.ok("/library/assets")).assets;
    const { recovery_key: recoveryKey } = await from.ok("/library/recovery-key", post());
    const backup = await from.ok("/library/backups", post());
    const link = (await from.ok(`/library/assets/${id}/download`)).url;
    const copy = await (await from.s3.fetch(link)).arrayBuffer();
    const purger = await from.a.key(["account", "library:read", "library:write", "library:purge"]);
    await from.ok("/library/trash", post({ ids: [id] }));
    const wanted = { ids: [id], skip_wait: true };
    const { plan } = (await from.call("/library/purge", post(wanted), purger)).body;
    const purged = await from.call("/library/purge", post({ ...wanted, plan }), purger);
    expect(purged.body.purged).toBe(1);

    const restore = await from.ok(
      "/library/restores",
      post({ backup_id: backup.id, recovery_key: recoveryKey }),
    );
    await from.settle(from.a.userId);
    const path = `/library/restores/${restore.id}`;
    expect(await from.ok(path)).toMatchObject({ state: "partial", files: { missing: 1 } });
    const [missing] = (await from.ok(`${path}/missing`)).files;
    const { url, headers } = missing.send;
    await from.s3.fetch(url, { method: "PUT", headers, body: copy });
    await from.ok(`${path}/check`, { method: "POST" });
    await from.settle(from.a.userId);
    expect((await from.ok(path)).state).toBe("complete");
    expect((await from.ok(`/library/assets/${id}`)).status).toBe("ready");
  });

  it("can run again, and never undoes what happened since", async () => {
    const { from, backup, recoveryKey, hero, second, picks } = await filled();
    const to = await backupServer({ settings: ELSEWHERE });
    await sendBackup(from, to, backup.id);
    await copyFiles(from, to);
    const request = post({
      backup_id: backup.id,
      recovery_key: recoveryKey,
      storage_map: "connected",
    });
    await to.ok("/library/restores", request);
    await to.settle(to.a.userId);
    await to.edit(hero, {
      name: "Chosen",
      tags: [],
      remove_from_collections: [picks],
    });
    const before = await contentsOf(to);
    const again = await to.ok("/library/restores", request);
    await to.settle(to.a.userId);
    const { tables } = again.report;
    expect(Object.values(tables).map((t) => (t as { added: number }).added)).toEqual(
      Object.keys(tables).map(() => 0),
    );
    expect(tables.assets).toMatchObject({ unchanged: 2, kept: 1 });
    expect(tables.asset_tags).toMatchObject({ kept: 1 });
    expect(await contentsOf(to)).toEqual(before);
    expect(second).not.toBe("");
  });

  it("keeps the files where they are when asked, and moves them later when asked", async () => {
    const { from, backup, recoveryKey, hero } = await filled();
    const to = await backupServer({ settings: ELSEWHERE });
    await sendBackup(from, to, backup.id);
    const request = { backup_id: backup.id, recovery_key: recoveryKey };
    const kept = await to.ok("/library/restores", post({ ...request, storage_map: "keep" }));
    expect(kept).toMatchObject({ state: "partial", files: { total: 0, disconnected: 4 } });
    expect((await to.ok(`/library/assets/${hero}`)).status).toBe("disconnected");

    await copyFiles(from, to);
    const moved = await to.ok("/library/restores", post({ ...request, storage_map: "connected" }));
    expect(moved.report).toMatchObject({ moved: 4, disconnected: 0 });
    await to.settle(to.a.userId);
    expect((await to.ok(`/library/assets/${hero}`)).status).toBe("ready");
  });

  it("says which files did not arrive, takes them, and overwrites none", async () => {
    const { from, backup, recoveryKey } = await filled();
    const to = await backupServer({ settings: ELSEWHERE });
    await sendBackup(from, to, backup.id);
    await copyFiles(from, to);
    const keys = [...to.s3.objects.keys()].filter((key) => key.endsWith("second.png"));
    const [lost = ""] = keys;
    const content = to.s3.objects.get(lost)?.body as Uint8Array;
    to.s3.objects.delete(lost);
    const other = [...to.s3.objects.keys()].find((key) => key.endsWith("edited.png")) as string;
    to.s3.seed(other, "something else that was here before");
    const started = await to.ok(
      "/library/restores",
      post({ backup_id: backup.id, recovery_key: recoveryKey, storage_map: "connected" }),
    );
    await to.settle(to.a.userId);
    const path = `/library/restores/${started.id}`;
    expect(await to.ok(path)).toMatchObject({
      state: "partial",
      files: { missing: 1, different: 1 },
    });
    const { files, next_cursor } = await to.ok(`${path}/missing`);
    expect(files).toMatchObject([{ name: "second.png", bytes: content.byteLength }]);
    expect(next_cursor).toBeNull();
    const reader = await to.a.key(["library:read"]);
    expect((await to.call(`${path}/missing`, {}, reader)).status).toBe(403);
    // The mock refuses a body whose checksum is not the signed one, as S3 does.
    const { url, headers } = files[0].send;
    expect((await to.s3.fetch(url, { method: "PUT", headers, body: "wrong" })).status).toBe(400);
    to.s3.objects.set(lost, { body: content, mime: "image/png", storedAt: 1 });
    expect((await to.ok(`${path}/check`, post())).state).toBe("checking");
    await to.settle(to.a.userId);
    expect((await to.ok(path)).files).toMatchObject({ missing: 0, different: 1 });
  });
});

describe("a backup that cannot be trusted", () => {
  const partKeys = (server: Server) =>
    [...server.s3.objects.keys()].filter((key) => key.endsWith(".bin")).sort();
  const headerKey = (server: Server) =>
    [...server.s3.objects.keys()].find((key) => key.endsWith("backup.json")) as string;

  async function copied() {
    const w = await filled();
    const to = await backupServer({ settings: ELSEWHERE });
    await sendBackup(w.from, to, w.backup.id);
    const restore = (extra: object = {}) =>
      to.call(
        "/library/restores",
        post({
          backup_id: w.backup.id,
          recovery_key: w.recoveryKey,
          storage_map: "connected",
          ...extra,
        }),
      );
    const refused = async (code: string, extra: object = {}) => {
      const { status, body } = await restore(extra);
      expect(body.error?.code).toBe(code);
      expect(status).toBeGreaterThanOrEqual(400);
      expect((await to.ok("/library/assets")).assets).toEqual([]);
      expect((await to.ok("/library/restores")).restores).toEqual([]);
      return body.error.message as string;
    };
    return { ...w, to, restore, refused };
  }

  it("is refused as a whole when a part is changed, cut off or swapped", async () => {
    const { to, refused, restore } = await copied();
    const [first = "", other = ""] = partKeys(to);
    const original = to.s3.objects.get(first);
    const body = original?.body as Uint8Array;
    const put = (bytes: Uint8Array) =>
      to.s3.objects.set(first, { body: bytes, mime: null, storedAt: 1 });
    put(body.map((byte, i) => (i === 40 ? byte ^ 1 : byte)));
    expect(await refused("backup_corrupt")).toContain("part-00001.bin");
    expect(await refused("backup_corrupt", { preview: true })).toContain("part-00001.bin");
    put(body.slice(0, -5));
    await refused("backup_corrupt");
    put(to.s3.objects.get(other)?.body as Uint8Array);
    await refused("backup_corrupt");
    put(body);
    expect((await restore()).status).toBe(201);
  });

  it("is refused when a part or the header is missing, and works once it is there", async () => {
    const { to, refused, restore } = await copied();
    const [first = ""] = partKeys(to);
    const part = to.s3.objects.get(first);
    to.s3.objects.delete(first);
    expect(await refused("backup_incomplete")).toContain("part-00001.bin");
    to.s3.objects.set(first, part as never);
    const header = to.s3.objects.get(headerKey(to));
    const key = headerKey(to);
    to.s3.objects.delete(key);
    await refused("backup_incomplete");
    expect((await to.ok("/library/backups")).backups).toMatchObject([{ complete: false }]);
    to.s3.objects.set(key, header as never);
    expect((await restore()).status).toBe(201);
  });

  it("is refused with another recovery key, a mistyped one or none", async () => {
    const { refused, recoveryKey } = await copied();
    await refused("wrong_recovery_key", { recovery_key: await newRecoveryKey() });
    const typo = recoveryKey.replace(/.(_[0-9a-f]{8})$/, (_: string, end: string) => `x${end}`);
    await refused("bad_request", { recovery_key: typo });
    await refused("recovery_key_needed", { recovery_key: undefined });
  });

  it("is refused when it holds a value its column cannot have, though its key is right", async () => {
    const { to, refused, restore, recoveryKey, backup } = await copied();
    const cipher = (await BackupCipher.of(recoveryKey)) as BackupCipher;
    const original = to.s3.objects.get(headerKey(to));
    const header = parseHeader(new TextDecoder().decode(original?.body), backup.id);
    const { seal, manifest } = await openHeader(cipher, header);
    const salt = Uint8Array.from(atob(header.salt), (c) => c.charCodeAt(0));
    /** The same backup with one value in every row of a table, sealed as its owner would. */
    const change = async (table: string, column: string, value: unknown) => {
      const part = manifest.parts.find((p) => p.table === table) as (typeof manifest.parts)[number];
      const key = headerKey(to).replace("backup.json", part.name);
      const kept = to.s3.objects.get(key);
      const { columns, rows } = JSON.parse(
        await seal.open(part.name, kept?.body as Uint8Array),
      ) as SnapshotPart;
      const index = columns.indexOf(column);
      const changed = rows.map((row) => row.map((old, i) => (i === index ? value : old)));
      const body = await seal.seal(part.name, JSON.stringify({ table, columns, rows: changed }));
      to.s3.objects.set(key, { body, mime: null, storedAt: 1 });
      const sha256 = await sha256Of(body);
      const parts = manifest.parts.map((old) =>
        old === part ? { ...old, bytes: body.byteLength, sha256 } : old,
      );
      const again = await sealHeader(cipher, seal, backup.id, salt, { ...manifest, parts });
      to.s3.seed(headerKey(to), JSON.stringify(again));
      return () => {
        to.s3.objects.set(key, kept as never);
        to.s3.objects.set(headerKey(to), original as never);
      };
    };
    for (const [table, column, value] of [
      ["assets", "created_at", "zzz"],
      ["assets", "created_at", 8.64e15],
      ["assets", "name", 5],
      ["assets", "rating", 1.5],
      ["assets", "color", "zzz"],
      ["assets", "folder_id", "a b"],
      ["asset_versions", "bytes", -1],
      ["asset_versions", "cost_usd", "free"],
      ["runs", "outputs_json", "[null]"],
      ["runs", "request_json", "{}"],
      ["collection_filters", "filter_json", "{"],
    ] as const) {
      const undo = await change(table, column, value);
      expect(await refused("backup_corrupt")).toContain(`${table}.${column}`);
      await refused("backup_corrupt", { preview: true });
      undo();
    }
    // A value that is missing altogether shows only when the row goes in.
    const undo = await change("assets", "created_at", null);
    expect(await refused("backup_corrupt")).toContain("assets");
    undo();
    expect((await restore()).status).toBe(201);
    expect((await to.call("/library/assets")).status).toBe(200);
  });

  it("is refused when it is from a schema this server does not read", async () => {
    const { from, refused, recoveryKey, backup, to } = await copied();
    // The same backup, sealed again with another schema number.
    const cipher = await BackupCipher.of(recoveryKey);
    if (!cipher) throw new Error("no key");
    const text = new TextDecoder().decode(from.s3.objects.get(headerKey(from))?.body);
    const header = parseHeader(text, backup.id);
    const { seal, manifest } = await openHeader(cipher, header);
    const salt = Uint8Array.from(atob(header.salt), (c) => c.charCodeAt(0));
    for (const [schema, hint] of [
      [1, "older server"],
      [999, "newer server"],
    ] as const) {
      const changed = { ...manifest, schema_version: schema };
      const again = await sealHeader(cipher, seal, backup.id, salt, changed);
      to.s3.seed(headerKey(to), JSON.stringify(again));
      expect(await refused("backup_unsupported")).toContain(hint);
    }
    to.s3.seed(headerKey(to), JSON.stringify({ ...header, format: "multix.library-backup/v2" }));
    await refused("backup_unsupported");
    to.s3.seed(headerKey(to), "{");
    await refused("backup_corrupt");
  });
});

describe("making a backup", () => {
  it("shows the recovery key once, and replaces it only when asked", async () => {
    const w = await backupServer();
    const none = await w.call("/library/backups", post());
    expect(none.body.error.code).toBe("recovery_key_needed");
    const first = await w.ok("/library/recovery-key", post());
    expect(first.recovery_key).toMatch(/^mxrk_[0-9a-f]{64}_[0-9a-f]{8}$/);
    const second = await w.call("/library/recovery-key", post());
    expect(second.body.error.code).toBe("recovery_key_exists");
    expect(JSON.stringify(await w.ok("/library/backups"))).not.toContain(first.recovery_key);
    expect(w.core(w.a.userId).api.recoveryKey()).not.toContain(first.recovery_key.slice(5, 60));
    const replaced = await w.ok("/library/recovery-key", post({ replace: true }));
    expect(replaced.key_id).not.toBe(first.key_id);
    const own = await w.ok(
      "/library/recovery-key",
      post({ recovery_key: first.recovery_key, replace: true }),
    );
    expect(own).toEqual({ key_id: first.key_id, recovery_key: null });
  });

  it("stores nothing readable, and leaves out secrets, links and work under way", async () => {
    const { from, backup, recoveryKey } = await filled();
    await from.ok("/library/uploads", post({ name: "ticket.png", bytes: 5 }));
    const again = await from.ok("/library/backups", post());
    expect(again.not_included).toEqual({ pending_jobs: 0, pending_uploads: 1 });
    const stored = [...from.s3.objects].filter(([key]) => key.includes("/backups/"));
    expect(stored.length).toBeGreaterThan(4);
    for (const [, { body }] of stored) {
      const text = new TextDecoder("latin1").decode(body);
      for (const word of ["hero", "Summer", "red fox", SETTINGS.accessKeyId, "mxrk_"]) {
        expect(text).not.toContain(word);
      }
    }
    // What it holds once it is opened.
    const { api } = from.core(from.a.userId);
    const { parts } = api.stageSnapshot("look", null) as { parts: unknown[] };
    const rows = parts.map((_, i) => api.snapshotPart("look", i + 1)).join("\n");
    expect(rows).toContain("Hero shot");
    for (const word of [
      SETTINGS.accessKeyId,
      SETTINGS.secretAccessKey,
      "X-Amz-",
      "atlas-test-value",
      "mxk_",
      "mxrk_",
      recoveryKey.slice(5, 40),
      "ticket.png",
    ]) {
      expect(rows).not.toContain(word);
    }
    expect(Date.parse(backup.created_at)).toBe(backupTime(backup.id));
  });

  it("holds one project alone when asked", async () => {
    const { from, project, hero, inner, recoveryKey } = await filled();
    const backup = await from.ok("/library/backups", post({ project_id: project }));
    expect(backup).toMatchObject({
      project: { id: project, name: "Summer" },
      files: 2,
      counts: {
        assets: 1,
        asset_versions: 2,
        projects: 1,
        folders: 2,
        collections: 1,
        collection_filters: 0,
        runs: 2,
        run_inputs: 0,
      },
    });
    const to = await backupServer({ settings: ELSEWHERE });
    await sendBackup(from, to, backup.id);
    await copyFiles(from, to);
    const restored = await to.ok(
      "/library/restores",
      post({ backup_id: backup.id, recovery_key: recoveryKey, storage_map: "connected" }),
    );
    expect(restored.snapshot.project).toEqual({ id: project, name: "Summer" });
    const { assets } = await to.ok("/library/assets");
    expect(assets).toMatchObject([{ id: hero, alias: "hero", folder_id: inner }]);
    const gone = await from.call("/library/backups", post({ project_id: `prj_${"0".repeat(32)}` }));
    expect(gone.body.error.code).toBe("project_not_found");
  });

  it("reports its age, hands out its files and is deleted without the media", async () => {
    const { from, backup } = await filled();
    from.pass(2 * DAY);
    const { backups, latest_age_seconds: age } = await from.ok("/library/backups");
    expect(backups).toMatchObject([{ id: backup.id, complete: true }]);
    expect(age).toBeGreaterThanOrEqual(2 * 86_400);
    expect((await from.ok("/library")).backup).toMatchObject({
      recovery_key: true,
      last: { id: backup.id, project_id: null },
    });
    const { files } = await from.ok(`/library/backups/${backup.id}/files`);
    expect(files).toHaveLength(4);
    expect((await from.s3.fetch(files[0].url)).status).toBe(200);
    const media = [...from.s3.objects.keys()].filter((key) => key.endsWith(".png"));
    await from.ok(`/library/backups/${backup.id}`, { method: "DELETE" });
    expect((await from.ok("/library/backups")).backups).toEqual([]);
    expect([...from.s3.objects.keys()].sort()).toEqual(media.sort());
    expect((await from.ok("/library")).backup.last).toBeNull();
    const again = await from.call(`/library/backups/${backup.id}`, { method: "DELETE" });
    expect(again.body.error.code).toBe("backup_not_found");
  });

  it("keeps descriptions and who wrote them, but no job, setting or cost of a model", async () => {
    const { from, hero, second, recoveryKey } = await filled();
    const core = from.core(from.a.userId);
    const by = { provider: "gemini", model: "a-model", version: 1, runId: "library-ai:1" } as const;
    new AiResults(core.index).save(second, { description: "A fox", tags: ["fox"] }, by);
    await from.edit(hero, { description: "Mine" });
    core.api.saveAiSettings({ ...core.api.aiSettings(), enabled: true });
    const backup = await from.ok("/library/backups", post());

    const to = await backupServer({ settings: ELSEWHERE });
    await sendBackup(from, to, backup.id);
    await copyFiles(from, to);
    const request = { backup_id: backup.id, recovery_key: recoveryKey, storage_map: "connected" };
    await to.ok("/library/restores", post(request));
    await to.settle(to.a.userId);
    const files = async (server: Server) => {
      const found = await Promise.all(
        [hero, second].map((id) => server.ok(`/library/assets/${id}`)),
      );
      return found.map(({ description, tags, ai_tags }) => ({ description, tags, ai_tags }));
    };
    const restored = await files(to);
    expect(restored).toEqual(await files(from));
    expect(restored).toMatchObject([
      { description: { text: "Mine", source: "user" }, ai_tags: [] },
      { description: { text: "A fox", source: "ai", model: "a-model" }, ai_tags: ["fox"] },
    ]);
    expect((await to.ok("/library/assets?q=fox")).assets).toHaveLength(1);
    expect(to.core(to.a.userId).api.aiSettings().enabled).toBe(false);
    expect(to.core(to.a.userId).api.aiJobs()).toEqual([]);
    // What was described there is not paid for again here.
    const there = to.core(to.a.userId).api;
    const settings = { ...there.aiSettings(), enabled: true, model: "a-model" };
    there.saveAiSettings(settings);
    const plan = there.aiPlan({ work: "describe", ids: [second], again: false });
    expect(plan).toMatchObject({ files: 0, skipped: { done: 1 } });
  });

  it("does not cross accounts", async () => {
    const { from, backup } = await filled();
    const b = await from.account({ id: 2, login: "hubot" });
    await b.connect(SETTINGS);
    expect((await b.call("/library/backups")).body.backups).toEqual([]);
    const theirs = await b.call(`/library/backups/${backup.id}/download`);
    expect(theirs.body.error.code).toBe("backup_not_found");
  });
});

it("takes a library of many parts and pages", { timeout: 60_000 }, async () => {
  const from = await backupServer();
  const many = 1201;
  const { index } = from.core(from.a.userId);
  index.sql.transaction(() => {
    for (let i = 0; i < many; i++) from.add(`file-${i}-${"x".repeat(200)}.png`);
  });
  const { recovery_key: recoveryKey } = await from.ok("/library/recovery-key", post());
  const backup = await from.ok("/library/backups", post());
  expect(backup).toMatchObject({ files: many, counts: { assets: many, asset_versions: many } });
  expect(backup.parts).toBeGreaterThan(3);
  const listed = new Set<string>();
  for (let cursor = ""; ; ) {
    const page = await from.ok(`/library/backups/${backup.id}/files?cursor=${cursor}`);
    for (const { asset_id } of page.files) listed.add(asset_id);
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  expect(listed.size).toBe(many);

  const to = await backupServer({ settings: ELSEWHERE });
  await sendBackup(from, to, backup.id);
  const restore = await to.ok(
    "/library/restores",
    post({ backup_id: backup.id, recovery_key: recoveryKey, storage_map: "connected" }),
  );
  await to.settle(to.a.userId);
  const path = `/library/restores/${restore.id}`;
  expect((await to.ok(path)).files).toMatchObject({ total: many, missing: many });
  const missing = new Set<string>();
  for (let cursor = ""; ; ) {
    const page = await to.ok(`${path}/missing?cursor=${cursor}`);
    for (const { asset_id } of page.files) missing.add(asset_id);
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  expect(missing).toEqual(listed);
});

describe("a restore into a library that has something already", () => {
  it("keeps ids, and finds free names and aliases", async () => {
    const { from, backup, recoveryKey, hero, project } = await filled();
    const to = await backupServer({ settings: ELSEWHERE });
    const own = await to.project("summer");
    await sendBackup(from, to, backup.id);
    const { report } = await to.ok(
      "/library/restores",
      post({ backup_id: backup.id, recovery_key: recoveryKey, storage_map: "connected" }),
    );
    expect(report.renamed).toEqual([{ id: project, from: "Summer", to: "Summer (2)" }]);
    const { projects } = await to.ok("/library/projects");
    expect(projects.map((p: { id: string }) => p.id).sort()).toEqual([own, project].sort());
    expect((await to.ok(`/library/assets/${hero}`)).alias_ref).toBe("@summer-2/hero");
  });

  it("reports a file that is stored where another one is, and keeps the other", async () => {
    const { from, backup, recoveryKey, hero } = await filled();
    const to = await backupServer();
    // A scan of the same bucket found its files first, with ids of their own.
    for (const [key, object] of from.s3.objects) to.s3.objects.set(key, object);
    await to.ok("/library/backfill", post({}));
    await to.settle(to.a.userId);
    const before = (await to.ok("/library/assets")).assets;
    expect(before).toHaveLength(4);
    const restored = await to.ok(
      "/library/restores",
      post({ backup_id: backup.id, recovery_key: recoveryKey }),
    );
    expect(restored).toMatchObject({ state: "partial", report: { conflict_count: 4 } });
    expect(restored.report.conflicts[0].reason).toBe("object_in_use");
    expect((await to.ok("/library/assets")).assets).toEqual(before);
    expect((await to.call(`/library/assets/${hero}`)).status).toBe(404);
  });
});

it("decides for every table and column of the schema whether and how it is in a backup", () => {
  const sql = memorySql();
  migrateLibrary(sql);
  const tables = sql.exec<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  );
  for (const { name } of tables) {
    if (NOT_IN_BACKUPS[name]) continue;
    const columns = sql.exec<{ name: string; type: string }>(
      "SELECT name, type FROM pragma_table_info(?)",
      name,
    );
    for (const column of columns) {
      expect(columnType(column.name), `${name}.${column.name}`).toBe(column.type);
    }
    expect([...(SNAPSHOT_TABLES[name]?.columns ?? [])].sort(), name).toEqual(
      columns.map((c) => c.name).sort(),
    );
  }
  expect(Object.keys(SNAPSHOT_TABLES).length + Object.keys(NOT_IN_BACKUPS).length).toBe(
    tables.length,
  );
});
