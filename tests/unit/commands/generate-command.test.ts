/**
 * `multix generate`: every provider adapter maps a request onto a provider
 * command and flags that really exist, refuses what that command cannot take
 * before any request, and `--output` copies a file the command saved under its
 * own name. No network calls.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../../../src/agent/run-state.js";
import {
  GENERATE_ADAPTERS,
  GENERATE_TASKS,
  type GenerateInput,
  type GenerateTask,
  providersFor,
  resolveRoute,
} from "../../../src/commands/generate/generate-adapters.js";
import { copyOutput, planGenerate } from "../../../src/commands/generate/index.js";
import { registerCommands } from "../../../src/commands/index.js";
import { ConfigError } from "../../../src/core/errors.js";
import { fal3dResultUrls } from "../../../src/providers/fal/commands/three-d.js";

function program(): Command {
  const p = new Command().name("multix").enablePositionalOptions();
  registerCommands(p);
  return p;
}

function leaf(root: Command, names: string[]): Command | undefined {
  let cmd: Command | undefined = root;
  for (const n of names) cmd = cmd?.commands.find((c) => c.name() === n);
  return cmd && cmd.commands.length === 0 ? cmd : undefined;
}

const URL_IMG = "https://example.com/a.png";
const URL_VIDEO = "https://example.com/a.mp4";
const URL_AUDIO = "https://example.com/a.wav";
const LEO_ID = "11111111-2222-3333-4444-555555555555";

/** A minimal request each provider can take for a task. */
function sample(provider: string, task: GenerateTask): GenerateInput {
  const image = provider === "leonardo" ? LEO_ID : URL_IMG;
  const base: GenerateInput = { task, images: [], async: false };
  if (provider === "openrouter" && task === "video") {
    return { ...base, prompt: "a red fox", images: [URL_IMG] };
  }
  if (task === "image" || task === "video") return { ...base, prompt: "a red fox" };
  if (task === "3d") return { ...base, images: [URL_IMG] };
  if (provider === "heygen") return { ...base, video: URL_VIDEO, audio: URL_AUDIO };
  if (task === "upscale") return { ...base, images: [image] };
  return { ...base, images: [URL_IMG], audio: URL_AUDIO };
}

describe("generate adapters", () => {
  const root = program();
  const pairs = GENERATE_TASKS.flatMap((t) => providersFor(t).map((p) => [p, t] as const));

  it.each(pairs)("%s %s maps to a real command and real flags", (provider, task) => {
    const adapter = GENERATE_ADAPTERS[provider];
    const input = sample(provider, task);
    const model = adapter?.defaultModel?.(task);
    if (model) input.model = model;
    const plan = adapter?.plan(input);
    expect(plan).toBeDefined();
    if (!plan) return;
    const target = leaf(root, plan.command.split(" "));
    expect(target, plan.command).toBeDefined();
    const longs = new Set(target?.options.map((o) => o.long));
    for (const arg of plan.args.filter((a) => a.startsWith("--"))) {
      expect(longs.has(arg.split("=")[0]), `${plan.command} ${arg}`).toBe(true);
    }
  });

  it("covers every task with at least one provider", () => {
    for (const task of GENERATE_TASKS) expect(providersFor(task).length).toBeGreaterThan(0);
  });
});

describe("planGenerate", () => {
  beforeEach(() => vi.stubEnv("MULTIX_WAIT_TIMEOUT", ""));
  afterEach(() => vi.unstubAllEnvs());
  const opts = { image: [] as string[] };

  it("takes the provider from a <provider>:<model> --model", () => {
    const r = planGenerate("video", ["waves"], {
      ...opts,
      model: "atlas:bytedance/seedance-v1-pro-fast/text-to-video",
    });
    expect(r.provider).toBe("atlas");
    expect(r.model).toBe("bytedance/seedance-v1-pro-fast/text-to-video");
    expect(r.plan.args).toContain("bytedance/seedance-v1-pro-fast/text-to-video");
  });

  it("keeps a Replicate owner/name:version model whole", () => {
    expect(resolveRoute(undefined, "replicate:owner/name:abc123")).toEqual({
      provider: "replicate",
      model: "owner/name:abc123",
    });
    expect(resolveRoute("replicate", "owner/name:abc123").model).toBe("owner/name:abc123");
  });

  it("forwards image dimensions and the model to Gemini edits", () => {
    const { plan } = planGenerate("image", ["change the lighting"], {
      model: "gemini:gemini-nano-banana-3",
      image: [URL_IMG],
      resolution: "8k",
      aspectRatio: "4:1",
    });
    expect(plan.command).toBe("gemini image-to-image");
    expect(plan.args).toEqual([
      "--prompt",
      "change the lighting",
      "--ref",
      URL_IMG,
      "--model",
      "gemini-nano-banana-3",
      "--aspect-ratio",
      "4:1",
      "--size",
      "8K",
    ]);
  });

  it("maps a fal aspect ratio onto its image-size preset", () => {
    const r = planGenerate("image", ["fox"], { ...opts, provider: "fal", aspectRatio: "16:9" });
    expect(r.plan.args.join(" ")).toContain("landscape_16_9");
  });

  it.each([true, false, undefined])(
    "forwards OpenRouter audio preference %s while keeping frame mode",
    (generateAudio) => {
      const { plan } = planGenerate("video", ["wave"], {
        provider: "openrouter",
        image: [URL_IMG],
        endImage: URL_IMG,
        generateAudio,
        async: true,
      });
      expect(plan.args).toEqual([
        "--prompt",
        "wave",
        "--image-url",
        URL_IMG,
        "--last-frame-url",
        URL_IMG,
        ...(generateAudio === undefined
          ? []
          : [generateAudio ? "--generate-audio" : "--no-generate-audio"]),
      ]);
    },
  );

  it.each([
    [
      "OpenRouter with multiple first frames",
      "video",
      { provider: "openrouter", image: [URL_IMG, URL_IMG] },
    ],
    ["a local OpenRouter first frame", "video", { provider: "openrouter", image: ["file.png"] }],
    ["no provider", "image", { ...opts }],
    ["an unknown task", "audio", { ...opts, provider: "fal" }],
    ["an unknown provider", "image", { ...opts, provider: "nope" }],
    ["a task the provider does not serve", "upscale", { ...opts, provider: "fal" }],
    ["video on openai", "video", { ...opts, provider: "openai" }],
    ["--end-image without --image", "video", { ...opts, provider: "atlas", endImage: URL_IMG }],
    [
      "--output with --async",
      "video",
      { ...opts, provider: "atlas", output: "a.mp4", async: true },
    ],
    ["a non-positive --duration", "video", { ...opts, provider: "atlas", duration: "0" }],
    [
      "lipsync on heygen without audio",
      "lipsync",
      { ...opts, provider: "heygen", video: URL_VIDEO },
    ],
    [
      "a local leonardo upscale source",
      "upscale",
      { ...opts, provider: "leonardo", image: ["a.png"] },
    ],
  ])("refuses %s with a ConfigError", (_name, task, o) => {
    expect(() => planGenerate(task, ["x"], o)).toThrow(ConfigError);
  });

  it("names each field the provider command cannot take", () => {
    expect(() =>
      planGenerate("image", ["fox"], { ...opts, provider: "openai", duration: "5" }),
    ).toThrow(/duration/);
  });

  it("does not refuse a wait timeout that came from the environment", () => {
    vi.stubEnv("MULTIX_WAIT_TIMEOUT", "60000");
    expect(() => planGenerate("image", ["fox"], { ...opts, provider: "openai" })).not.toThrow();
  });
});

describe("generate 3d", () => {
  beforeEach(() => vi.stubEnv("MULTIX_WAIT_TIMEOUT", ""));
  afterEach(() => vi.unstubAllEnvs());
  const opts = { image: [] as string[] };

  it("is served by the providers with verified 3D presets", () => {
    expect(providersFor("3d").sort()).toEqual(["atlas", "byteplus", "fal", "wavespeed"]);
  });

  it.each([
    ["atlas", "atlas 3d", ["a chair", "--ref", URL_IMG, "--async"]],
    [
      "byteplus",
      "byteplus generate-3d",
      ["--prompt", "a chair", "--input-image", URL_IMG, "--async"],
    ],
    ["wavespeed", "wavespeed 3d", ["--ref", URL_IMG, "--detach"]],
  ])("routes %s to %s", (provider, command, args) => {
    const prompt = provider === "wavespeed" ? [] : ["a chair"];
    const r = planGenerate("3d", prompt, { ...opts, provider, image: [URL_IMG], async: true });
    expect(r.plan).toMatchObject({ command, variant: "3d" });
    expect(r.plan.args).toEqual(args);
  });

  it("passes several views to byteplus as one variadic --input-image", () => {
    const r = planGenerate("3d", [], { ...opts, provider: "byteplus", image: ["a.png", "b.png"] });
    expect(r.plan.args).toEqual(["--input-image", "a.png", "b.png"]);
  });

  it("routes fal to its preset command and copies the mesh to --output", () => {
    const r = planGenerate("3d", ["a wooden chest"], {
      ...opts,
      provider: "fal",
      model: "meshy/v7.1/text-to-3d",
      output: "chest.glb",
    });
    expect(r.plan).toMatchObject({ command: "fal 3d", variant: "3d", writesOutput: false });
    expect(r.plan.args).toEqual(["a wooden chest", "--model", "meshy/v7.1/text-to-3d"]);
  });

  it("forwards --wait-timeout to wavespeed and copies the mesh to --output itself", () => {
    const r = planGenerate("3d", ["a chest"], {
      ...opts,
      provider: "wavespeed",
      output: "chest.glb",
      waitTimeout: "60000",
    });
    // wavespeed 3d refuses --output when a model returns several files, after billing.
    expect(r.plan).toMatchObject({ command: "wavespeed 3d", writesOutput: false });
    expect(r.plan.args).toEqual(["a chest", "--wait-timeout", "60000"]);
  });

  it.each(["fal", "wavespeed"])("names --image, not --ref, when %s refuses a shape", (p) => {
    const call = () =>
      planGenerate("3d", ["a chest"], {
        ...opts,
        provider: p,
        model: "tripo3d/h3.1/text-to-3d",
        image: [URL_IMG],
      });
    expect(call).toThrow(/no --image/);
    expect(call).not.toThrow(/--ref/);
  });

  const IMG = [URL_IMG];
  it.each([
    ["no prompt and no image", "fal", [], {}, /a prompt \(text-to-3D\) or --image/],
    ["no prompt and no image on atlas", "atlas", [], {}, /a prompt \(text-to-3D\) or --image/],
    ["a prompt on an image-only preset", "fal", ["a chest"], { image: IMG }, /text prompt/],
    [
      "one view on a multiview preset",
      "wavespeed",
      [],
      { image: IMG, model: "tripo3d/h3.1/multiview-to-3d" },
      /needs 2-4/,
    ],
    [
      "too many views",
      "fal",
      [],
      { image: [URL_IMG, URL_IMG], model: "tripo3d/h3.1/image-to-3d" },
      /expects 1-1/,
    ],
    [
      "a model outside the verified presets",
      "fal",
      ["a chest"],
      { model: "fal-ai/other/text-to-3d" },
      /Unsupported fal 3D preset/,
    ],
    ["an unsafe wavespeed model id", "wavespeed", ["a chest"], { model: "../x" }, /model ID/],
    ["an unknown byteplus 3D model", "byteplus", ["a chest"], { model: "seedance-2.0" }, /hyper3d/],
    [
      "text-only Hitem3d",
      "byteplus",
      ["a chest"],
      { model: "hitem3d-2-0-251223" },
      /Hitem3d 2\.0\) needs --image/,
    ],
    ["six byteplus views", "byteplus", [], { image: Array(6).fill(URL_IMG) }, /at most 5/],
    ["a video-only flag", "atlas", ["a chest"], { duration: "5" }, /--duration/],
    ["--aspect-ratio", "wavespeed", ["a chest"], { aspectRatio: "16:9" }, /--aspect-ratio/],
  ] as const)("refuses %s before any request", (_name, provider, prompt, o, message) => {
    const call = () => planGenerate("3d", [...prompt], { ...opts, provider, ...o });
    expect(call).toThrow(ConfigError);
    expect(call).toThrow(message);
  });

  it("names the providers that can when one cannot", () => {
    expect(() => planGenerate("3d", ["a chest"], { ...opts, provider: "openai" })).toThrow(
      /cannot generate 3D.*byteplus, fal, atlas, wavespeed/,
    );
  });
});

describe("copyOutput", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-generate-"));
    run.written.clear();
    vi.stubEnv("MULTIX_OUTPUT_DIR", tmp);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    run.written.clear();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("copies the saved media file to --output", () => {
    const saved = path.join(tmp, "provider-name.mp4");
    fs.writeFileSync(saved, "video");
    run.written.add(saved);
    const out = path.join(tmp, "out", "clip.mp4");
    copyOutput("video", out);
    expect(fs.readFileSync(out, "utf8")).toBe("video");
  });

  it("copies a saved 3D mesh to --output", () => {
    const saved = path.join(tmp, "fal-request.glb");
    fs.writeFileSync(saved, "mesh");
    run.written.add(saved);
    const out = path.join(tmp, "chest.glb");
    copyOutput("3d", out);
    expect(fs.readFileSync(out, "utf8")).toBe("mesh");
    expect(() => copyOutput("3d", path.join(tmp, "x.glb"))).not.toThrow();
  });

  it("copies Tripo's model_mesh, which fal 3d downloads first, not base or PBR", () => {
    const urls = fal3dResultUrls("tripo3d/h3.1/text-to-3d", {
      base_model: { url: "https://v3.fal.media/files/base.glb" },
      pbr_model: { url: "https://v3.fal.media/files/pbr.glb" },
      model_mesh: { url: "https://v3.fal.media/files/mesh.glb" },
    });
    // Saved in download order, as fal 3d does.
    for (const url of urls) {
      const saved = path.join(tmp, path.basename(url));
      fs.writeFileSync(saved, path.basename(url, ".glb"));
      run.written.add(saved);
    }
    const out = path.join(tmp, "out", "chest.glb");
    copyOutput("3d", out);
    expect(fs.readFileSync(out, "utf8")).toBe("mesh");
  });

  it("fails when the command saved no matching media", () => {
    expect(() => copyOutput("image", path.join(tmp, "x.png"))).toThrow(/saved no image/);
  });
});
