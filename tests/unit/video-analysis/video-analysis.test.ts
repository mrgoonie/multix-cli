import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryEntry } from "../../../src/agent/history-store.js";
import { run } from "../../../src/agent/run-state.js";
import { registerVideoCommands } from "../../../src/commands/video/index.js";
import { _resetGeminiKeyCooldowns } from "../../../src/providers/gemini/key-pool.js";
import { parseAnalysis, usableSegments } from "../../../src/video-analysis/analysis-document.js";
import { analyzeAfterRun } from "../../../src/video-analysis/analyze-after-run.js";
import { readSidecar } from "../../../src/video-analysis/analyze-file.js";
import { generationFromHistory } from "../../../src/video-analysis/generation-from-history.js";

const ANSWER = {
  summary: "A door",
  segments: [
    {
      start_s: 2,
      end_s: 4,
      description: "He slides down",
      tags: ["Slide"],
      verdict: "fail",
      issues: [{ type: "teleport", note: "drops in two frames" }],
    },
    { start_s: 0, end_s: 2, description: "Cửa đóng sầm", tags: [], verdict: "pass", issues: [] },
  ],
};

const originalFetch = globalThis.fetch;
const env = { ...process.env };
let dir: string;
// biome-ignore lint/suspicious/noExplicitAny: the JSON that was sent, read as data
let requests: Array<{ url: string; body: any }>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-video-"));
  process.env.GEMINI_API_KEY = "test-key";
  process.env.MULTIX_HISTORY_FILE = path.join(dir, "history.jsonl");
  _resetGeminiKeyCooldowns();
  run.json = true;
  requests = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify(ANSWER) }] } }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 5 },
    });
  }) as typeof fetch;
});
afterEach(() => {
  process.env = { ...env };
  globalThis.fetch = originalFetch;
  run.json = false;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

// biome-ignore lint/suspicious/noExplicitAny: the JSON a command printed
async function cli(...args: string[]): Promise<any> {
  const program = new Command();
  registerVideoCommands(program);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await program.parseAsync(["node", "multix", "video", ...args]);
    return JSON.parse(String(log.mock.calls.at(-1)?.[0]));
  } finally {
    log.mockRestore();
  }
}

const video = (name = "clip.mp4") => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, "MOVIE");
  return file;
};

const entry = (command: string, output: string): HistoryEntry =>
  ({
    v: 1,
    id: "h_1",
    ts: new Date().toISOString(),
    cwd: dir,
    command,
    provider: "byteplus",
    model_resolved: "seedance-2.0",
    argv: ["byteplus", "video", "--prompt", "A door", "--duration=5", "--output", output],
    ok: true,
    outputs: [{ path: output, bytes: 5 }],
  }) as HistoryEntry;

describe("video analyze", () => {
  it("sends the video with its frame rate and prompt and writes ordered ranges beside it", async () => {
    const file = video();
    const answer = await cli("analyze", file, "--prompt", "A door", "--gen-provider", "kling");
    expect(requests[0]?.url).toContain("/models/gemini-helium:generateContent");
    const [part, text] = requests[0]?.body.contents[0].parts ?? [];
    expect(part.videoMetadata).toEqual({ fps: 12 });
    expect(text.text).toContain("<prompt>\nA door\n</prompt>");
    const { analysis, video: named } = readSidecar(`${file}.analysis.json`);
    expect(named).toBe(file);
    expect(analysis.segments.map((s) => s.start_s)).toEqual([0, 2]);
    expect(analysis.segments[1]).toMatchObject({ tags: ["slide"], issues: [{ type: "other" }] });
    expect(analysis.generation).toMatchObject({ provider: "kling", prompt: "A door" });
    expect(analysis.analyzer).toMatchObject({ input_tokens: 100, output_tokens: 25 });
    expect(answer.videos[0].ref).toBeNull();
  });

  it("refuses before any request when a file is not a video", async () => {
    const still = path.join(dir, "still.png");
    fs.writeFileSync(still, "PIXELS");
    await expect(cli("analyze", video(), still)).rejects.toThrow("Not a video file");
    expect(requests).toEqual([]);
  });

  it("takes prompt and settings of a multix video from the run history", () => {
    const file = video();
    expect(generationFromHistory(file, undefined, [entry("byteplus video", "clip.mp4")])).toEqual({
      provider: "byteplus",
      model: "seedance-2.0",
      prompt: "A door",
      params: { command: "byteplus video", duration: "5" },
      job_id: null,
    });
  });

  it("finds ranges in a folder without accents and without sending anything", async () => {
    await cli("analyze", video());
    requests = [];
    const found = await cli("search", "cua", "--local", dir, "--verdict", "pass,minor");
    expect(found.segments).toMatchObject([{ start_s: 0, end_s: 2, verdict: "pass" }]);
    expect((await cli("search", "--local", dir, "--min-seconds", "3")).total).toBe(0);
    expect(requests).toEqual([]);
  });

  it("analyzes the videos of a run only when that was turned on", async () => {
    const file = video();
    fs.writeFileSync(
      process.env.MULTIX_HISTORY_FILE as string,
      `${JSON.stringify(entry("byteplus video", "clip.mp4"))}\n`,
    );
    const after = { warn: () => {}, note: () => {} };
    await analyzeAfterRun("h_1", after);
    expect(requests).toEqual([]);
    process.env.MULTIX_ANALYZE_VIDEOS = "1";
    await analyzeAfterRun("h_1", after);
    await analyzeAfterRun("h_1", after);
    expect(requests).toHaveLength(1);
    expect(fs.existsSync(`${file}.analysis.json`)).toBe(true);
  });

  it("keeps the good ranges of an answer that has a bad one", () => {
    const segments = [...ANSWER.segments, { start_s: 3, end_s: 3, verdict: "pass" }];
    expect(usableSegments(segments)).toHaveLength(2);
    expect(usableSegments([{ start_s: 0, end_s: 1, verdict: "great" }])).toMatchObject([
      { verdict: "minor" },
    ]);
  });

  it("finds the prompt of a positional argument and of the run that sent a downloaded job", () => {
    const sent = {
      ...entry("fal video", "none"),
      id: "h_0",
      argv: ["fal", "video", "A door"],
      positional_prompt: "A door",
      outputs: [],
      job: { provider: "fal", id: "job-1", attempt: 1 },
    } as HistoryEntry;
    const download = {
      ...entry("fal status", "clip.mp4"),
      argv: ["fal", "status", "job-1", "--download"],
      job: { provider: "fal", id: "job-1", attempt: 1 },
    } as HistoryEntry;
    expect(generationFromHistory(video(), undefined, [sent, download])?.prompt).toBe("A door");
  });

  it("does not take the prompt of a run whose file was written over", () => {
    const made = entry("byteplus video", "clip.mp4");
    made.outputs = [{ path: "clip.mp4", bytes: 5, sha256: "a".repeat(64) }];
    expect(generationFromHistory(video(), "b".repeat(64), [made])).toBeNull();
  });

  it("refuses an analysis whose ranges make no sense", () => {
    const analyzer = { model: "m" };
    const bad = [{ ...ANSWER.segments[0], start_s: 3, end_s: 3 }];
    expect(() => parseAnalysis({ segments: bad, analyzer })).toThrow("end after it starts");
    expect(() => parseAnalysis({ segments: [], analyzer })).toThrow("no segments");
  });
});
