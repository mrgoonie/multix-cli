/**
 * `multix vieneu tts|job status|voices list` through commander with global
 * fetch stubbed (no network, no paid call): option validation before any
 * request, the saved and verified file, pcm sample-rate metadata, SSE
 * streaming that keeps only complete audio, async jobs (cache hit, wait,
 * resume) with the signed audio URL never printed, and that neither the text
 * nor the key reaches the output.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run as runState } from "../../../../src/agent/run-state.js";
import { _resetOutputDir } from "../../../../src/core/output-dir.js";
import { registerVieneuCommands } from "../../../../src/providers/vieneu/commands/index.js";

const KEY = "vn_test_SECRET_KEY_VALUE";
const TEXT = "Một câu riêng tư không ai được ghi log, đọc bằng giọng Ngọc Lan.";
const SIGNED = "https://cdn.vieneu.example/audio/job-1.wav?X-Amz-Signature=SIGNED_SECRET";

function wav(rate = 48000): Uint8Array {
  const buf = new Uint8Array(44 + 96);
  const view = new DataView(buf.buffer);
  buf.set([...new TextEncoder().encode("RIFF")], 0);
  view.setUint32(4, buf.byteLength - 8, true);
  buf.set([...new TextEncoder().encode("WAVEfmt ")], 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  buf.set([...new TextEncoder().encode("data")], 36);
  view.setUint32(40, 96, true);
  return buf;
}
const MP3 = (() => {
  const buf = new Uint8Array(10 * 417);
  for (let f = 0; f < 10; f++) buf.set([0xff, 0xfb, 0x90, 0x64], f * 417);
  return buf;
})();

interface Call {
  method: string;
  url: string;
  headers: Headers;
  body?: Record<string, unknown>;
}

let tmp: string;
let output: string[];
let stdout: string[];
let calls: Call[];

function stubFetch(respond: (url: string, call: Call) => Response) {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const call: Call = {
      method: init?.method ?? "GET",
      url,
      headers: new Headers(init?.headers),
      ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}),
    };
    calls.push(call);
    return respond(url, call);
  });
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-vieneu-"));
  vi.stubEnv("MULTIX_OUTPUT_DIR", path.join(tmp, "out"));
  vi.stubEnv("VIENEU_API_KEY", KEY);
  vi.stubEnv("VIENEU_CLOUD_BASE_URL", "");
  vi.stubEnv("MULTIX_MAX_DOWNLOAD_MB", "");
  vi.stubEnv("NO_COLOR", "1");
  _resetOutputDir();
  output = [];
  stdout = [];
  calls = [];
  const capture = (...args: unknown[]) => {
    output.push(args.map(String).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    capture(...args);
    stdout.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  vi.spyOn(console, "debug").mockImplementation(capture);
  vi.spyOn(console, "info").mockImplementation(capture);
});

afterEach(() => {
  runState.json = false;
  runState.requestModel = undefined;
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  _resetOutputDir();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function run(...args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeErr: (s) => output.push(s), writeOut: (s) => output.push(s) });
  registerVieneuCommands(program);
  await program.parseAsync(["node", "multix", "vieneu", ...args]);
}

const allText = () => output.join("\n");
const jsonResult = () => JSON.parse(stdout.find((l) => l.startsWith("{")) ?? "{}");
const outFiles = () => fs.readdirSync(path.join(tmp, "out"));

describe("vieneu tts (sync)", () => {
  it.each([
    ["pcm", [0x7b, 0x00, 0x01, 0x00]],
    ["pcm", [0x20, 0x3c, 0x9a, 0xff]],
    ["ulaw", [0x5b, 0xff, 0xfe, 0x7e]],
  ])("accepts raw %s that starts with a text-like byte %j", async (format, bytes) => {
    stubFetch(
      () =>
        new Response(new Uint8Array(bytes), {
          headers: { "content-type": "application/octet-stream" },
        }),
    );
    runState.json = true;
    await run("tts", "--text", TEXT, "--format", format);
    expect(jsonResult()).toMatchObject({ format, bytes: 4 });
  });

  it("still refuses an error page sent as raw audio", async () => {
    const page = `{"message":"${"lỗi máy chủ ".repeat(40)}"}`;
    stubFetch(
      () => new Response(page, { headers: { "content-type": "application/octet-stream" } }),
    );
    await expect(run("tts", "--text", TEXT, "--format", "ulaw")).rejects.toThrow(/like text/);
  });

  it("posts once to /audio/speech, verifies the mp3 and copies it to --output", async () => {
    stubFetch(
      () =>
        new Response(MP3, { headers: { "content-type": "audio/mpeg", "x-tokens-charged": "130" } }),
    );
    runState.json = true;
    const dest = path.join(tmp, "speech.mp3");
    await run("tts", "--text", TEXT, "--voice", "Ngọc Lan", "--output", dest, "-v");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.vieneu.io/api/v1/audio/speech");
    expect(calls[0]?.body).toEqual({
      input: TEXT,
      voice: "Ngọc Lan",
      response_format: "mp3",
      engine: "v4",
    });
    const result = jsonResult();
    expect(result).toMatchObject({
      provider: "vieneu",
      mode: "cloud",
      engine: "v4",
      format: "mp3",
      bytes: MP3.byteLength,
      tokens_charged: 130,
      output: dest,
    });
    expect(fs.readFileSync(dest)).toEqual(Buffer.from(MP3));
    expect(allText()).not.toContain(TEXT);
    expect(allText()).not.toContain(KEY);
  });

  it("keeps the pcm sample rate from X-Sample-Rate and computes the duration", async () => {
    stubFetch(
      () =>
        new Response(new Uint8Array(48000), {
          headers: { "content-type": "application/octet-stream", "x-sample-rate": "24000" },
        }),
    );
    runState.json = true;
    await run("tts", "--text", TEXT, "--format", "pcm");
    expect(jsonResult()).toMatchObject({
      format: "pcm",
      sample_rate_hz: 24000,
      encoding: "s16le mono, no header",
      duration_s: 1,
    });
  });

  it("fails when a 200 body is not the requested format, keeping it for inspection", async () => {
    stubFetch(() => new Response(MP3, { headers: { "content-type": "audio/mpeg" } }));
    await expect(run("tts", "--text", TEXT, "--format", "wav")).rejects.toThrow(
      /not wav audio.*saved for inspection/,
    );
  });

  it("validates before sending anything", async () => {
    stubFetch(() => {
      throw new Error("no request expected");
    });
    const bad: Array<[string[], RegExp]> = [
      [["--text", TEXT, "--mode", "self-hosted"], /--mode must be cloud/],
      [["--text", TEXT, "--engine", "v3"], /retired/],
      [["--text", TEXT, "--format", "aac"], /--format must be one of/],
      [["--text", TEXT, "--format", "opus", "--sample-rate", "24000"], /48000/],
      [["--text", TEXT, "--format", "wav", "--output", "a.mp3"], /\.mp3 but --format is wav/],
      [["--text", TEXT, "--stream", "--format", "mp3"], /--stream needs --format pcm or ulaw/],
      [["--text", TEXT, "--async", "--format", "mp3"], /no format or sample-rate choice/],
      [["--text", TEXT, "--wait"], /--wait goes with --async/],
      [["--text", TEXT, "--speed", "5"], /between 0.5 and 3/],
      [["--text", TEXT, "--async", "--idempotency-key", "a b"], /printable ASCII/],
      [["--text", "x".repeat(50_001)], /at most 50000/],
    ];
    for (const [args, message] of bad) {
      await expect(run("tts", ...args)).rejects.toThrow(message);
    }
    expect(calls).toHaveLength(0);
  });

  it("warns about cue tags v4 deletes and v3 voice ids", async () => {
    stubFetch(() => new Response(MP3, { headers: { "content-type": "audio/mpeg" } }));
    await run(
      "tts",
      "--text",
      "Xin chào [cười] [0.5] [1,5] [2 giây] [sigh] [clear throat] [whisper] bạn",
      "--voice",
      "vieneu-old",
    );
    expect(allText()).toContain("[whisper]");
    expect(allText()).toContain("cannot voice: [whisper] (");
    expect(allText()).not.toMatch(/cannot voice: [^(]*\[(0\.5|sigh|2 giây)\]/);
    expect(allText()).toContain("retired v3 id");
  });

  it("needs VIENEU_API_KEY", async () => {
    vi.stubEnv("VIENEU_API_KEY", "");
    await expect(run("tts", "--text", TEXT)).rejects.toThrow(/VIENEU_API_KEY is not set/);
  });
});

describe("vieneu tts --stream", () => {
  const sse = (events: string[]) =>
    new Response(events.join(""), {
      headers: { "content-type": "text/event-stream", "x-sample-rate": "8000" },
    });
  const delta = (bytes: number[]) =>
    `data: ${JSON.stringify({ type: "speech.audio.delta", audio: btoa(String.fromCharCode(...bytes)) })}\n\n`;

  it("writes the streamed ulaw once speech.audio.done arrives", async () => {
    stubFetch(() =>
      sse([
        delta([1, 2, 3]),
        ": keep-alive\n\n",
        delta([4]),
        'data: {"type":"speech.audio.done"}\n\n',
      ]),
    );
    runState.json = true;
    await run("tts", "--text", TEXT, "--stream", "--format", "ulaw");
    expect(calls[0]?.body).toMatchObject({ response_format: "ulaw", stream_format: "sse" });
    const result = jsonResult();
    expect(result).toMatchObject({ completion_proven: true, bytes: 4, sample_rate_hz: 8000 });
    expect([...fs.readFileSync(result.path)]).toEqual([1, 2, 3, 4]);
    expect(outFiles().some((f) => f.endsWith(".part"))).toBe(false);
  });

  it("deletes the partial file when the stream ends early", async () => {
    stubFetch(() => sse([delta([1, 2, 3, 4])]));
    await expect(run("tts", "--text", TEXT, "--stream")).rejects.toThrow(
      /without speech.audio.done/,
    );
    expect(outFiles()).toEqual([]);
  });
});

describe("vieneu tts --async and job status", () => {
  it("downloads a cache hit at once without polling or printing the signed URL", async () => {
    stubFetch((url) =>
      url.startsWith("https://api.vieneu.io")
        ? json({ jobId: "job-1", status: "completed", audioUrl: SIGNED, duration: 1.5 }, 201)
        : new Response(wav(), { headers: { "content-type": "audio/wav" } }),
    );
    runState.json = true;
    await run("tts", "--text", TEXT, "--async", "--wait", "--idempotency-key", "key-12345678");
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe("https://api.vieneu.io/api/v1/tts");
    expect(calls[0]?.headers.get("idempotency-key")).toBe("key-12345678");
    expect(calls[0]?.body).toEqual({ text: TEXT, engine: "v4" });
    // The signed URL carries no API key.
    expect(calls[1]?.headers.get("authorization")).toBeNull();
    const result = jsonResult();
    expect(result).toMatchObject({
      job_id: "job-1",
      job_status: "completed",
      format: "wav",
      sample_rate_hz: 48000,
      duration_s: 1.5,
      idempotency_key: "key-12345678",
      resume: null,
    });
    expect(fs.existsSync(result.path)).toBe(true);
    expect(allText()).not.toContain("SIGNED_SECRET");
  });

  it("saves --output under the extension of the audio the job returned", async () => {
    stubFetch((url) =>
      url.startsWith("https://api.vieneu.io")
        ? json({ jobId: "job-6", status: "completed", audioUrl: SIGNED }, 201)
        : new Response(MP3, { headers: { "content-type": "audio/mpeg" } }),
    );
    runState.json = true;
    await run("tts", "--text", TEXT, "--async", "--output", path.join(tmp, "article.wav"));
    const result = jsonResult();
    expect(result.format).toBe("mp3");
    expect(result.output).toBe(path.join(tmp, "article.mp3"));
    expect(fs.existsSync(path.join(tmp, "article.wav"))).toBe(false);
    expect(result.warnings.join(" ")).toContain("article.mp3");
  });

  it("does not double the dot when --output ends with one", async () => {
    stubFetch((url) =>
      url.startsWith("https://api.vieneu.io")
        ? json({ jobId: "job-7", status: "completed", audioUrl: SIGNED }, 201)
        : new Response(MP3, { headers: { "content-type": "audio/mpeg" } }),
    );
    runState.json = true;
    await run("tts", "--text", TEXT, "--async", "--output", path.join(tmp, "article."));
    expect(jsonResult().output).toBe(path.join(tmp, "article.mp3"));
  });

  it("returns the job id and a resume command when not waiting", async () => {
    stubFetch(() => json({ jobId: "job-2", status: "queued" }, 201));
    runState.json = true;
    await run("tts", "--text", TEXT, "--async", "--voice", "clone_abc");
    expect(calls[0]?.body).toMatchObject({ voiceId: "clone_abc" });
    expect(calls[0]?.headers.get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
    expect(jsonResult()).toMatchObject({
      job_id: "job-2",
      job_status: "queued",
      path: null,
      resume: "multix vieneu job status job-2 --wait",
    });
  });

  it("resumes a job in a later run and polls until it completes", async () => {
    let polls = 0;
    stubFetch((url) => {
      if (url.includes("/tts/job-3")) {
        polls++;
        return json(
          polls < 2
            ? { jobId: "job-3", status: "processing" }
            : { jobId: "job-3", status: "completed", audioUrl: SIGNED },
        );
      }
      return new Response(wav(), { headers: { "content-type": "audio/wav" } });
    });
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 1000 });
    try {
      runState.json = true;
      const dest = path.join(tmp, "book.wav");
      await run("job", "status", "job-3", "--wait", "--output", dest);
      expect(polls).toBe(2);
      expect(jsonResult().jobs[0]).toMatchObject({
        job_id: "job-3",
        status: "completed",
        output: dest,
      });
      expect(fs.existsSync(dest)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a failed job as a failure", async () => {
    stubFetch(() => json({ jobId: "job-4", status: "failed", error: "Generation failed" }));
    await expect(run("job", "status", "job-4")).rejects.toThrow(/job-4 failed: Generation failed/);
  });

  it("polls several jobs in one batch and flags missing ids", async () => {
    stubFetch(() => json({ jobs: [{ jobId: "a", status: "queued" }], missing: ["b"] }));
    runState.json = true;
    await run("job", "status", "a", "b");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.vieneu.io/api/v1/tts?ids=a,b");
    expect(jsonResult()).toMatchObject({
      missing: ["b"],
      jobs: [{ job_id: "a", status: "queued" }],
    });
    expect(process.exitCode).toBe(1);
  });
});

describe("vieneu voices list", () => {
  it("filters the v4 catalogue by kind and accent-insensitive search", async () => {
    stubFetch(() =>
      json({
        voices: [
          { id: "ngoc-lan", name: "Ngọc Lan", engine: "v4", kind: "catalog", region: "south" },
          { id: "clone_x", name: "Giọng tôi", engine: "v4", kind: "cloned" },
        ],
      }),
    );
    runState.json = true;
    await run("voices", "list", "--search", "ngoc lan", "--kind", "catalog");
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(jsonResult()).toMatchObject({ count: 1, voices: [{ id: "ngoc-lan" }] });
  });
});
