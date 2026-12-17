/**
 * `multix presets` against dist/cli.js with a temporary presets file: a
 * command run without --model takes the default preset's model (cost
 * pre-flight, envelope and recorded argv included), an explicit --model wins,
 * MULTIX_PRESET picks another preset or none, and a missing preset name is
 * refused before any request. Dry runs only; nothing is sent.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedEnv } from "./child-env.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(__dirname, "../../dist/cli.js");
const NO_NETWORK = pathToFileURL(path.resolve(__dirname, "fixtures/no-network-fetch.mjs")).href;

describe("presets (smoke)", { timeout: 20_000 }, () => {
  let tmp: string;
  let file: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-presets-smoke-"));
    file = path.join(tmp, "presets.json");
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const cli = (args: string[], env: Record<string, string> = {}) =>
    execa("node", ["--import", NO_NETWORK, CLI, ...args], {
      env: {
        ...isolatedEnv(tmp),
        MULTIX_PRESETS_FILE: file,
        GEMINI_API_KEY: "test-not-a-key",
        OPENAI_API_KEY: "test-not-a-key",
        MULTIX_CACHE_DIR: tmp,
        ...env,
      },
      extendEnv: false,
      reject: false,
    });
  const json = (stdout: string) => JSON.parse(stdout) as Record<string, unknown>;

  async function setup() {
    const fast = await cli([
      "presets",
      "set",
      "fast",
      "-m",
      "image=gemini:gemini-2.5-flash-image",
      "-m",
      "speech=openai:tts-1",
      "--default",
      "--json",
    ]);
    expect(fast.exitCode, fast.stderr).toBe(0);
    const quality = await cli([
      "presets",
      "set",
      "quality",
      "-m",
      "image=gemini:gemini-3-pro-image-preview",
    ]);
    expect(quality.exitCode, quality.stderr).toBe(0);
  }

  it("stores presets and lists them with the default", async () => {
    await setup();
    const listed = json((await cli(["presets", "list", "--json"])).stdout);
    expect(listed.data).toMatchObject({
      default: "fast",
      presets: [
        {
          name: "fast",
          models: { image: ["gemini:gemini-2.5-flash-image"], speech: ["openai:tts-1"] },
        },
        { name: "quality" },
      ],
    });
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(stored.schema).toBe("multix.model-presets/v1");
  });

  it("uses the default preset's model when none is given, and records it", async () => {
    await setup();
    const r = await cli(["gemini", "generate", "--prompt", "a fox", "--dry-run", "--json"]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(json(r.stdout)).toMatchObject({
      ok: true,
      preset: { name: "fast", task: "image", model: "gemini:gemini-2.5-flash-image" },
      model_requested: "gemini-2.5-flash-image",
      estimate: { model: "gemini-2.5-flash-image" },
    });
  });

  it("lets an explicit --model win and MULTIX_PRESET choose another preset or none", async () => {
    await setup();
    const explicit = json(
      (
        await cli([
          "gemini",
          "generate",
          "--prompt",
          "a fox",
          "--model",
          "gemini-3.1-flash-image",
          "--dry-run",
          "--json",
        ])
      ).stdout,
    );
    expect(explicit.preset).toBeUndefined();
    expect(explicit.model_requested).toBe("gemini-3.1-flash-image");

    const other = json(
      (
        await cli(["gemini", "generate", "--prompt", "a fox", "--dry-run", "--json"], {
          MULTIX_PRESET: "quality",
        })
      ).stdout,
    );
    expect(other.model_requested).toBe("gemini-3-pro-image-preview");

    const none = json(
      (
        await cli(["gemini", "generate", "--prompt", "a fox", "--dry-run", "--json"], {
          MULTIX_PRESET: "none",
        })
      ).stdout,
    );
    expect(none.preset).toBeUndefined();
    expect(none.model_requested).not.toBe("gemini-2.5-flash-image");
  });

  it("refuses an unknown MULTIX_PRESET before any request", async () => {
    await setup();
    const r = await cli(["gemini", "generate", "--prompt", "a fox", "--dry-run", "--json"], {
      MULTIX_PRESET: "typo",
    });
    expect(r.exitCode).not.toBe(0);
    expect(json(r.stdout)).toMatchObject({ ok: false, error: { message: 'No preset "typo"' } });
  });

  it("routes generate and speech generate through the preset", async () => {
    await setup();
    const gen = json((await cli(["generate", "image", "a fox", "--dry-run", "--json"])).stdout);
    expect(gen).toMatchObject({
      ok: true,
      route: { provider: "gemini", model: "gemini-2.5-flash-image" },
      preset: { name: "fast", task: "image" },
    });
    const speech = json(
      (
        await cli([
          "speech",
          "generate",
          "--text",
          "hi",
          "--voice",
          "alloy",
          "--output",
          path.join(tmp, "a.mp3"),
          "--dry-run",
          "--json",
        ])
      ).stdout,
    );
    expect(speech).toMatchObject({ ok: true, provider: "openai", model_requested: "tts-1" });
  });

  it("resolves, changes the default and deletes", async () => {
    await setup();
    expect(
      json((await cli(["presets", "resolve", "gemini", "generate", "--json"])).stdout).data,
    ).toMatchObject({
      preset: "fast",
      choice: { options: { model: "gemini-2.5-flash-image" } },
    });
    expect((await cli(["presets", "default", "quality"])).exitCode).toBe(0);
    expect((await cli(["presets", "delete", "quality"])).exitCode).toBe(0);
    const listed = json((await cli(["presets", "--json"])).stdout).data as Record<string, unknown>;
    expect(listed.default).toBeUndefined();
    const bad = await cli(["presets", "set", "x", "-m", "image=no-provider"]);
    expect(bad.exitCode).not.toBe(0);
  });

  it("does not let the provider command inside generate pick a model for another task", async () => {
    const only = await cli([
      "presets",
      "set",
      "i2v",
      "-m",
      "image-to-video=fal:fal-ai/i2v-model",
      "--default",
    ]);
    expect(only.exitCode, only.stderr).toBe(0);
    const r = await cli(
      ["generate", "video", "waves", "--provider", "fal", "--dry-run", "--json"],
      { FAL_KEY: "test-not-a-key" },
    );
    const out = json(r.stdout);
    expect(out.preset).toBeUndefined();
    expect(out.model_requested).not.toBe("fal-ai/i2v-model");
  });

  it("warns and runs without presets when the presets file is not JSON", async () => {
    fs.writeFileSync(file, "{ not json");
    const r = await cli(["gemini", "generate", "--prompt", "a fox", "--dry-run", "--json"]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(json(r.stdout).preset).toBeUndefined();
    const named = await cli(["gemini", "generate", "--prompt", "a fox", "--dry-run", "--json"], {
      MULTIX_PRESET: "fast",
    });
    expect(named.exitCode).not.toBe(0);
    const off = await cli(["gemini", "generate", "--prompt", "a fox", "--dry-run"], {
      MULTIX_PRESET: "none",
    });
    expect(off.exitCode, off.stderr).toBe(0);
    expect(off.stderr).not.toContain("Model presets not used");
  });
});
