/**
 * Lyria music over the Interactions API: request body, response parsing, and
 * the generator end to end with an injected fetch (no network). Covers that
 * an ambiguous failure is never re-sent and that a rate limit rotates keys.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../../../../src/agent/run-state.js";
import { PollTimeoutError } from "../../../../src/core/async-poll.js";
import { classifyError } from "../../../../src/core/error-classify.js";
import {
  HttpError,
  ProviderError,
  ProviderJobFailedError,
  ValidationError,
} from "../../../../src/core/errors.js";
import { _resetOutputDir } from "../../../../src/core/output-dir.js";
import {
  readLyricsFile,
  registerGeminiGenerateMusicCommand,
} from "../../../../src/providers/gemini/commands/generate-music.js";
import { generateGeminiMusic } from "../../../../src/providers/gemini/generators/music.js";
import { _resetGeminiKeyCooldowns } from "../../../../src/providers/gemini/key-pool.js";
import {
  buildLyriaInteractionBody,
  parseLyriaInteraction,
  validateLyriaRequest,
} from "../../../../src/providers/gemini/lyria.js";

const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 1)]);
const WAV = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.alloc(4),
  Buffer.from("WAVE"),
  Buffer.alloc(64),
]);

function completed(audio: Buffer, text?: string, mime = "audio/mpeg") {
  return {
    id: "v1_abc",
    status: "completed",
    steps: [
      { type: "user_input", content: [{ type: "text", text: "prompt" }] },
      {
        type: "model_output",
        content: [
          ...(text ? [{ type: "text", text }] : []),
          { type: "audio", mime_type: mime, data: audio.toString("base64") },
        ],
      },
    ],
  };
}

describe("buildLyriaInteractionBody", () => {
  it("sends a plain string input and no response_format for the default MP3", () => {
    expect(
      buildLyriaInteractionBody({ model: "lyria-3-clip-preview", prompt: " lo-fi beat " }),
    ).toEqual({
      model: "lyria-3-clip-preview",
      input: "lo-fi beat",
      store: true,
      background: true,
    });
  });

  it("appends lyrics to the prompt and asks for WAV only when requested", () => {
    const body = buildLyriaInteractionBody({
      model: "lyria-3.5",
      prompt: "pop ballad",
      lyrics: "[Verse]\nhello\n",
      outputFormat: "wav",
    });
    expect(body).toEqual({
      model: "lyria-3.5",
      input: "pop ballad\n\nUse the following lyrics:\n[Verse]\nhello",
      response_format: { type: "audio", mime_type: "audio/wav" },
      store: true,
      background: true,
    });
  });

  it("sends images as content parts after the text", () => {
    const body = buildLyriaInteractionBody({
      model: "lyria-3-clip-preview",
      prompt: "match this mood",
      images: [{ mimeType: "image/png", data: "AAAA" }],
    });
    expect(body.input).toEqual([
      { type: "text", text: "match this mood" },
      { type: "image", mime_type: "image/png", data: "AAAA" },
    ]);
  });

  it("rejects what the model does not take before any request", () => {
    expect(() => validateLyriaRequest({ model: "lyria-2", prompt: "x" })).toThrow(ValidationError);
    expect(() => validateLyriaRequest({ model: "lyria-3.5", prompt: "  " })).toThrow(/--prompt/);
    expect(() =>
      validateLyriaRequest({ model: "lyria-3-clip-preview", prompt: "x", outputFormat: "wav" }),
    ).toThrow(/needs lyria-3.5/);
    expect(() => validateLyriaRequest({ model: "lyria-3.5", prompt: "x", lyrics: " " })).toThrow(
      /--lyrics/,
    );
    const images = Array.from({ length: 11 }, () => ({ mimeType: "image/png", data: "A" }));
    expect(() => validateLyriaRequest({ model: "lyria-3.5", prompt: "x", images })).toThrow(
      /at most 10/,
    );
    expect(() =>
      validateLyriaRequest({
        model: "lyria-3.5",
        prompt: "x",
        images: [{ mimeType: "image/gif", data: "A" }],
      }),
    ).toThrow(/image\/gif/);
  });
});

describe("parseLyriaInteraction", () => {
  it("returns the audio, the id and the lyrics text", () => {
    const r = parseLyriaInteraction(completed(MP3, "[Verse] hello"));
    expect(r).toEqual({
      id: "v1_abc",
      audio: { mimeType: "audio/mpeg", data: MP3.toString("base64") },
      text: "[Verse] hello",
    });
  });

  it("reads the older top-level outputs", () => {
    const r = parseLyriaInteraction({
      status: "completed",
      outputs: [{ type: "audio", mimeType: "audio/wav", data: "UklGRg==" }],
    });
    expect(r.audio).toEqual({ mimeType: "audio/wav", data: "UklGRg==" });
  });

  it("reports a failed status with its error message", () => {
    expect(() =>
      parseLyriaInteraction({ status: "failed", error: { message: "blocked by safety" } }),
    ).toThrow("Lyria interaction failed: blocked by safety");
  });

  it("reports a response without audio with the model's text", () => {
    expect(() =>
      parseLyriaInteraction({
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "text", text: "I can't do that" }] }],
      }),
    ).toThrow("Lyria returned no audio: I can't do that");
    expect(() => parseLyriaInteraction([])).toThrow(ProviderError);
  });
});

describe("generateGeminiMusic", () => {
  let tmp: string;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-lyria-"));
    for (const k of Object.keys(process.env)) {
      if (k.startsWith("GEMINI_API_KEY") || k === "MULTIX_OUTPUT_DIR") {
        saved[k] = process.env[k];
        Reflect.deleteProperty(process.env, k);
      }
    }
    process.env.GEMINI_API_KEY = "music-key-0001";
    process.env.MULTIX_OUTPUT_DIR = path.join(tmp, "out");
    _resetOutputDir();
    _resetGeminiKeyCooldowns();
    run.postUsage.length = 0;
  });

  afterEach(() => {
    _resetOutputDir();
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const k of Object.keys(process.env)) {
      if (k.startsWith("GEMINI_API_KEY") || k === "MULTIX_OUTPUT_DIR") {
        Reflect.deleteProperty(process.env, k);
      }
    }
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    for (const k of Object.keys(saved)) delete saved[k];
    run.postUsage.length = 0;
  });

  function fetchReturning(...responses: (() => Response)[]) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fn = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const next = responses[Math.min(calls.length - 1, responses.length - 1)];
      return (next as () => Response)();
    }) as unknown as typeof fetch;
    return { fn, calls };
  }

  const json =
    (body: unknown, status = 200) =>
    () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });

  it("saves the MP3, the lyrics sidecar and the --output copy, and records one request", async () => {
    const { fn, calls } = fetchReturning(json(completed(MP3, "[Chorus] la la")));
    const output = path.join(tmp, "copies", "song.mp3");
    const result = await generateGeminiMusic({
      model: "lyria-3-clip-preview",
      prompt: "synthwave",
      outputFormat: "mp3",
      output,
      fetch: fn,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toMatch(/\/v1beta\/interactions$/);
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get("x-goog-api-key")).toBe("music-key-0001");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      model: "lyria-3-clip-preview",
      input: "synthwave",
      store: true,
      background: true,
    });

    expect(result.generatedAudio).toMatch(/gemini_music_.*\.mp3$/);
    expect(fs.readFileSync(result.generatedAudio)).toEqual(MP3);
    expect(fs.readFileSync(result.lyricsFile as string, "utf8")).toBe("[Chorus] la la\n");
    expect(fs.readFileSync(output)).toEqual(MP3);
    expect(result).toMatchObject({ model: "lyria-3-clip-preview", interactionId: "v1_abc" });
    expect(run.postUsage).toEqual([{ tokens: {}, metrics: { "request.count": 1 }, ids: [] }]);
  });

  it("saves under the extension the bytes really have and warns", async () => {
    const { fn } = fetchReturning(json(completed(WAV, undefined, "audio/wav")));
    const warnings: string[] = [];
    const logger = {
      info() {},
      debug() {},
      success() {},
      error() {},
      warn: (m: string) => warnings.push(m),
    };
    const result = await generateGeminiMusic({
      model: "lyria-3.5",
      prompt: "orchestral",
      outputFormat: "mp3",
      fetch: fn,
      logger: logger as never,
    });
    expect(result.generatedAudio).toMatch(/\.wav$/);
    expect(result.lyricsFile).toBeUndefined();
    expect(warnings.join("\n")).toContain("saved as wav");
  });

  it("refuses audio that is neither MP3 nor WAV", async () => {
    const { fn } = fetchReturning(json(completed(Buffer.from("OggS-not-mp3"))));
    await expect(
      generateGeminiMusic({ model: "lyria-3.5", prompt: "x", outputFormat: "mp3", fetch: fn }),
    ).rejects.toThrow(/neither MP3 nor WAV/);
    // Only the session record (the song was accepted and billed); no audio file.
    const out = path.join(tmp, "out");
    expect(fs.readdirSync(out).every((f) => f.endsWith(".json"))).toBe(true);
  });

  it("never re-sends the request after a dropped connection", async () => {
    process.env.GEMINI_API_KEY_2 = "music-key-0002";
    const { fn, calls } = fetchReturning(() => {
      throw new TypeError("fetch failed");
    });
    await expect(
      generateGeminiMusic({ model: "lyria-3.5", prompt: "x", outputFormat: "mp3", fetch: fn }),
    ).rejects.toSatisfy((e: Error) => {
      expect(e.message).toMatch(/not re-sent/);
      expect(classifyError(e)).toMatchObject({ code: "UNKNOWN_REMOTE_STATE", retryable: false });
      return true;
    });
    expect(calls).toHaveLength(1);
    expect(run.postUsage).toEqual([]);
  });

  it("treats a gateway timeout after a long generation as unknown, not retryable", async () => {
    const { fn, calls } = fetchReturning(json({ error: { message: "deadline" } }, 504));
    const err = (await generateGeminiMusic({
      model: "lyria-3.5",
      prompt: "x",
      outputFormat: "mp3",
      fetch: fn,
    }).catch((e: Error) => e)) as Error;
    expect(classifyError(err)).toMatchObject({ code: "UNKNOWN_REMOTE_STATE", retryable: false });
    expect(calls).toHaveLength(1);
  });

  it("rotates to the next key on a rate limit, where nothing was generated", async () => {
    process.env.GEMINI_API_KEY_2 = "music-key-0002";
    const { fn, calls } = fetchReturning(
      json({ error: { status: "RESOURCE_EXHAUSTED", message: "quota" } }, 429),
      json(completed(MP3)),
    );
    const result = await generateGeminiMusic({
      model: "lyria-3-clip-preview",
      prompt: "x",
      outputFormat: "mp3",
      fetch: fn,
    });
    expect(calls.map((c) => new Headers(c.init.headers).get("x-goog-api-key"))).toEqual([
      "music-key-0001",
      "music-key-0002",
    ]);
    expect(result.generatedAudio).toMatch(/\.mp3$/);
  });

  it("does not call the API when an image path is missing", async () => {
    const { fn, calls } = fetchReturning(json(completed(MP3)));
    await expect(
      generateGeminiMusic({
        model: "lyria-3.5",
        prompt: "x",
        outputFormat: "mp3",
        imagePaths: [path.join(tmp, "missing.png")],
        fetch: fn,
      }),
    ).rejects.toThrow(/Image not found/);
    expect(calls).toHaveLength(0);
  });
});

describe("generateGeminiMusic as a background interaction", () => {
  let tmp: string;
  const saved: Record<string, string | undefined> = {};
  const noSleep = async () => {};

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-lyria-bg-"));
    for (const k of Object.keys(process.env)) {
      if (k.startsWith("GEMINI_API_KEY") || k === "MULTIX_OUTPUT_DIR") {
        saved[k] = process.env[k];
        Reflect.deleteProperty(process.env, k);
      }
    }
    process.env.GEMINI_API_KEY = "music-key-0001";
    process.env.MULTIX_OUTPUT_DIR = path.join(tmp, "out");
    _resetOutputDir();
    _resetGeminiKeyCooldowns();
    run.postUsage.length = 0;
    run.inFlight = undefined;
    run.ids.length = 0;
  });

  afterEach(() => {
    _resetOutputDir();
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const k of Object.keys(process.env)) {
      if (k.startsWith("GEMINI_API_KEY") || k === "MULTIX_OUTPUT_DIR") {
        Reflect.deleteProperty(process.env, k);
      }
    }
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    for (const k of Object.keys(saved)) delete saved[k];
    run.postUsage.length = 0;
    run.inFlight = undefined;
    run.ids.length = 0;
  });

  const ID = "v1_song42";
  const pending = { id: ID, status: "in_progress", model: "lyria-3.5" };

  /** POST answers `submit`; each GET answers the next of `reads` (the last repeats). */
  function server(submit: unknown, reads: unknown[]) {
    const calls: { method: string; url: string; key: string | null }[] = [];
    let n = 0;
    const fn = (async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      calls.push({ method, url, key: new Headers(init.headers).get("x-goog-api-key") });
      const body = method === "POST" ? submit : reads[Math.min(n++, reads.length - 1)];
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    return { fn, calls };
  }

  function records(): Record<string, unknown>[] {
    const out = path.join(tmp, "out");
    return fs
      .readdirSync(out)
      .filter((f) => /^gemini_lyria_.*\.json$/.test(f))
      .map((f) => JSON.parse(fs.readFileSync(path.join(out, f), "utf8")));
  }

  it("records the id, polls the accepting key with GETs and saves the song", async () => {
    process.env.GEMINI_API_KEY_2 = "music-key-0002";
    const { fn, calls } = server(pending, [pending, { ...completed(MP3), id: ID }]);
    const result = await generateGeminiMusic({
      model: "lyria-3.5",
      prompt: "indie pop",
      outputFormat: "mp3",
      fetch: fn,
      sleep: noSleep,
    });
    expect(calls.map((c) => c.method)).toEqual(["POST", "GET", "GET"]);
    expect(calls.slice(1).every((c) => c.url.endsWith(`/v1beta/interactions/${ID}`))).toBe(true);
    expect(new Set(calls.map((c) => c.key))).toEqual(new Set(["music-key-0001"]));
    expect(fs.readFileSync(result.generatedAudio as string)).toEqual(MP3);
    expect(result).toMatchObject({ interactionId: ID, status: "completed" });
    const [record] = records();
    expect(record).toMatchObject({
      interaction_id: ID,
      key_alias: "GEMINI_API_KEY",
      status: "completed",
      output_path: result.generatedAudio,
    });
    expect(JSON.stringify(record)).not.toContain("music-key");
    expect(run.inFlight).toEqual({ id: ID, resume: `multix gemini music-status ${ID} --download` });
    expect(run.postUsage).toHaveLength(1);
  });

  it("--no-wait returns the id and the resume command after one POST", async () => {
    const { fn, calls } = server(pending, []);
    const result = await generateGeminiMusic({
      model: "lyria-3.5",
      prompt: "indie pop",
      outputFormat: "mp3",
      wait: false,
      fetch: fn,
    });
    expect(calls.map((c) => c.method)).toEqual(["POST"]);
    expect(result.generatedAudio).toBeUndefined();
    expect(result).toMatchObject({ interactionId: ID, status: "in_progress" });
    expect(records()[0]).toMatchObject({ interaction_id: ID });
    expect(run.inFlight?.resume).toBe(`multix gemini music-status ${ID} --download`);
    await expect(
      generateGeminiMusic({
        model: "lyria-3.5",
        prompt: "x",
        outputFormat: "mp3",
        wait: false,
        output: path.join(tmp, "a.mp3"),
        fetch: fn,
      }),
    ).rejects.toThrow(ValidationError);
  });

  it("a timed-out wait names music-status <id> --download and never re-submits", async () => {
    const { fn, calls } = server(pending, [pending]);
    const err = (await generateGeminiMusic({
      model: "lyria-3.5",
      prompt: "indie pop",
      outputFormat: "mp3",
      waitTimeoutMs: 1,
      fetch: fn,
      sleep: noSleep,
    }).catch((e: Error) => e)) as Error;
    expect(err).toBeInstanceOf(PollTimeoutError);
    expect(err.message).toContain(`multix gemini music-status ${ID} --download`);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(run.inFlight?.id).toBe(ID);
  });

  it("reports a failed interaction as a failed job and records the error", async () => {
    const failed = { id: ID, status: "failed", error: { message: "prohibited_content" } };
    const { fn } = server(pending, [failed]);
    const err = (await generateGeminiMusic({
      model: "lyria-3.5",
      prompt: "x",
      outputFormat: "mp3",
      fetch: fn,
      sleep: noSleep,
    }).catch((e: Error) => e)) as Error;
    expect(err).toBeInstanceOf(ProviderJobFailedError);
    expect(err.message).toContain("prohibited_content");
    expect(records()[0]).toMatchObject({ status: "failed" });
  });
});

describe("gemini music-status", () => {
  const API = "https://generativelanguage.googleapis.com/v1beta";
  const ID = "v1_song42";
  let tmp: string;
  let stdout: string[];
  let calls: { method: string; url: string }[];
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-lyria-status-"));
    stdout = [];
    calls = [];
    for (const k of Object.keys(process.env)) {
      if (k.startsWith("GEMINI_API_KEY") || k === "MULTIX_OUTPUT_DIR") {
        savedEnv[k] = process.env[k];
        Reflect.deleteProperty(process.env, k);
      }
    }
    process.env.GEMINI_API_KEY = "status-key-1";
    process.env.MULTIX_OUTPUT_DIR = path.join(tmp, "out");
    _resetOutputDir();
    _resetGeminiKeyCooldowns();
    vi.spyOn(console, "log").mockImplementation((m?: unknown) => {
      stdout.push(String(m));
    });
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    _resetOutputDir();
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const k of Object.keys(process.env)) {
      if (k.startsWith("GEMINI_API_KEY") || k === "MULTIX_OUTPUT_DIR") {
        Reflect.deleteProperty(process.env, k);
      }
    }
    for (const [k, v] of Object.entries(savedEnv)) if (v !== undefined) process.env[k] = v;
    for (const k of Object.keys(savedEnv)) delete savedEnv[k];
  });

  function stub(...reads: unknown[]) {
    let n = 0;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ method: init.method ?? "GET", url });
      if ((init.method ?? "GET") !== "GET" || url !== `${API}/interactions/${ID}`) {
        throw new Error(`unexpected ${init.method} ${url}`);
      }
      return new Response(JSON.stringify(reads[Math.min(n++, reads.length - 1)]), {
        status: 200,
      });
    });
  }

  function program(): Command {
    const root = new Command();
    root.exitOverride();
    registerGeminiGenerateMusicCommand(root);
    return root;
  }

  it("--download saves a finished song with GET requests only", async () => {
    stub({ ...completed(MP3, "[Verse] hi"), id: ID, model: "lyria-3.5" });
    const output = path.join(tmp, "copy", "song.mp3");
    await program().parseAsync(["music-status", ID, "--download", "--output", output], {
      from: "user",
    });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(stdout[0]).toMatch(/gemini_music_.*\.mp3$/);
    expect(fs.readFileSync(stdout[0] as string)).toEqual(MP3);
    expect(fs.readFileSync(output)).toEqual(MP3);
  });

  it("prints a summary without audio bytes and refuses a non-Lyria interaction", async () => {
    stub({ ...completed(MP3), id: ID, model: "lyria-3.5" });
    await program().parseAsync(["music-status", ID], { from: "user" });
    const summary = JSON.parse(stdout[0] as string);
    expect(summary).toMatchObject({ interaction_id: ID, status: "completed" });
    expect(summary.audio).toEqual({ mime_type: "audio/mpeg", bytes: MP3.length });
    expect(stdout[0]).not.toContain(MP3.toString("base64"));

    stub({ id: ID, status: "completed", model: "gemini-omni-1.1-flash" });
    await expect(program().parseAsync(["music-status", ID], { from: "user" })).rejects.toThrow(
      /not Lyria music/,
    );
  });
});

/** A PCM WAV of `seconds` at 8 kHz mono 16-bit. */
function wavOf(seconds: number): Buffer {
  const data = Buffer.alloc(Math.round(seconds * 8000) * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

describe("Lyria 4", () => {
  let tmp: string;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-lyria4-"));
    for (const k of Object.keys(process.env)) {
      if (k.startsWith("GEMINI_API_KEY") || k === "MULTIX_OUTPUT_DIR") {
        savedEnv[k] = process.env[k];
        Reflect.deleteProperty(process.env, k);
      }
    }
    process.env.GEMINI_API_KEY = "l4-key-0001";
    process.env.MULTIX_OUTPUT_DIR = path.join(tmp, "out");
    _resetOutputDir();
    _resetGeminiKeyCooldowns();
    run.postUsage.length = 0;
    run.inFlight = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    _resetOutputDir();
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const k of Object.keys(process.env)) {
      if (k.startsWith("GEMINI_API_KEY") || k === "MULTIX_OUTPUT_DIR") {
        Reflect.deleteProperty(process.env, k);
      }
    }
    for (const [k, v] of Object.entries(savedEnv)) if (v !== undefined) process.env[k] = v;
    for (const k of Object.keys(savedEnv)) delete savedEnv[k];
    run.postUsage.length = 0;
    run.inFlight = undefined;
  });

  function recorder(answer: (method: string, url: string) => { body: unknown; status?: number }) {
    const calls: { method: string; url: string; key: string | null; body?: unknown }[] = [];
    const fn = async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      calls.push({
        method,
        url,
        key: new Headers(init.headers).get("x-goog-api-key"),
        ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      const a = answer(method, url);
      return new Response(JSON.stringify(a.body), {
        status: a.status ?? 200,
        headers: { "Content-Type": "application/json" },
      });
    };
    return { fn: fn as unknown as typeof fetch, calls };
  }

  it("sends an inline WAV reference with the mode sentence and asks for WAV", async () => {
    const ref = path.join(tmp, "groove.wav");
    fs.writeFileSync(ref, wavOf(4));
    const { fn, calls } = recorder(() => ({
      body: { ...completed(WAV, undefined, "audio/wav"), id: "v1_l4", model: "lyria-4" },
    }));
    const result = await generateGeminiMusic({
      model: "lyria-4",
      prompt: "upbeat funk",
      outputFormat: "wav",
      audioPath: ref,
      audioMode: "style",
      fetch: fn,
    });
    expect(calls).toHaveLength(1);
    const body = calls[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      model: "lyria-4",
      store: true,
      background: true,
      response_format: { type: "audio", mime_type: "audio/wav" },
    });
    const input = body.input as Record<string, unknown>[];
    expect(input[0]?.text).toMatch(
      /^Use the attached audio only as a style reference.*upbeat funk$/,
    );
    expect(input[1]).toEqual({
      type: "audio",
      mime_type: "audio/wav",
      data: fs.readFileSync(ref).toString("base64"),
    });
    expect(result.generatedAudio).toMatch(/\.wav$/);
  });

  it("refuses images, a short or non-audio reference, and 3.x-only mismatches before any request", async () => {
    const { fn, calls } = recorder(() => ({ body: {} }));
    const png = path.join(tmp, "a.png");
    fs.writeFileSync(png, Buffer.from("89504e470d0a1a0a", "hex"));
    await expect(
      generateGeminiMusic({
        model: "lyria-4",
        prompt: "x",
        outputFormat: "mp3",
        imagePaths: [png],
        fetch: fn,
      }),
    ).rejects.toThrow(/lyria-4 does not take images; use lyria-3-clip-preview or lyria-3.5/);
    const short = path.join(tmp, "short.wav");
    fs.writeFileSync(short, wavOf(1));
    await expect(
      generateGeminiMusic({
        model: "lyria-4",
        prompt: "x",
        outputFormat: "mp3",
        audioPath: short,
        fetch: fn,
      }),
    ).rejects.toThrow(/at least 3 s/);
    const text = path.join(tmp, "notes.wav");
    fs.writeFileSync(text, "not audio at all");
    await expect(
      generateGeminiMusic({
        model: "lyria-4",
        prompt: "x",
        outputFormat: "mp3",
        audioPath: text,
        fetch: fn,
      }),
    ).rejects.toThrow(/MP3 or WAV/);
    await expect(
      generateGeminiMusic({
        model: "lyria-3.5",
        prompt: "x",
        outputFormat: "mp3",
        audioPath: short,
        fetch: fn,
      }),
    ).rejects.toThrow(/--audio needs lyria-4/);
    await expect(
      generateGeminiMusic({
        model: "lyria-3.5",
        prompt: "x",
        outputFormat: "mp3",
        previousInteractionId: "v1_x",
        fetch: fn,
      }),
    ).rejects.toThrow(/--previous-interaction-id needs lyria-4/);
    expect(() =>
      validateLyriaRequest({ model: "lyria-3-clip-preview", prompt: "x", outputFormat: "wav" }),
    ).toThrow(/needs lyria-3.5 or lyria-4/);
    expect(calls).toHaveLength(0);
  });

  it("edits a stored lyria-4 song on the key that owns it", async () => {
    process.env.GEMINI_API_KEY_2 = "l4-key-0002";
    const parent = { id: "v1_parent", status: "completed", model: "lyria-4" };
    const { fn, calls } = recorder((method, url) => {
      if (method === "GET" && url.endsWith("/interactions/v1_parent")) return { body: parent };
      if (method === "POST") {
        return { body: { ...completed(MP3), id: "v1_edit", model: "lyria-4" } };
      }
      return { body: {}, status: 404 };
    });
    vi.stubGlobal("fetch", fn);
    const result = await generateGeminiMusic({
      model: "lyria-4",
      prompt: "Replace the drums in the chorus with brushes",
      outputFormat: "mp3",
      previousInteractionId: "v1_parent",
    });
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(calls[1]?.key).toBe("l4-key-0001");
    expect(calls[1]?.body).toMatchObject({ previous_interaction_id: "v1_parent" });
    expect(result.interactionId).toBe("v1_edit");
    expect(run.postUsage).toHaveLength(1);
  });

  it("refuses to edit a song of another model", async () => {
    const { fn, calls } = recorder(() => ({
      body: { id: "v1_parent", status: "completed", model: "lyria-3.5" },
    }));
    vi.stubGlobal("fetch", fn);
    await expect(
      generateGeminiMusic({
        model: "lyria-4",
        prompt: "x",
        outputFormat: "mp3",
        previousInteractionId: "v1_parent",
      }),
    ).rejects.toThrow(/made with lyria-3.5/);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("refuses to edit a song that has not completed, with GET requests only", async () => {
    const { fn, calls } = recorder(() => ({
      body: { id: "v1_parent", status: "in_progress", model: "lyria-4" },
    }));
    vi.stubGlobal("fetch", fn);
    await expect(
      generateGeminiMusic({
        model: "lyria-4",
        prompt: "x",
        outputFormat: "mp3",
        previousInteractionId: "v1_parent",
      }),
    ).rejects.toThrow(/is in_progress; only a completed song can be edited/);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(run.postUsage).toEqual([]);
  });

  /** A WAV over the 20 MB inline limit (sparse zeros after the header), about 125 s long. */
  function largeWav(): string {
    const file = path.join(tmp, "long.wav");
    const dataBytes = 22 * 1024 * 1024;
    const header = wavOf(0);
    header.writeUInt32LE(36 + dataBytes, 4);
    header.writeUInt32LE(44_100, 24);
    header.writeUInt32LE(176_400, 28);
    header.writeUInt16LE(4, 32);
    header.writeUInt16LE(2, 22);
    header.writeUInt32LE(dataBytes, 40);
    fs.writeFileSync(file, header);
    fs.truncateSync(file, 44 + dataBytes);
    return file;
  }

  it("uploads a reference over the inline limit with the submitting key, then sends its URI", async () => {
    const ref = largeWav();
    const calls: { method: string; url: string; key: string | null; body?: unknown }[] = [];
    const fn = async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const headers = new Headers(init.headers);
      const json = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({
        method,
        url,
        key: headers.get("x-goog-api-key"),
        ...(json ? { body: json } : {}),
      });
      if (url.includes("/upload/") && headers.get("x-goog-upload-command") === "start") {
        return new Response("{}", {
          headers: { "x-goog-upload-url": "https://upload.example.test/session-1" },
        });
      }
      if (url === "https://upload.example.test/session-1") {
        return new Response(
          JSON.stringify({
            file: {
              name: "files/ref1",
              uri: "https://generativelanguage.googleapis.com/v1beta/files/ref1",
              mimeType: "audio/wav",
              state: "ACTIVE",
            },
          }),
          { headers: { "x-goog-upload-status": "final", "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ...completed(MP3), id: "v1_up", model: "lyria-4" }), {
        headers: { "Content-Type": "application/json" },
      });
    };
    vi.stubGlobal("fetch", fn as unknown as typeof fetch);
    const result = await generateGeminiMusic({
      model: "lyria-4",
      prompt: "x",
      outputFormat: "mp3",
      audioPath: ref,
      audioMode: "style",
    });
    const interactionPosts = calls.filter(
      (c) => c.method === "POST" && c.url.includes("/interactions"),
    );
    expect(interactionPosts).toHaveLength(1);
    // The upload finished before the music request was sent.
    expect(calls.indexOf(interactionPosts[0] as never)).toBe(calls.length - 1);
    expect(calls[0]?.key).toBe("l4-key-0001");
    expect(interactionPosts[0]?.key).toBe("l4-key-0001");
    const input = (interactionPosts[0]?.body as { input: Record<string, unknown>[] }).input;
    expect(input[1]).toEqual({
      type: "audio",
      mime_type: "audio/wav",
      uri: "https://generativelanguage.googleapis.com/v1beta/files/ref1",
    });
    expect(result.interactionId).toBe("v1_up");
  });

  it("reports a failed upload as not sent: no music request, no spend, not UNKNOWN_REMOTE_STATE", async () => {
    const ref = largeWav();
    const warnings: string[] = [];
    const logger = {
      info() {},
      debug() {},
      success() {},
      error() {},
      warn: (m: string) => warnings.push(m),
    };
    for (const failure of ["gateway", "network"] as const) {
      const urls: string[] = [];
      const fn = async (url: string) => {
        urls.push(url);
        if (failure === "network")
          throw new TypeError("fetch failed", { cause: new Error("ECONNRESET") });
        return new Response("upstream timeout", { status: 504 });
      };
      vi.stubGlobal("fetch", fn as unknown as typeof fetch);
      const err = (await generateGeminiMusic({
        model: "lyria-4",
        prompt: "x",
        outputFormat: "mp3",
        audioPath: ref,
        logger: logger as never,
      }).catch((e: Error) => e)) as Error;
      expect(err).toBeInstanceOf(HttpError);
      expect(err.message).toMatch(/File upload failed/);
      expect(classifyError(err).code).not.toBe("UNKNOWN_REMOTE_STATE");
      expect(urls.some((u) => u.includes("/interactions"))).toBe(false);
    }
    expect(warnings.join("\n")).toMatch(/the music request was not sent/);
    expect(run.postUsage).toEqual([]);
  });

  it("explains a paid-tier denial and neither retries nor records spend", async () => {
    process.env.GEMINI_API_KEY_2 = "l4-key-0002";
    const warnings: string[] = [];
    const logger = {
      info() {},
      debug() {},
      success() {},
      error() {},
      warn: (m: string) => warnings.push(m),
    };
    const { fn, calls } = recorder(() => ({
      status: 403,
      body: {
        error: { status: "PERMISSION_DENIED", message: "lyria-4 requires a paid tier (billing)" },
      },
    }));
    const err = (await generateGeminiMusic({
      model: "lyria-4",
      prompt: "x",
      outputFormat: "mp3",
      fetch: fn,
      logger: logger as never,
    }).catch((e: Error) => e)) as Error;
    expect(err).toBeInstanceOf(HttpError);
    expect(calls).toHaveLength(1);
    expect(warnings.join("\n")).toMatch(/paid tier/);
    expect(run.postUsage).toEqual([]);
  });
});

describe("readLyricsFile", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-lyrics-"));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("reads UTF-8 text without a BOM", () => {
    const file = path.join(tmp, "l.txt");
    fs.writeFileSync(file, "﻿[Verse]\nxin chào");
    expect(readLyricsFile(file)).toBe("[Verse]\nxin chào");
  });

  it("rejects a missing, binary or oversized file", () => {
    expect(() => readLyricsFile(path.join(tmp, "nope.txt"))).toThrow(/not found/);
    const bin = path.join(tmp, "b.txt");
    fs.writeFileSync(bin, Buffer.from([0x41, 0x00, 0x42]));
    expect(() => readLyricsFile(bin)).toThrow(/not a text file/);
    const big = path.join(tmp, "big.txt");
    fs.writeFileSync(big, "a".repeat(64 * 1024 + 1));
    expect(() => readLyricsFile(big)).toThrow(/64 KB/);
  });
});
