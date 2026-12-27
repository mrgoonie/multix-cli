import { expect, it } from "vitest";
import type { QaRun } from "../../src/video-qa/types.js";
import { parseQaRun } from "../../src/video-qa/validation.js";
import type { LibraryCore } from "../src/library/library-core.js";
import { LIBRARY_SCHEMA_VERSION } from "../src/library/library-schema.js";
import { accountFolder, storageBindingOf } from "../src/library/storage-binding.js";
import { analysisD1 } from "./analysis-d1.js";
import { SETTINGS, world } from "./library-helpers.js";

const sha256 = "a".repeat(64);
const page = { offset: 0, limit: 20 };

function run(n: number, extra: Partial<QaRun> = {}): QaRun {
  return parseQaRun({
    format: "multix.qa/v1",
    key: n.toString(16).padStart(64, "0"),
    sha256,
    model: "gemini-decision-2",
    preset: "cinematic",
    rubric_version: "film-v1",
    created_at: new Date(Date.UTC(2026, 9, 25) + n).toISOString(),
    duration_s: 2,
    fps: 12,
    adaptive: true,
    action: "Mở cửa",
    ranges: [
      {
        start_s: 0,
        end_s: 2,
        score: 6,
        decision: "trim",
        verified: true,
        scores: {
          motion: { value: 6, confidence: 0.9, probabilities: { clean: 0.2, minor: 0.8 } },
          action: { value: 9, confidence: 0.9 },
        },
        defects: [{ type: "motion", start_s: 0, end_s: 2, severity: "minor", probability: 0.8 }],
        sample_times_s: [0, 0.5, 1, 1.5],
      },
    ],
    usage: { input_tokens: 1024, output_tokens: 0, cost_usd: 0.001, requests: 2 },
    ...extra,
  });
}

async function video(core: LibraryCore, name = "door.mp4", previous?: string) {
  const binding = await storageBindingOf(SETTINGS);
  core.index.saveBinding(binding);
  const key = `${await accountFolder("owner", "jobs")}/${name}`;
  return core.index.record(
    {
      bindingId: binding.id,
      key,
      name,
      bytes: 4,
      storedAt: 1000,
      source: "generated",
      project: "film",
      sha256,
    },
    previous,
  ).assetId;
}

it("keeps independent immutable runs, validates the version and searches only its current assessments", async () => {
  const core = world().core("owner");
  const { api } = core;
  const id = await video(core);
  expect(await api.saveQa(id, 2, run(1))).toBe(false);
  expect(await api.saveQa(await video(core, "still.png"), 1, run(1))).toBe(false);
  expect(await api.saveQa(id, 1, run(1, { sha256: "b".repeat(64) }))).toBe(false);
  const newer = run(2, { action: "MỞ CỬA" });
  const other = run(3, { preset: "anime" });
  const different = run(4, { action: "Đóng cửa" });
  for (const report of [newer, run(1), other, different, run(1, { action: "Duplicate" })]) {
    expect(await api.saveQa(id, 1, report)).toBe(true);
  }
  expect(await api.qaRuns(id, 1, 2)).toEqual([different, other]);
  expect(await api.qaRuns(id, 1, 1, run(1).key)).toEqual([run(1)]);
  expect(await api.qaRuns(id, 1, 1, undefined, { action: "mở cửa", preset: "cinematic" })).toEqual([
    newer,
  ]);
  expect(await api.qaRuns(id, 1, 20, run(5).key)).toEqual([]);
  const row = (report: QaRun) => ({
    assetId: id,
    version: 1,
    name: "door.mp4",
    project: "film",
    run: report,
  });
  expect(await api.queryQa(page)).toEqual([row(different)]);
  expect(await api.queryQa({ ...page, action: "mở cửa" })).toEqual([row(other)]);
  expect(await api.queryQa({ ...page, preset: "cinematic" })).toEqual([row(different)]);
  expect(
    await api.queryQa({ ...page, action: "mở cửa", preset: "cinematic", project: "film" }),
  ).toEqual([row(newer)]);
  const next = await video(core, "next.mp4");
  await api.saveQa(next, 1, run(1));
  const filtered = { action: "mở cửa", limit: 1 };
  expect(await api.queryQa({ ...filtered, offset: 0 })).toEqual([row(other)]);
  expect(await api.queryQa({ ...filtered, offset: 1 })).toEqual([
    { ...row(run(1)), assetId: next, name: "next.mp4" },
  ]);
  expect(await api.queryQa({ ...filtered, offset: 2 })).toEqual([]);
  api.trashAssets([next], false);
  expect(await api.queryQa({ ...page, project: "other" })).toEqual([]);
  await video(core, "second.mp4", id);
  expect(await api.queryQa(page)).toEqual([]);
  expect(await api.qaRuns(id, 1, 20)).toHaveLength(4);
  expect(await api.saveQa(id, 2, run(1))).toBe(true);
  expect(await api.qaRuns(id, 2, 20)).toEqual([run(1)]);
  expect(await api.queryQa(page)).toEqual([{ ...row(run(1)), version: 2 }]);
  api.trashAssets([id], false);
  expect(await api.saveQa(id, 1, run(5))).toBe(false);
  expect(await api.qaRuns(id, 1, 20)).toEqual([]);
  expect(await api.queryQa(page)).toEqual([]);
  expect(core.nextDue()).toBeNull();
});

it("backfills SQLite runs into D1, reads their payloads there, and catches up after unbinding", async () => {
  const old = world().core("owner");
  const id = await video(old);
  for (let i = 1; i <= 18; i++) await old.api.saveQa(id, 1, run(i));
  const db = await analysisD1();
  const hosted = world({ analysisDb: db });
  const sql = old.index.sql;
  const core = hosted.open("owner", sql);
  await hosted.settle("owner");
  expect(core.nextDue()).toBeNull();
  const count = () => db.prepare("SELECT count(*) AS n FROM video_qa_runs").first("n");
  expect(await count()).toBe(18);
  const offline = world().open("owner", sql);
  await offline.api.saveQa(id, 1, run(19));
  const { api } = hosted.open("owner", sql);
  expect(await api.qaRuns(id, 1, 2)).toEqual([run(19), run(18)]);
  expect(await count()).toBe(19);
  expect(await db.prepare("SELECT count(*) AS n FROM video_analyses").first("n")).toBe(0);
  const row = await db
    .prepare("SELECT * FROM video_qa_runs ORDER BY created_at DESC LIMIT 1")
    .first();
  expect(row).toMatchObject({
    account_id: "owner",
    asset_id: id,
    version: 1,
    run_key: run(19).key,
  });
  expect(JSON.parse(String(row?.run_json))).toEqual(run(19));
  // A hosted read cannot pass this check if it uses the recovery JSON.
  sql.exec("UPDATE asset_qa_runs SET run_json = '{}'");
  expect(await api.qaRuns(id, 1, 1, run(1).key)).toEqual([run(1)]);
  expect((await api.queryQa(page)).map((r) => r.run)).toEqual([run(19)]);
}, 30_000);

it("round-trips a project snapshot to a second account with the same ids and keeps D1 private", async () => {
  const db = await analysisD1();
  const w = world({ analysisDb: db });
  const owner = w.core("owner");
  const id = await video(owner);
  for (let n = 1; n <= 17; n++) await owner.api.saveQa(id, 1, run(n));
  const from = owner.api;
  const snapshot = from.stageSnapshot("source", from.get(id)?.projectId ?? null);
  if (!snapshot) throw new Error("Snapshot missing");
  expect(snapshot.counts.asset_qa_runs).toBe(17);
  const to = w.core("second").api;
  for (let n = 1; n <= snapshot.parts.length; n++) {
    const part = from.snapshotPart("source", n);
    if (!part) throw new Error("Snapshot part missing");
    to.stageRestorePart("target", n, part);
  }
  const result = to.commitRestore("target", {
    backupId: "source",
    snapshotAt: w.clock.now(),
    startedAt: w.clock.now(),
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    project: snapshot.project,
    counts: snapshot.counts,
    parts: snapshot.parts.length,
    connected: await storageBindingOf(SETTINGS),
    moved: [],
  });
  expect(result).toMatchObject({ report: { tables: { asset_qa_runs: { added: 17 } } } });
  expect(await to.qaRuns(id, 1, 20)).toEqual(await from.qaRuns(id, 1, 20));
  const key = run(18).key;
  await from.saveQa(id, 1, run(18));
  await to.saveQa(id, 1, run(18, { preset: "anime" }));
  expect(await from.qaRuns(id, 1, 1, key)).toEqual([run(18)]);
  expect(await to.qaRuns(id, 1, 1, key)).toEqual([run(18, { preset: "anime" })]);
  expect(await db.prepare("SELECT count(*) AS n FROM video_qa_runs").first("n")).toBe(36);
}, 30_000);

it("retries interrupted writes and purges after restart without reporting success early", async () => {
  const db = await analysisD1();
  const w = world({ analysisDb: db });
  const core = w.core("owner");
  const id = await video(core);
  const down = () => db.prepare("ALTER TABLE video_qa_runs RENAME TO unavailable").run();
  const up = () => db.prepare("ALTER TABLE unavailable RENAME TO video_qa_runs").run();
  const count = () => db.prepare("SELECT count(*) AS n FROM video_qa_runs").first("n");
  await down();
  await expect(core.api.saveQa(id, 1, run(1))).rejects.toThrow("Could not store video QA");
  const restarted = w.open("owner", core.index.sql);
  expect(restarted.nextDue()).toBeGreaterThan(w.clock.now());
  await up();
  w.clock.advance(60_000);
  await w.settle("owner");
  expect(await count()).toBe(1);
  const { api } = restarted;
  await Promise.all([api.saveQa(id, 1, run(1)), api.saveQa(id, 1, run(2))]);
  expect(await count()).toBe(2);
  api.trashAssets([id], false);
  expect(await api.qaRuns(id, 1, 20)).toEqual([]);
  const args = { ids: [id], skipWait: true, active: { assetIds: [], traceIds: [] } };
  const preview = await api.purge({ ...args, plan: null });
  if (!("plan" in preview) || !preview.plan) throw new Error("Purge plan missing");
  const purge = () => api.purge({ ...args, plan: preview.plan });
  await down();
  expect(await purge()).toEqual({ problem: "analysis_pending" });
  expect(core.index.sql.exec("SELECT * FROM asset_qa_runs")).toEqual([]);
  expect(restarted.nextDue()).toBeGreaterThan(w.clock.now());
  await up();
  expect(await count()).toBe(2);
  expect(await purge()).toMatchObject({ files: [{ id, state: "purged" }] });
  expect(await count()).toBe(0);
  expect(restarted.nextDue()).toBeNull();
}, 30_000);
