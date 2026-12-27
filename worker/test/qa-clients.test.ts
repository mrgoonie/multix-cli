/** One persisted QA history, accessed via API keys and fresh MCP sessions. */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { run as cliRun } from "../../src/agent/run-state.js";
import { registerVideoCommands } from "../../src/commands/video/index.js";
import { heliumCostUsd } from "../../src/video-qa/helium-price.js";
import type { QaRun } from "../../src/video-qa/types.js";
import { accountFolder, sha256Hex, storageBindingOf } from "../src/library/storage-binding.js";
import { analysisD1 } from "./analysis-d1.js";
import { SETTINGS } from "./library-helpers.js";
import { BOTH, READ, librarySetup } from "./library-rest.js";
import { send } from "./library-runs.js";
import { authorizeAndGetToken, mcpCall, registerClient } from "./oauth-harness.js";

const server = "https://multix.example";
type Account = Awaited<ReturnType<typeof librarySetup>>["a"];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  cliRun.json = false;
});

async function clients(a: Account) {
  const token = await authorizeAndGetToken(a.browser, await registerClient(a.browser));
  const mcp = async (args: object) => {
    const response = await mcpCall(a.browser, token, "tools/call", {
      name: "multix_video_qa",
      arguments: args,
    });
    const { result, error } = (await response.json()) as {
      result?: { isError?: boolean; structuredContent?: unknown };
      error?: unknown;
    };
    expect(error).toBeUndefined();
    expect(result?.isError, JSON.stringify(result?.structuredContent)).toBeFalsy();
    return result?.structuredContent;
  };
  vi.stubEnv("MULTIX_REMOTE_URL", server);
  vi.stubEnv("MULTIX_API_KEY", await a.key(BOTH));
  vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith(server)) throw new Error("Unexpected external request");
    return a.browser.request(url.slice(server.length), init as never);
  });
  const cli = async (...args: string[]) => {
    cliRun.json = true;
    const program = new Command().exitOverride();
    registerVideoCommands(program);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await program.parseAsync(["node", "multix", "video", ...args]);
      return JSON.parse(String(log.mock.calls.at(-1)?.[0]));
    } finally {
      log.mockRestore();
    }
  };
  return { mcp, cli };
}

async function setup() {
  const db = await analysisD1();
  const w = await librarySetup({}, { analysisDb: db });
  const { a } = w;
  await a.connect(SETTINGS);
  const { index } = w.core(a.userId);
  const binding = await storageBindingOf(SETTINGS);
  index.saveBinding(binding);
  const folder = await accountFolder(a.userId, "multix");
  const add = async (name: string, previous?: string, backfill = false) => {
    const key = `${folder}/${name}`;
    w.s3.seed(`${SETTINGS.bucket}/${key}`, name);
    const sha256 = await sha256Hex(name);
    const { assetId: id, version } = index.record(
      {
        key,
        name,
        source: "uploaded",
        bytes: name.length,
        storedAt: w.clock.now(),
        bindingId: binding.id,
        project: "film",
        ...(backfill ? {} : { sha256 }),
      },
      previous,
    );
    const report: QaRun = {
      format: "multix.qa/v1",
      model: "gemini-decision-2",
      key: await sha256Hex(`qa-${name}`),
      sha256,
      preset: "cinematic",
      rubric_version: "film-v1",
      created_at: new Date(w.clock.now()).toISOString(),
      duration_s: 4,
      fps: 12,
      adaptive: true,
      action: "Open door",
      ranges: [
        {
          start_s: 0,
          end_s: 1,
          decision: "reject",
          score: 2,
          verified: true,
          scores: {
            action: { value: 9, confidence: 0.95 },
            motion: { value: 2, confidence: 0.95, probabilities: { major: 0.8, clean: 0.2 } },
          },
          defects: [{ start_s: 0, end_s: 1, type: "motion", severity: "major", probability: 0.8 }],
        },
        {
          start_s: 1,
          end_s: 3,
          decision: "keep",
          score: 9,
          verified: true,
          defects: [],
          scores: { action: { value: 9, confidence: 0.95 } },
          sample_times_s: [1.25, 2.25],
        },
        {
          start_s: 3,
          end_s: 4,
          decision: "keep",
          score: 8,
          verified: false,
          defects: [],
          scores: { action: { value: 0, confidence: 0.9 } },
        },
      ],
      usage: { input_tokens: 256, output_tokens: 0, cost_usd: 0.001, requests: 2 },
    };
    return {
      id,
      report,
      version,
      ref: `multix://media/${id}@${version}`,
      path: `/library/assets/${id}/qa`,
    };
  };
  return { ...w, add, db };
}

function withFrameEvidence(run: QaRun): QaRun {
  const usage = {
    ...run.usage,
    requests: run.usage.requests + run.ranges.length,
    input_tokens: 10000,
  };
  const helium = { input_tokens: 1024, output_tokens: 128, cost_usd: heliumCostUsd(1024, 128) };
  return {
    ...run,
    usage,
    hybrid: {
      audio: "present",
      frame_questions: ["door"],
      missing_frames: 0,
      helium: { model: "gemini-helium", ...helium },
      total_cost_usd: usage.cost_usd + helium.cost_usd,
    },
    ranges: run.ranges.map((range) => ({
      ...range,
      scores: {
        ...range.scores,
        door: { value: 8, confidence: 0.85, probabilities: { open: 0.8, shut: 0.2 } },
      },
      frame: {
        time_s: (range.start_s + range.end_s) / 2,
        labels: { door: "open" },
        helium: { summary: "The door is ajar.", answers: { door: "open" } },
      },
    })),
  };
}

it("preserves hybrid evidence and model usage across CLI, REST, MCP and versioned D1 history", async () => {
  const { a, add, account, core, open, db } = await setup();
  const { id, path, ref, report: base } = await add("first.mp4");
  const report = withFrameEvidence(base);
  const second = await add("second.mp4", id);
  const dir = mkdtempSync(join(tmpdir(), "multix-qa-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const sidecar = join(dir, "video-qa.json");
  writeFileSync(sidecar, JSON.stringify(report));
  const saved = { id, version: 1, key: report.key };
  const first = await clients(a);
  expect(await first.cli("qa-save", sidecar, "--id", id, "--version", "1")).toEqual(saved);
  expect((await a.call(path)).body.runs).toEqual([]);
  open(a.userId, core(a.userId).index.sql);
  const otherSession = await account({ id: 1, login: "octocat" });
  const { mcp, cli } = await clients(otherSession);
  const history = await otherSession.call(`${path}?version=1&key=${report.key}&detail=full`);
  expect(history).toEqual({ status: 200, body: { id, version: 1, ref, runs: [report] } });
  expect(await mcp({ op: "history", id, version: 1, key: report.key, detail: "full" })).toEqual(
    history.body,
  );
  expect(
    await cli("qa-history", ref, "--key", report.key, "--limit", "1", "--detail", "full"),
  ).toEqual(history.body);
  expect(await mcp({ op: "save", id, version: 1, report })).toEqual(saved);
  expect(await a.call(`${path}?version=1`, send("PUT", report))).toEqual({
    status: 200,
    body: saved,
  });
  expect((await a.call(path, send("PUT", second.report))).body).toEqual({
    id,
    version: 2,
    key: second.report.key,
  });
  const rows = await db
    .prepare("SELECT account_id, asset_id, version, run_json FROM video_qa_runs ORDER BY version")
    .all();
  expect(
    rows.results.map(({ run_json, ...row }) => ({ ...row, run: JSON.parse(String(run_json)) })),
  ).toEqual([
    { account_id: a.userId, asset_id: id, version: 1, run: report },
    { account_id: a.userId, asset_id: id, version: 2, run: second.report },
  ]);
  const compact = (await a.call(path)).body;
  expect(compact.runs[0].ranges[0]).not.toHaveProperty("scores");
  expect(await mcp({ op: "history", id })).toEqual(compact);
}, 30_000);

it("returns the same verified intervals, cutting handles, planner exclusions and ranking on all clients", async () => {
  const { a, add } = await setup();
  const file = await add("door.mp4");
  const { id, report, ref, path } = file;
  const { mcp, cli } = await clients(a);
  expect((await a.call(path, send("PUT", report))).status).toBe(200);
  const search =
    "/library/video-qa?op=search&action=open+door&planner=true&handle_frames=3&min_seconds=1.5&top=1&preset=cinematic&project=film";
  const rest = (await a.call(search)).body;
  expect(rest).toMatchObject({
    matched: 1,
    next_cursor: null,
    segments: [{ ref, key: report.key, verified: true, start_s: 1.25, end_s: 2.75, seconds: 1.5 }],
    takes: [
      {
        id: ref,
        clip: ref,
        fps: 12,
        duration: 4,
        defects: expect.arrayContaining([
          { t0: 0, t1: 1, severity: "major", kind: "motion" },
          { t0: 3, t1: 4, severity: "major", kind: "unverified" },
        ]),
      },
    ],
  });
  expect(
    await mcp({
      op: "search",
      query: "open door",
      planner: true,
      handle_frames: 3,
      min_seconds: 1.5,
      top: 1,
      preset: "cinematic",
      project: "film",
    }),
  ).toEqual(rest);
  expect(
    await cli(
      "search",
      "--verified",
      "--action",
      "open door",
      "--planner",
      "--handle-frames",
      "3",
      "--min-seconds",
      "1.5",
      "--top",
      "1",
      "--preset",
      "cinematic",
      "--project",
      "film",
    ),
  ).toEqual(rest);
  expect((await a.call("/library/video-qa?op=search&action=close+door")).body.segments).toEqual([]);
  for (const op of ["salvage", "rank"]) {
    const result = (await a.call(`/library/video-qa?op=${op}&id=${id}`)).body;
    expect(result.segments).toHaveLength(op === "rank" ? 1 : 2);
    expect(result.segments[0]).toMatchObject({ ref, key: report.key, decision: "keep" });
    expect(await mcp({ op, id })).toEqual(result);
    expect(await cli(op, id)).toEqual(result);
  }
}, 30_000);

it("recovers a failed D1 write on CLI read and ranks two assets using only their latest runs", async () => {
  const { a, add, db, clock } = await setup();
  const { cli } = await clients(a);
  const first = await add("first.mp4");
  await db.prepare("ALTER TABLE video_qa_runs RENAME TO unavailable").run();
  const failure = await a.call(first.path, send("PUT", first.report));
  expect(failure).toMatchObject({ status: 503, body: { error: { code: "unavailable" } } });
  expect(JSON.stringify(failure.body)).not.toContain("video_qa_runs");
  await db.prepare("ALTER TABLE unavailable RENAME TO video_qa_runs").run();
  expect((await cli("qa-history", first.id, "--detail", "full")).runs).toEqual([first.report]);

  clock.advance(500);
  const better = await add("better.mp4");
  expect((await a.call(better.path, send("PUT", better.report))).status).toBe(200);
  clock.advance(500);
  const revision = {
    ...first.report,
    key: await sha256Hex("updated report"),
    created_at: new Date(clock.now()).toISOString(),
    ranges: first.report.ranges.map((r) => ({ ...r, score: 7 })),
  };
  expect((await a.call(first.path, send("PUT", revision))).status).toBe(200);
  const ranked = await cli("rank", "--project", "film");
  expect(ranked).toMatchObject({
    matched: 2,
    segments: [
      { ref: better.ref, score: 9 },
      { ref: first.ref, score: 7, key: revision.key },
    ],
  });
  expect((await a.call("/library/video-qa?op=rank&project=film")).body).toEqual(ranked);
  const firstPage = await cli("rank", "--limit", "1");
  expect(firstPage).toMatchObject({ segments: [{ ref: first.ref }], next_cursor: "1" });
  expect(await cli("rank", "--limit", "1", "--cursor", firstPage.next_cursor)).toMatchObject({
    segments: [{ ref: better.ref }],
    next_cursor: null,
  });
  expect(await db.prepare("SELECT count(*) AS n FROM video_qa_runs").first("n")).toBe(3);
}, 30_000);

it("checks scopes, account boundaries and input identity before accepting a QA report", async () => {
  const { a, add, account, db } = await setup();
  const { path, report } = await add("door.mp4");
  const unknown = await add("backfill.mp4", undefined, true);
  expect((await a.call(unknown.path, send("PUT", unknown.report))).status).toBe(400);
  const reader = await a.key(READ);
  const unrelated = await a.key(["account"]);
  const put = send("PUT", report);
  expect((await a.call(path, put, reader)).status).toBe(403);
  expect((await a.call(path, {}, unrelated)).status).toBe(403);
  expect((await a.call("/library/video-qa", {}, unrelated)).status).toBe(403);
  expect((await a.call(path, send("PUT", { ...report, sha256: "a".repeat(64) }))).status).toBe(400);
  expect((await a.call(path, send("PUT", { ...report, url: "https://example.com" }))).status).toBe(
    400,
  );
  expect((await a.call("/library/video-qa?op=search")).status).toBe(400);
  expect((await a.call(path, put)).status).toBe(200);
  expect((await a.call(path, {}, reader)).status).toBe(200);
  const other = await account({ id: 2, login: "hubot" });
  await other.connect(SETTINGS);
  expect((await other.call(path)).status).toBe(404);
  expect((await other.call(path, put)).status).toBe(404);
  expect((await other.call("/library/video-qa?op=rank")).body.segments).toEqual([]);
  expect(await db.prepare("SELECT count(*) AS n FROM video_qa_runs").first("n")).toBe(1);
}, 30_000);
