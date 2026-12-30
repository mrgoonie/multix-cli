import { expect, it } from "vitest";
import type { QaRun } from "../../src/video-qa/types.js";
import {
  type JobCompletion,
  completionRecords,
  deliverCompletion,
  qaCompletion,
} from "../src/jobs/job-completion.js";
import { jobPrefixOf } from "../src/library/account-library.js";
import { accountFolder, sha256Hex, storageBindingOf } from "../src/library/storage-binding.js";
import { analysisD1 } from "./analysis-d1.js";
import { SETTINGS, world } from "./library-helpers.js";

const userId = "owner";
const jobId = "11111111-1111-4111-8111-111111111111";

async function submitted(command: string, analysisDb?: D1Database) {
  const w = world({ analysisDb });
  const { api, index } = w.core(userId);
  const env = { MULTIX_LIBRARY: w.namespace };
  const binding = await storageBindingOf(SETTINGS);
  const keyPrefix = await jobPrefixOf(userId)(SETTINGS, jobId);
  const source = "source bytes";
  const folder = await accountFolder(userId, "uploads");
  const file = {
    bindingId: binding.id,
    key: `${folder}/clip.mp4`,
    name: "clip.mp4",
    bytes: source.length,
    storedAt: w.clock.now(),
    source: "generated" as const,
    sha256: await sha256Hex(source),
  };
  w.s3.seed(`${binding.bucket}/${file.key}`, source, "video/mp4");
  const { assetId, version } = index.record(file);
  expect(
    api.registerJob({
      jobId,
      command,
      binding,
      keyPrefix,
      run: { request: null, inputs: [{ input: "video", file: { assetId, version } }] },
    }),
  ).toBeNull();
  // A new version becomes current while the judge is running.
  index.record(
    { ...file, key: `${folder}/v2.mp4`, sha256: await sha256Hex("second take") },
    assetId,
  );
  const report: QaRun = {
    format: "multix.qa/v1",
    key: "f".repeat(64),
    sha256: file.sha256,
    model: "gemini-decision-2",
    preset: "cinematic",
    rubric_version: "film-v1",
    created_at: new Date(w.clock.now()).toISOString(),
    duration_s: 2,
    fps: 12,
    adaptive: false,
    ranges: [
      {
        start_s: 0,
        end_s: 2,
        score: 9,
        decision: "keep",
        defects: [],
        scores: {
          motion: { value: 9, confidence: 0.99, probabilities: { clean: 0.9, major: 0.1 } },
        },
      },
    ],
    usage: { input_tokens: 1024, output_tokens: 0, cost_usd: 0.001, requests: 1 },
  };
  const path = `${binding.bucket}/${keyPrefix}/video-qa.json`;
  const put = async (json: string) => {
    w.s3.seed(path, json, "application/json");
    const sha256 = await sha256Hex(json);
    const event: JobCompletion = {
      userId,
      jobId,
      command,
      view: {
        status: "succeeded",
        createdAt: w.clock.now(),
        finishedAt: w.clock.now(),
        result: {
          status: "succeeded",
          exitCode: 0,
          stdout: "{truncated",
          stderrTail: "",
          outputs: [],
          files: [
            {
              name: "video-qa.json",
              state: "stored",
              bytes: new TextEncoder().encode(json).byteLength,
              sha256,
            },
          ],
        },
      },
    };
    const records = completionRecords(env, event);
    const deliver = async (name = qaCompletion.name) => {
      const record = records.get(name);
      if (!record) throw new Error("Missing completion");
      await deliverCompletion(env, name, record);
    };
    return { event, records, deliver, sha256 };
  };
  return { api, assetId, report, path, put, env, s3: w.s3 };
}

it("attaches a stored report to the pinned input in D1 even if the job event arrives twice", async () => {
  const db = await analysisD1();
  const { api, assetId, report, put, s3, path } = await submitted("video judge", db);
  const { deliver, records, sha256 } = await put(JSON.stringify(report));
  expect(records.get(qaCompletion.name)).toEqual({ userId, data: { jobId, digest: sha256 } });
  await deliver();
  await deliver("library");
  await deliver();
  expect(s3.requests).toContainEqual(expect.objectContaining({ method: "GET", path }));
  expect(api.run(jobId)?.outputs).toMatchObject([{ name: "video-qa.json", state: "stored" }]);
  expect(await api.qaRuns(assetId, 1, 20)).toEqual([report]);
  expect(await api.qaRuns(assetId, 2, 20)).toEqual([]);
  expect(
    (await db.prepare("SELECT account_id, asset_id, version, run_key FROM video_qa_runs").all())
      .results,
  ).toEqual([{ account_id: userId, asset_id: assetId, version: 1, run_key: report.key }]);
}, 30_000);

it("retains a late report in trash, reveals it on restore and ignores retries after purge", async () => {
  const db = await analysisD1();
  const { api, assetId, report, put } = await submitted("video judge", db);
  const { deliver } = await put(JSON.stringify(report));
  const count = () => db.prepare("SELECT count(*) AS n FROM video_qa_runs").first("n");
  api.trashAssets([assetId], false);
  expect(api.run(jobId)?.inputs[0]?.file).toBeNull();
  await deliver("library");
  await deliver();
  expect(await count()).toBe(1);
  expect(await api.qaRuns(assetId, 1, 20)).toEqual([]);
  expect(await api.saveQa(assetId, 1, report)).toBe(false);
  api.restoreAssets([assetId]);
  expect(await api.qaRuns(assetId, 1, 20)).toEqual([report]);
  expect(await api.qaRuns(assetId, 2, 20)).toEqual([]);
  api.trashAssets([assetId], false);
  const args = { ids: [assetId], skipWait: true, active: { assetIds: [], traceIds: [] } };
  const preview = await api.purge({ ...args, plan: null });
  if (!("plan" in preview) || !preview.plan) throw new Error("Purge plan missing");
  expect(await api.purge({ ...args, plan: preview.plan })).toMatchObject({
    files: [{ state: "purged" }],
  });
  await deliver();
  expect(await count()).toBe(0);
  expect(api.get(assetId)).toBeNull();
}, 30_000);

it("refuses changed reports and mismatched source hashes, then accepts a valid retry on SQLite", async () => {
  const { api, assetId, report, put, s3, path, env } = await submitted("video defects");
  const { event, deliver } = await put(JSON.stringify(report));
  s3.seed(path, JSON.stringify({ ...report, preset: "anime" }));
  await expect(deliver()).rejects.toThrow("checksum mismatch");
  const other = await put(JSON.stringify({ ...report, sha256: "a".repeat(64) }));
  await expect(other.deliver()).rejects.toThrow("source mismatch");
  expect(await api.qaRuns(assetId, 1, 20)).toEqual([]);
  await put(JSON.stringify(report));
  await deliver();
  expect(await api.qaRuns(assetId, 1, 20)).toEqual([report]);
  expect(qaCompletion.record({ ...event, command: "video analyze" })).toBeUndefined();
  expect(
    qaCompletion.record({ ...event, view: { ...event.view, status: "failed" } }),
  ).toBeUndefined();
  expect(
    completionRecords({ ...env, MULTIX_LIBRARY_ENABLED: "false" }, event).has(qaCompletion.name),
  ).toBe(false);
});
