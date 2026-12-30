/**
 * `--dry-run` with no provider key set, for every provider group: the request
 * is shown with a stand-in, the missing variable is named, nothing is sent.
 * The same command without --dry-run still stops with MISSING_KEY.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PROJECT_ENV_NAMES } from "../../src/project-env-names.js";
import { PROVIDER_KEYS } from "../../src/providers/provider-keys.js";
import { SUME_CATALOG_URL } from "../../src/providers/sume/models.js";
import { isolatedEnv } from "./child-env.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "../../dist/cli.js");
const NO_NETWORK = pathToFileURL(path.resolve(here, "fixtures/no-network.mjs")).href;
const TIMEOUT = 30_000;

/** [command line, variables it needs]. Files are created in the working directory. */
const CASES: ReadonlyArray<[string[], string[]]> = [
  [["gemini", "generate", "--prompt", "a fox"], ["GEMINI_API_KEY"]],
  [["gemini", "generate-speech", "--text", "hi"], ["GEMINI_API_KEY"]],
  [["gemini", "analyze", "--files", "a.png"], ["GEMINI_API_KEY"]],
  [
    [
      "gemini",
      "decide",
      "--files",
      "a.png",
      "--questions",
      '{"fox":{"type":"noul","instructions":"Is a fox visible?"}}',
    ],
    ["GEMINI_API_KEY"],
  ],
  [["video", "analyze", "a.mp4"], ["GEMINI_API_KEY"]],
  [["prompt", "extract", "a.png"], ["GEMINI_API_KEY"]],
  [
    ["prompt", "extract", "https://example.com/post"],
    ["GEMINI_API_KEY", "ANYMD_API_KEY"],
  ],
  [["prompt", "verify", "recipe.json"], ["GEMINI_API_KEY"]],
  [["video", "judge", "a.mp4"], ["GEMINI_API_KEY"]],
  [["video", "defects", "a.mp4"], ["GEMINI_API_KEY"]],
  [["gemini", "music-status", "int_abc123"], ["GEMINI_API_KEY"]],
  [["doc", "convert", "--input", "a.pdf"], ["GEMINI_API_KEY"]],
  [["openai", "generate-speech", "--text", "hi"], ["OPENAI_API_KEY"]],
  [["openai", "generate", "--prompt", "a fox", "--driver", "api"], ["OPENAI_API_KEY"]],
  [["openai", "generate", "--prompt", "a fox", "--driver", "auto"], ["OPENAI_API_KEY"]],
  [["openrouter", "generate", "--prompt", "a fox"], ["OPENROUTER_API_KEY"]],
  [["openrouter", "transcribe", "--input", "a.wav"], ["OPENROUTER_API_KEY"]],
  [["minimax", "generate", "--prompt", "a fox"], ["MINIMAX_API_KEY"]],
  [["leonardo", "generate", "a fox"], ["LEONARDO_API_KEY"]],
  [["byteplus", "generate", "--prompt", "a fox"], ["BYTEPLUS_API_KEY"]],
  [
    ["cloudflare", "generate", "--prompt", "a fox"],
    ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"],
  ],
  [
    ["cloudflare", "generate-video", "--prompt", "waves"],
    [
      "CLOUDFLARE_ACCOUNT_ID",
      "CLOUDFLARE_API_TOKEN",
      "CLOUDFLARE_AI_GATEWAY_ID",
      "REPLICATE_API_TOKEN",
    ],
  ],
  [["elevenlabs", "tts", "--text", "hi"], ["ELEVENLABS_API_KEY"]],
  [["elevenlabs", "clone", "--name", "me", "--files", "a.wav"], ["ELEVENLABS_API_KEY"]],
  [["fish", "tts", "--text", "hi"], ["FISH_API_KEY"]],
  [["vieneu", "tts", "--text", "xin chào", "--voice", "v1"], ["VIENEU_API_KEY"]],
  [["fal", "image", "a fox"], ["FAL_KEY"]],
  [["fal", "upload", "a.png"], ["FAL_KEY"]],
  [["wavespeed", "run", "acme/model", "--input", "{}"], ["WAVESPEED_API_KEY"]],
  [["wavespeed", "upload", "a.png"], ["WAVESPEED_API_KEY"]],
  [["atlas", "image", "a fox"], ["ATLASCLOUD_API_KEY"]],
  [["atlas", "image-to-video", "--prompt", "waves", "--ref", "a.png"], ["ATLASCLOUD_API_KEY"]],
  [["replicate", "image", "a fox"], ["REPLICATE_API_TOKEN"]],
  [["runway", "video", "waves"], ["RUNWAYML_API_SECRET"]],
  [["heygen", "tts", "hi", "--voice", "v1"], ["HEYGEN_API_KEY"]],
  [["heygen", "video", "--audio", "a.wav", "--avatar", "look1"], ["HEYGEN_API_KEY"]],
  [["sume", "image", "a fox", "-m", "acme/model"], ["SUME_API_KEY"]],
  [
    ["topview", "credit"],
    ["TOPVIEW_API_KEY", "TOPVIEW_UID"],
  ],
  [
    ["topview", "upload", "a.png"],
    ["TOPVIEW_API_KEY", "TOPVIEW_UID"],
  ],
  [["topview", "prediction", "p1"], ["TOPVIEW_PLATFORM_API_KEY"]],
  [["toapis", "image", "a fox"], ["TOAPIS_API_KEY"]],
  [["toapis", "image", "a fox", "--image", "a.png"], ["TOAPIS_API_KEY"]],
  [["iteracompute", "image", "a fox"], ["ITERACOMPUTE_API_KEY"]],
  [["meta", "image", "a fox"], ["META_API_KEY"]],
  [["generate", "image", "a fox", "--provider", "fal"], ["FAL_KEY"]],
  [["speech", "generate", "--provider", "atlas", "--text", "hi"], ["ATLASCLOUD_API_KEY"]],
  [
    ["speech", "generate", "--provider", "openai", "--fallback", "gemini", "--text", "hi"],
    ["OPENAI_API_KEY"],
  ],
];

const CLOUDFLARE_NAMES = [
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_AI_GATEWAY_ID",
];

describe("dry run without a provider key (smoke)", { timeout: TIMEOUT }, () => {
  let tmp: string;
  let env: NodeJS.ProcessEnv;
  let netLog: string;
  const run = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    execa("node", ["--import", NO_NETWORK, CLI, ...args], {
      reject: false,
      cwd: tmp,
      extendEnv: false,
      env: { ...env, NET_LOG: netLog, ...extra },
      timeout: TIMEOUT - 1_000,
    });

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-smoke-nokey-"));
    netLog = path.join(tmp, "net.log");
    env = Object.fromEntries(
      Object.entries(isolatedEnv(tmp)).filter(([name]) => !PROJECT_ENV_NAMES.has(name)),
    );
    env.MULTIX_OUTPUT_DIR = tmp;
    // No `codex login` from the developer's machine: the auto driver has neither credential.
    env.CODEX_HOME = path.join(tmp, "codex");
    fs.writeFileSync(
      path.join(tmp, "a.png"),
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    fs.writeFileSync(
      path.join(tmp, "recipe.json"),
      JSON.stringify({
        format: 1,
        title: "Fox",
        kind: "prompt",
        modality: "image",
        style: { lighting: "soft" },
        prompts: [{ target: "generic", prompt: "a fox" }],
        source: { type: "manual", fetched_at: "2026-12-30T00:00:00.000Z" },
      }),
    );
    fs.writeFileSync(path.join(tmp, "a.mp4"), "MOVIE");
    const wav = Buffer.alloc(44 + 16_000);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8_000, 24);
    wav.writeUInt32LE(16_000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(16_000, 40);
    fs.writeFileSync(path.join(tmp, "a.wav"), wav);
    fs.writeFileSync(path.join(tmp, "a.pdf"), "%PDF-1.4\n%%EOF\n");
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("covers every provider key", () => {
    const covered = new Set(CASES.flatMap(([, names]) => names));
    const needed = [
      ...PROVIDER_KEYS.flatMap((p) => [p.envPrimary, ...(p.companions ?? [])]),
      ...CLOUDFLARE_NAMES,
    ];
    expect(needed.filter((name) => !covered.has(name))).toEqual([]);
  });

  it.each(CASES.map(([args, names]) => ({ line: args.join(" "), args, names })))(
    "$line",
    async ({ args, names }) => {
      const dry = await run([...args, "--dry-run", "--json"]);
      expect(dry.exitCode, dry.stdout + dry.stderr).toBe(0);
      const out = JSON.parse(dry.stdout);
      expect(out).toMatchObject({ ok: true, dry_run: true, outputs: [], missing_keys: names });
      expect(out.request.url).toMatch(/^https:\/\//);
      expect(out.warnings).toContainEqual({
        code: "MISSING_KEY",
        message: `${names[0]} is not set; the real run needs it`,
      });
      expect(out.next[0]).toBe("multix check");

      const real = await run([...args, "--json"]);
      expect(real.exitCode, real.stdout).toBe(3);
      const failed = JSON.parse(real.stdout);
      expect(failed.error).toMatchObject({ code: "MISSING_KEY" });
      expect(failed).not.toHaveProperty("missing_keys");

      expect(fs.existsSync(netLog), "a request left the process").toBe(false);
    },
  );

  it("rejects an underfunded Decisions pass before reading media or checking the key", async () => {
    for (const args of [
      [
        "gemini",
        "decide",
        "--files",
        "missing.mp4",
        "--questions",
        "missing.json",
        "--max-cost",
        "0.0262143",
      ],
      ["video", "judge", "missing.mp4", "--adaptive", "--max-cost", "0.03"],
      ["video", "defects", "missing.mp4", "--max-cost", "0.03"],
    ]) {
      const result = await run([...args, "--json"]);
      expect(JSON.parse(result.stdout)).toMatchObject({
        ok: false,
        error: { code: "BUDGET_EXCEEDED" },
        cost: { actual_usd: 0, actual_source: "no_request" },
      });
    }
    expect(fs.existsSync(netLog)).toBe(false);
  });

  it("ignores the model list cached in the developer's home", async () => {
    const home = path.join(tmp, "developer");
    const cache = path.join(home, ".multix", "cache", "models");
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(
      path.join(cache, "sume-catalog.json"),
      JSON.stringify({
        schema: "multix.sume-catalog/v1",
        url: SUME_CATALOG_URL,
        fetched_at: new Date().toISOString(),
        currency: "USD",
        models: [],
      }),
    );
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    const { HOME, USERPROFILE } = isolatedEnv(tmp);
    vi.unstubAllEnvs();
    const args = ["sume", "image", "a fox", "-m", "acme/model", "--dry-run", "--json"];
    const fromHome = await run(args, { HOME: home, USERPROFILE: home });
    expect(fromHome.exitCode, "the cached list decides when it is read").not.toBe(0);
    const isolated = await run(args, { HOME, USERPROFILE });
    expect(isolated.exitCode, isolated.stdout).toBe(0);
  });

  it.each([
    ["gemini", "analyze", "--files", "a.png"],
    ["gemini", "transcribe", "--files", "a.wav"],
    ["gemini", "extract", "--files", "a.png", "--prompt", "names"],
    ["doc", "convert", "--input", "a.pdf"],
  ])("leaves an existing output file alone: %s %s", async (...args) => {
    const output = path.join(tmp, "notes.md");
    fs.writeFileSync(output, "my notes");
    const real = await run([...args, "--output", output, "--json"]);
    expect(real.exitCode, real.stdout).toBe(3);
    expect(JSON.parse(real.stdout).error).toMatchObject({ code: "MISSING_KEY" });
    expect(fs.readFileSync(output, "utf8")).toBe("my notes");
  });

  it("reads no price list before atlas 3d reports the missing key", async () => {
    const real = await run(["atlas", "3d", "a cube", "--json"]);
    expect(real.exitCode, real.stdout).toBe(3);
    expect(JSON.parse(real.stdout).error).toMatchObject({ code: "MISSING_KEY" });
    expect(fs.existsSync(netLog), "a request left the process").toBe(false);
  });

  it("shows the stand-in where the key would be", async () => {
    const { stdout } = await run(["fal", "image", "a fox", "--dry-run", "--json"]);
    expect(JSON.parse(stdout).request.header_values).toEqual({
      authorization: "Key FAL_KEY_NOT_SET",
    });
  });

  it("reports the missing key in plain output", async () => {
    const result = await run(["meta", "image", "a fox", "--dry-run"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("Dry run: would send POST https://");
    expect(result.stderr).toContain("META_API_KEY is not set; the real run needs it");
  });

  it("keeps a set key out of missing_keys and never shows it", async () => {
    const { stdout } = await run(["fal", "image", "a fox", "--dry-run", "--json"], {
      FAL_KEY: "test-key-not-real",
    });
    expect(stdout).not.toContain("test-key-not-real");
    const out = JSON.parse(stdout);
    expect(out).not.toHaveProperty("missing_keys");
    expect(out.request).not.toHaveProperty("header_values");
  });

  it("still refuses invalid input", async () => {
    const result = await run([
      "runway",
      "video",
      "waves",
      "--duration",
      "99",
      "--dry-run",
      "--json",
    ]);
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout).error.code).toBe("INVALID_INPUT");
  });

  it("takes a fallback route whose key is set, as the real run does", async () => {
    const { stdout } = await run(
      [
        ...["speech", "generate", "--provider", "openai", "--fallback", "elevenlabs"],
        ...["--text", "hi", "--dry-run", "--json"],
      ],
      { ELEVENLABS_API_KEY: "test-key-not-real" },
    );
    const out = JSON.parse(stdout);
    expect(out.request.url).toContain("api.elevenlabs.io");
    expect(out).not.toHaveProperty("missing_keys");
  });
});
