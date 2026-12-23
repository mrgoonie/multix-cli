/**
 * `multix vieneu ... --mode local` through commander against the loopback
 * contract server: playable WAV and raw PCM files, no file after a failure,
 * option validation before any request, and that the hosted API's key and
 * host are never used.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run as runState } from "../../../../src/agent/run-state.js";
import { _resetOutputDir } from "../../../../src/core/output-dir.js";
import { readWavLayout, wavBytesSource } from "../../../../src/core/wav-chunks.js";
import { registerVieneuCommands } from "../../../../src/providers/vieneu/commands/index.js";
import { vieneuLocalReport } from "../../../../src/providers/vieneu/local-check.js";
import { fullPcm, startVieneuLocalServer } from "../../../helpers/vieneu-local-server.js";

const CLOUD_KEY = "vn_sk_CLOUD_KEY_VALUE";
let tmp: string;
let stdout: string[];
let output: string[];
let server: Awaited<ReturnType<typeof startVieneuLocalServer>>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-vieneu-local-"));
  server = await startVieneuLocalServer();
  vi.stubEnv("MULTIX_OUTPUT_DIR", path.join(tmp, "out"));
  vi.stubEnv("VIENEU_API_KEY", CLOUD_KEY);
  vi.stubEnv("VIENEU_LOCAL_BASE_URL", server.baseUrl);
  vi.stubEnv("VIENEU_LOCAL_API_KEY", "");
  vi.stubEnv("NO_COLOR", "1");
  _resetOutputDir();
  stdout = [];
  output = [];
  runState.json = true;
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    stdout.push(args.map(String).join(" "));
    output.push(args.map(String).join(" "));
  });
  for (const level of ["warn", "error", "info", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(" "));
    });
  }
});

afterEach(async () => {
  runState.json = false;
  runState.requestModel = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  _resetOutputDir();
  fs.rmSync(tmp, { recursive: true, force: true });
  await server.close();
});

async function run(...args: string[]): Promise<Record<string, unknown>> {
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeErr: () => {}, writeOut: () => {} });
  registerVieneuCommands(program);
  await program.parseAsync(["node", "multix", "vieneu", ...args]);
  return JSON.parse(stdout.find((l) => l.startsWith("{")) ?? "{}");
}
const tts = (...args: string[]) => run("tts", "--mode", "local", "--text", "Xin chào", ...args);
const outFiles = () =>
  fs.existsSync(path.join(tmp, "out")) ? fs.readdirSync(path.join(tmp, "out")) : [];

describe("tts --mode local", () => {
  it("saves a WAV whose header holds the real length", async () => {
    const dest = path.join(tmp, "speech.wav");
    const result = await tts("--voice", "Mai Anh", "--output", dest);
    const bytes = fs.readFileSync(dest);
    const layout = readWavLayout(wavBytesSource(bytes));
    expect(layout?.format).toMatchObject({ channels: 1, sample_rate: 48000, bits_per_sample: 16 });
    expect(layout?.data).toMatchObject({
      declared_bytes: 808,
      placeholder: false,
      truncated: false,
    });
    expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8);
    expect(bytes.subarray(44).equals(fullPcm())).toBe(true);
    expect(result).toMatchObject({
      mode: "local",
      model: "vieneu-v3-turbo",
      format: "wav",
      bytes: 852,
      sample_rate_hz: 48000,
      completion_proven: true,
      output: dest,
    });
    expect(result).not.toHaveProperty("tokens_charged");
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.authorization).toBeUndefined();
  });

  it.each(["48000", "24000", "16000", "8000"])("saves raw pcm at %s Hz", async (rate) => {
    const result = await tts("--format", "pcm", "--sample-rate", rate, "--stream", "audio");
    expect(fs.readFileSync(result.path as string).equals(fullPcm())).toBe(true);
    expect(result).toMatchObject({
      sample_rate_hz: Number(rate),
      encoding: "s16le mono, no header",
      duration_s: Math.round((404 / Number(rate)) * 1000) / 1000,
      completion_proven: false,
    });
  });

  it.each([
    ["a dropped connection", { breakAfter: 2 }],
    ["a missing done event", { endAfter: 2 }],
    ["a dead engine", { engineDown: true }],
  ])("leaves no file after %s", async (_name, behaviour) => {
    Object.assign(server.behaviour, behaviour);
    const dest = path.join(tmp, "speech.wav");
    await expect(tts("--output", dest)).rejects.toThrow();
    expect(outFiles()).toEqual([]);
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("sends only the local key", async () => {
    vi.stubEnv("VIENEU_LOCAL_API_KEY", "local-secret");
    server.behaviour.apiKey = "local-secret";
    await tts();
    expect(server.requests[0]?.authorization).toBe("Bearer local-secret");
    server.behaviour.apiKey = "another";
    await expect(tts()).rejects.toThrow(/VIENEU_LOCAL_API_KEY/);
    expect(output.join("\n")).not.toContain("local-secret");
    expect(JSON.stringify(server.requests)).not.toContain(CLOUD_KEY);
  });

  it.each([
    [["--format", "mp3"], /wav or pcm/],
    [["--sample-rate", "44100"], /48000, 24000, 16000, 8000/],
    [["--speed", "1.2"], /--speed cannot be used .* ignores it/],
    [["--ai-refine"], /--ai-refine cannot be used/],
    [["--async", "--wait"], /--async, --wait cannot be used/],
    [["--engine", "v4"], /--engine cannot be used/],
    [["--no-pronunciation"], /--no-pronunciation cannot be used/],
    [["--temperature", "2.1"], /from 0 to 2/],
    [["--temperature", "NaN"], /from 0 to 2/],
    [["--top-k", "0"], /whole number from 1 to 1024/],
    [["--top-k", "2.5"], /whole number/],
    [["--top-p", "0"], /above 0 and up to 1/],
    [["--repetition-penalty", "0.9"], /from 1 to 2/],
    [["--max-chars", "63"], /from 64 to 512/],
    [["--output", "x.pcm"], /--format is wav/],
  ])("refuses %j before sending anything", async (args, message) => {
    await expect(tts(...args)).rejects.toThrow(message);
    expect(server.requests).toEqual([]);
  });

  it("counts characters as the server does", async () => {
    await expect(run("tts", "--mode", "local", "--text", "a".repeat(20_001))).rejects.toThrow(
      /at most 20000/,
    );
    await run("tts", "--mode", "local", "--text", "😀".repeat(20_000));
    expect(server.requests).toHaveLength(1);
  });

  it("refuses local options on the hosted API", async () => {
    await expect(run("tts", "--text", "x", "--top-k", "5")).rejects.toThrow(
      /--top-k cannot be used with --mode cloud/,
    );
    expect(server.requests).toEqual([]);
  });

  it("refuses plain http to another machine", async () => {
    vi.stubEnv("VIENEU_LOCAL_BASE_URL", "http://192.168.1.20:8000/v1");
    await expect(tts()).rejects.toThrow(/https/);
  });
});

describe("status, voices and check", () => {
  it("reports readiness from /health, the model list and the voices", async () => {
    expect(await run("status", "--mode", "local")).toMatchObject({
      mode: "local",
      ready: true,
      base_url_host: server.host,
      health: { backend: "onnx", max_streams: 1, active: 0, waiting: 0 },
      model: { id: "vieneu-v3-turbo" },
      voices: 2,
    });
    expect(server.requests.map((r) => r.path)).toEqual(["/health", "/v1/models", "/v1/voices"]);
  });

  it("lists voices with accent-insensitive search", async () => {
    const result = await run("voices", "list", "--mode", "local", "--search", "duc");
    expect(result).toMatchObject({ count: 1, voices: [{ id: "Minh Đức", gender: "male" }] });
    await expect(run("voices", "list", "--mode", "local", "--region", "north")).rejects.toThrow(
      /--region cannot be used/,
    );
  });

  it("checks a configured server only", async () => {
    expect(await vieneuLocalReport()).toMatchObject({ ready: true });
    server.behaviour.engineDown = true;
    expect(await vieneuLocalReport()).toMatchObject({ ready: false });
    vi.stubEnv("VIENEU_LOCAL_BASE_URL", "");
    expect(await vieneuLocalReport()).toBeUndefined();
  });

  it("keeps async jobs on the hosted API", async () => {
    await expect(run("job", "status", "j1", "--mode", "local")).rejects.toThrow(/hosted API/);
  });
});

describe("voices clone", () => {
  const clip = (name: string, bytes: Uint8Array | string = new Uint8Array(64)) => {
    const file = path.join(tmp, name);
    fs.writeFileSync(file, bytes);
    return file;
  };
  const clone = (...args: string[]) => run("voices", "clone", "--mode", "local", ...args);

  it("enrolls a clip, says it is not persistent, and speaks with it", async () => {
    const file = clip("private-name.wav");
    const result = await clone("--name", "My Voice", "--file", file, "--description", "Test 1");
    expect(result).toMatchObject({
      voice: { id: "My Voice", description: "Test 1" },
      denoise: true,
      persistent: false,
    });
    expect(server.requests[0]?.body).not.toContain("private-name");
    stdout = [];
    expect(await tts("--voice", "My Voice")).toMatchObject({ voice: "My Voice" });
  });

  it("refuses the hosted API, bad names and bad files before sending", async () => {
    const file = clip("a.wav");
    await expect(run("voices", "clone", "--name", "A", "--file", file)).rejects.toThrow(
      /--mode local/,
    );
    await expect(clone("--name", "a/b", "--file", file)).rejects.toThrow(/--name must be/);
    await expect(clone("--name", "A", "--file", clip("a.aac"))).rejects.toThrow(/wav, mp3, flac/);
    await expect(clone("--name", "A", "--file", clip("b.wav", "<html>"))).rejects.toThrow(/text/);
    await expect(clone("--name", "A", "--file", clip("c.wav", ""))).rejects.toThrow(/empty/);
    const big = clip("d.wav");
    fs.truncateSync(big, 20 * 1024 * 1024 + 1);
    await expect(clone("--name", "A", "--file", big)).rejects.toThrow(/20 MB/);
    expect(server.requests).toEqual([]);
  });
});
