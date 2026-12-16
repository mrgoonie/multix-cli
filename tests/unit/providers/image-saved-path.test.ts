/**
 * Every image command that runs WebP finalize logs "Saved" for the file that
 * exists afterwards, never the intermediate download that finalize replaces.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/core/image-webp-finalize.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/core/image-webp-finalize.js")>();
  return {
    ...actual,
    // Stand-in for a successful cwebp run: the download is replaced by a .webp.
    finalizeGeneratedImages: (files: string[]) =>
      files.map((f) => {
        const webp = `${f.slice(0, f.length - path.extname(f).length)}.webp`;
        fs.renameSync(f, webp);
        return webp;
      }),
  };
});

const { _resetOutputDir } = await import("../../../src/core/output-dir.js");
const { createLogger } = await import("../../../src/core/logger.js");
const gemini = await import("../../../src/providers/gemini/commands/generate.js");
const geminiI2i = await import("../../../src/providers/gemini/commands/image-to-image.js");
const openai = await import("../../../src/providers/openai/commands/generate.js");
const openaiI2i = await import("../../../src/providers/openai/commands/image-to-image.js");
const leonardo = await import("../../../src/providers/leonardo/commands/generate.js");
const leonardoI2i = await import("../../../src/providers/leonardo/commands/image-to-image.js");
const cloudflare = await import("../../../src/providers/cloudflare/commands/generate.js");
const openrouter = await import("../../../src/providers/openrouter/commands/generate.js");
const openrouterI2i = await import("../../../src/providers/openrouter/commands/image-to-image.js");
const byteplus = await import("../../../src/providers/byteplus/commands/generate.js");
const byteplusI2i = await import("../../../src/providers/byteplus/commands/image-to-image.js");
const falImage = await import("../../../src/providers/fal/commands/image.js");
const replicateFlow = await import("../../../src/providers/replicate/commands/prediction-flow.js");
const runwayFlow = await import("../../../src/providers/runway/commands/task-flow.js");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const B64 = PNG.toString("base64");
const IMAGE_URL = "https://cdn.example.test/out/image.png";

/**
 * One JSON body that carries an image in the response shape of every provider
 * under test, so each command finds its own field and ignores the rest.
 */
const universalJson = {
  // gemini generateContent
  candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: B64 } }] } }],
  // openai images, byteplus seedream
  data: [{ b64_json: B64, url: IMAGE_URL }],
  // cloudflare workers ai
  success: true,
  result: { image: B64 },
  // leonardo create + poll (v1 and v2)
  sdGenerationJob: { generationId: "gen-0001" },
  generate: { generationId: "gen-0001" },
  generations_by_pk: {
    status: "COMPLETE",
    generated_images: [{ id: "img-1", url: IMAGE_URL }],
  },
  // openrouter chat completions
  choices: [{ message: { role: "assistant", images: [{ image_url: { url: IMAGE_URL } }] } }],
  // fal queue (submit, status, result)
  request_id: "0b6c1a2e-1111-2222-3333-444455556666",
  status: "COMPLETED",
  status_url: "https://queue.fal.run/fal-ai/x/requests/0b6c1a2e-1111-2222-3333-444455556666/status",
  response_url: "https://queue.fal.run/fal-ai/x/requests/0b6c1a2e-1111-2222-3333-444455556666",
  images: [{ url: IMAGE_URL }],
};

let logged: string[];
let outDir: string;
let refPath: string;

beforeEach(() => {
  logged = [];
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-image-saved-"));
  refPath = path.join(outDir, "ref.png");
  fs.writeFileSync(refPath, PNG);
  _resetOutputDir();
  vi.stubEnv("MULTIX_OUTPUT_DIR", outDir);
  vi.stubEnv("NO_COLOR", "1");
  for (const key of [
    "GEMINI_API_KEY",
    "OPENAI_API_KEY",
    "LEONARDO_API_KEY",
    "CLOUDFLARE_API_TOKEN",
    "OPENROUTER_API_KEY",
    "BYTEPLUS_API_KEY",
    "FAL_KEY",
  ]) {
    vi.stubEnv(key, "test-key-0123456789");
  }
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account-0123456789");
  for (const m of ["log", "warn", "error"] as const) {
    vi.spyOn(console, m).mockImplementation((msg?: unknown) => {
      logged.push(String(msg));
    });
  }
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith(".png")) {
      return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
    }
    return new Response(JSON.stringify(universalJson), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  _resetOutputDir();
  fs.rmSync(outDir, { recursive: true, force: true });
});

async function run(register: (c: Command) => void, argv: string[]): Promise<void> {
  const root = new Command();
  root.exitOverride();
  register(root);
  await root.parseAsync(argv, { from: "user" });
}

/** Every "Saved" line names an existing .webp, and no line names a removed download. */
function expectSavedLinesNameDeliveredFiles(): void {
  const saved = logged.filter((l) => /\bSaved:? /.test(l) && !/file\(s\)/.test(l));
  expect(saved.length).toBeGreaterThan(0);
  for (const line of saved) {
    const savedPath = line.replace(/^.*?Saved:? /, "").trim();
    expect(savedPath.endsWith(".webp"), line).toBe(true);
    expect(fs.existsSync(savedPath), line).toBe(true);
  }
  const removed = logged.join("\n").match(/\S+\.(png|jpe?g)\b/g) ?? [];
  expect(removed.filter((p) => p !== refPath && !p.startsWith("https://"))).toEqual([]);
}

describe("image commands log the delivered path after WebP finalize", () => {
  const cases: Array<[string, (c: Command) => void, string[]]> = [
    ["gemini generate", gemini.registerGenerateCommand, ["generate", "--prompt", "a fox"]],
    [
      "gemini image-to-image",
      geminiI2i.registerGeminiImageToImageCommand,
      ["image-to-image", "--prompt", "a fox"],
    ],
    [
      "openai generate",
      openai.registerOpenAIGenerateCommand,
      ["generate", "--prompt", "a fox", "--driver", "api"],
    ],
    [
      "openai image-to-image",
      openaiI2i.registerOpenAIImageToImageCommand,
      ["image-to-image", "--prompt", "a fox", "--driver", "api"],
    ],
    ["leonardo generate", leonardo.registerLeonardoGenerateCommand, ["generate", "a fox"]],
    [
      "leonardo image-to-image",
      leonardoI2i.registerLeonardoImageToImageCommand,
      // A Leonardo init image is an image id, not a file.
      ["image-to-image", "--prompt", "a fox", "--ref", "img-0001"],
    ],
    [
      "cloudflare generate",
      cloudflare.registerCloudflareGenerateCommand,
      ["generate", "--prompt", "a fox"],
    ],
    [
      "openrouter generate",
      openrouter.registerOpenRouterGenerateCommand,
      ["generate", "--prompt", "a fox"],
    ],
    [
      "openrouter image-to-image",
      openrouterI2i.registerOpenRouterImageToImageCommand,
      ["image-to-image", "--prompt", "a fox"],
    ],
    [
      "byteplus generate",
      byteplus.registerBytePlusGenerateCommand,
      ["generate", "--prompt", "a fox"],
    ],
    [
      "byteplus image-to-image",
      byteplusI2i.registerBytePlusImageToImageCommand,
      ["image-to-image", "--prompt", "a fox"],
    ],
    ["fal image", falImage.registerFalImageCommand, ["image", "a fox"]],
  ];

  for (const [name, register, argv] of cases) {
    it(name, async () => {
      const needsRef = argv[0] === "image-to-image" && !argv.includes("--ref");
      const withRef = needsRef ? [...argv, "--ref", refPath] : argv;
      await run(register, withRef);
      expectSavedLinesNameDeliveredFiles();
    });
  }
});

describe("prediction and task flows log the finalized outputs", () => {
  it("replicate reportOutputs", async () => {
    const logger = createLogger({ verbose: false });
    await replicateFlow.reportOutputs(
      { id: "pred-0001", status: "succeeded", output: [IMAGE_URL] } as never,
      { download: true, logger, finalize: (files) => files.map(renameToWebp) } as never,
    );
    expectSavedLinesNameDeliveredFiles();
  });

  it("runway reportOutputs", async () => {
    const logger = createLogger({ verbose: false });
    await runwayFlow.reportOutputs(
      { id: "task-0001", status: "SUCCEEDED", output: [IMAGE_URL] } as never,
      { download: true, logger, finalize: (files) => files.map(renameToWebp) } as never,
    );
    expectSavedLinesNameDeliveredFiles();
  });
});

function renameToWebp(f: string): string {
  const webp = `${f.slice(0, f.length - path.extname(f).length)}.webp`;
  fs.renameSync(f, webp);
  return webp;
}
