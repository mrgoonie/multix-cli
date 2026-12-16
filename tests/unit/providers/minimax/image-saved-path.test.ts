/**
 * The "Saved:" line names the file that exists after WebP finalize, never the
 * intermediate .png the download wrote (the finalize step removes it).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../src/core/image-webp-finalize.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../../src/core/image-webp-finalize.js")>();
  return {
    ...actual,
    // Stand-in for a successful cwebp run: the .png is replaced by a .webp.
    finalizeGeneratedImages: (files: string[]) =>
      files.map((f) => {
        const webp = f.replace(/\.png$/, ".webp");
        fs.renameSync(f, webp);
        return webp;
      }),
  };
});

const { _resetOutputDir } = await import("../../../../src/core/output-dir.js");
const { registerMinimaxGenerateCommand } = await import(
  "../../../../src/providers/minimax/commands/generate.js"
);
const { registerMinimaxImageToImageCommand } = await import(
  "../../../../src/providers/minimax/commands/image-to-image.js"
);

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
let logged: string[];
let outDir: string;

beforeEach(() => {
  logged = [];
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-minimax-saved-"));
  _resetOutputDir();
  vi.stubEnv("MULTIX_OUTPUT_DIR", outDir);
  vi.stubEnv("NO_COLOR", "1");
  vi.stubEnv("MINIMAX_API_KEY", "test-minimax-key");
  for (const m of ["log", "warn", "error"] as const) {
    vi.spyOn(console, m).mockImplementation((msg?: unknown) => {
      logged.push(String(msg));
    });
  }
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/image_generation")) {
      return new Response(
        JSON.stringify({
          data: { image_urls: ["https://cdn.example.test/a.png"] },
          base_resp: { status_code: 0, status_msg: "success" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } });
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

function expectSavedLinesNameExistingWebp(): void {
  const saved = logged.filter((l) => l.includes("Saved:"));
  expect(saved).toHaveLength(1);
  const savedPath = saved[0]?.split("Saved: ")[1] ?? "";
  expect(savedPath.endsWith(".webp")).toBe(true);
  expect(fs.existsSync(savedPath)).toBe(true);
  expect(logged.join("\n")).not.toMatch(/\.png/);
}

describe("minimax image commands log the delivered path", () => {
  it("generate logs the final .webp, not the removed .png", async () => {
    await run(registerMinimaxGenerateCommand, ["generate", "--prompt", "a fox"]);
    expectSavedLinesNameExistingWebp();
  });

  it("image-to-image logs the final .webp, not the removed .png", async () => {
    await run(registerMinimaxImageToImageCommand, [
      "image-to-image",
      "--prompt",
      "a hero",
      "--ref",
      "https://example.test/face.png",
    ]);
    expectSavedLinesNameExistingWebp();
  });
});
