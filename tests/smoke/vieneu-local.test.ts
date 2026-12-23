/**
 * The built CLI against a loopback server with the self-hosted VieNeu-TTS
 * contract: the JSON envelope and exit code an agent sees for success, for a
 * wrong key, an unknown voice, an offline server and a broken stream, and
 * that --dry-run and Ctrl-C leave no file behind.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startVieneuLocalServer } from "../helpers/vieneu-local-server.js";

const CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
let tmp: string;
let server: Awaited<ReturnType<typeof startVieneuLocalServer>>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-vieneu-smoke-"));
  server = await startVieneuLocalServer();
});
afterEach(async () => {
  await server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function start(args: string[], env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [CLI, "vieneu", ...args, "--json"], {
    cwd: tmp,
    env: {
      PATH: process.env.PATH,
      MULTIX_DISABLE_HOME_ENV: "1",
      MULTIX_HISTORY: "0",
      MULTIX_OUTPUT_DIR: path.join(tmp, "out"),
      VIENEU_API_KEY: "vn_sk_CLOUD_KEY_VALUE",
      VIENEU_LOCAL_BASE_URL: server.baseUrl,
      ...env,
    },
  });
  let out = "";
  child.stdout.on("data", (d) => {
    out += d;
  });
  child.stderr.resume();
  const ended = new Promise<{ code: number | null; json: Record<string, unknown> }>((resolve) =>
    child.on("close", (code) => resolve({ code, json: JSON.parse(out) })),
  );
  return { child, ended };
}
const speak = (args: string[] = [], env = {}) =>
  start(["tts", "--mode", "local", "--text", "Xin chào", ...args], env).ended;
const files = () =>
  fs.existsSync(path.join(tmp, "out")) ? fs.readdirSync(path.join(tmp, "out")) : [];

describe("vieneu --mode local (built CLI)", () => {
  it("reports a saved WAV with an unknown cost, never a free or invented one", async () => {
    const { code, json } = await speak();
    expect(code).toBe(0);
    expect(json).toMatchObject({ ok: true, provider: "vieneu", model: "vieneu-v3-turbo" });
    expect((json.outputs as unknown[]).length).toBe(1);
    expect((json as { cost_usd?: unknown }).cost_usd ?? null).toBeNull();
    expect(JSON.stringify(server.requests)).not.toContain("vn_sk_CLOUD_KEY_VALUE");
  });

  it("gives an agent a code and an exit class per failure", async () => {
    const failed = async (args: string[] = [], env = {}) => {
      const { code, json } = await speak(args, env);
      return [code, (json.error as { code: string }).code];
    };
    expect(await failed(["--voice", "Nobody"])).toEqual([5, "PROVIDER_REJECTED"]);
    expect(await failed(["--format", "mp3"])).toEqual([2, "INVALID_INPUT"]);
    server.behaviour.breakAfter = 2;
    expect(await failed()).toEqual([4, "NETWORK_ERROR"]);
    server.behaviour.apiKey = "right";
    expect(await failed([], { VIENEU_LOCAL_API_KEY: "wrong" })).toEqual([3, "INVALID_KEY"]);
    const offline = { VIENEU_LOCAL_BASE_URL: "http://127.0.0.1:9/v1" };
    expect(await failed([], offline)).toEqual([4, "NETWORK_ERROR"]);
    expect(files()).toEqual([]);
  }, 60_000);

  it("keeps stdout one JSON document after waiting out a full queue", async () => {
    server.behaviour.busy = 1;
    const { code, json } = await speak();
    expect(code).toBe(0);
    expect(json.data).toMatchObject({
      attempts: 2,
      completion_proven: true,
      sample_rate_hz: 48000,
    });
    expect(json).not.toHaveProperty("text");
  }, 30_000);

  it("says where to clone a hosted voice without a link the redactor cuts", async () => {
    const clip = path.join(tmp, "clip.wav");
    fs.writeFileSync(clip, "x");
    const { code, json } = await start(["voices", "clone", "--name", "A", "--file", clip]).ended;
    expect(code).toBe(2);
    const { message } = json.error as { message: string };
    expect(message).toContain("Clone page of vieneu.io");
    expect(message).not.toContain("redacted");
  });

  it("sends nothing in a dry run", async () => {
    const { code, json } = await speak(["--dry-run"]);
    expect(code).toBe(0);
    expect(JSON.stringify(json)).toContain("/v1/audio/speech");
    expect(server.requests).toEqual([]);
    expect(files()).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("discards the partial file on Ctrl-C", async () => {
    server.behaviour.stallAfter = 2;
    const { child, ended } = start(["tts", "--mode", "local", "--text", "Xin chào"]);
    await vi.waitFor(() => expect(files()).toHaveLength(1), { timeout: 15_000 });
    child.kill("SIGINT");
    const { code, json } = await ended;
    expect(code).toBe(130);
    expect(json).toMatchObject({ ok: false, error: { code: "CANCELLED" } });
    expect(files()).toEqual([]);
  });
});

describe("vieneu --stream on the hosted API (built CLI)", () => {
  // The contract server also speaks the hosted route's SSE events.
  const cloud = () =>
    start(["tts", "--text", "Xin chào", "--stream"], { VIENEU_CLOUD_BASE_URL: server.baseUrl });
  const dry = () =>
    start(["tts", "--text", "Xin chào", "--stream", "--dry-run"], {
      VIENEU_CLOUD_BASE_URL: server.baseUrl,
    });

  it("leaves no file in a dry run", async () => {
    expect((await dry().ended).code).toBe(0);
    expect(server.requests).toEqual([]);
    expect(files()).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("discards the partial file on Ctrl-C", async () => {
    server.behaviour.stallAfter = 2;
    const { child, ended } = cloud();
    await vi.waitFor(() => expect(files()).toHaveLength(1), { timeout: 15_000 });
    child.kill("SIGINT");
    const { code, json } = await ended;
    expect(code).toBe(130);
    expect(json).toMatchObject({ error: { code: "CANCELLED" } });
    expect(files()).toEqual([]);
  });
});
