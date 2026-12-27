import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _resetOutputDir } from "../../../../src/core/output-dir.js";
import { registerGenerateCommand } from "../../../../src/providers/gemini/commands/generate.js";
import { registerGeminiImageToImageCommand } from "../../../../src/providers/gemini/commands/image-to-image.js";
import { _resetGeminiKeyCooldowns } from "../../../../src/providers/gemini/key-pool.js";

const png = {
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};
const endpoint = "https://generativelanguage.googleapis.com/v1beta/models";
const request = vi.fn<typeof fetch>();
let dir: string;
let ref: string;

function runImage(...args: string[]) {
  const root = new Command().exitOverride();
  registerGenerateCommand(root);
  registerGeminiImageToImageCommand(root);
  return root.parseAsync([...args, "--prompt", "mountains", "--no-webp"], { from: "user" });
}

beforeEach(() => {
  _resetOutputDir();
  _resetGeminiKeyCooldowns();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-gemini-image-"));
  ref = path.join(dir, "reference.png");
  fs.writeFileSync(ref, Buffer.from(png.data, "base64"));
  vi.stubEnv("MULTIX_OUTPUT_DIR", dir);
  vi.stubEnv("GEMINI_API_KEY", "test-key");
  vi.stubEnv("GEMINI_IMAGE_GEN_MODEL", undefined);
  vi.stubEnv("IMAGE_GEN_MODEL", undefined);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    request
      .mockReset()
      .mockImplementation(async () =>
        Response.json({ candidates: [{ content: { parts: [{ inlineData: png }] } }] }),
      ),
  );
});

afterEach(() => {
  _resetOutputDir();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("Gemini image options", () => {
  it.each(["generate", "image-to-image"])(
    "uses Nano Banana 3 and a five-minute timeout for %s at 8K",
    async (command) => {
      const timeout = vi.spyOn(AbortSignal, "timeout");
      const refs = command === "generate" ? [] : ["--ref", ref];
      await runImage(command, ...refs, "--size", "8K", "--aspect-ratio", "21:9");
      expect(request).toHaveBeenCalledOnce();
      const [url, init] = request.mock.calls[0] ?? [];
      expect(url).toBe(`${endpoint}/gemini-nano-banana-3:generateContent`);
      expect(timeout).toHaveBeenCalledWith(300_000);
      const parts = command === "generate" ? [] : [{ inlineData: png }];
      expect(JSON.parse(String(init?.body))).toEqual({
        contents: [{ parts: [...parts, { text: "mountains" }] }],
        generationConfig: {
          responseModalities: ["IMAGE"],
          imageConfig: { aspectRatio: "21:9", imageSize: "8K" },
        },
      });
    },
  );

  it("keeps the input aspect ratio when editing without format flags and respects the image model environment", async () => {
    vi.stubEnv("GEMINI_IMAGE_GEN_MODEL", "gemini-nano-banana-2.1");
    vi.stubEnv("IMAGE_GEN_MODEL", "gemini-3.1-flash-image");
    await runImage("i2i", "--ref", ref);
    const [url, init] = request.mock.calls[0] ?? [];
    expect(url).toBe(`${endpoint}/gemini-3.1-flash-image:generateContent`);
    expect(JSON.parse(String(init?.body)).generationConfig).toEqual({
      responseModalities: ["IMAGE"],
    });
  });

  it("keeps explicit image model overrides and panoramic editing", async () => {
    vi.stubEnv("IMAGE_GEN_MODEL", "gemini-2.5-flash-image");
    await runImage(
      "i2i",
      "--ref",
      ref,
      "-m",
      "gemini-nano-banana-2.1",
      "--aspect-ratio",
      "8:1",
      "--size",
      "4K",
    );
    const [url, init] = request.mock.calls[0] ?? [];
    expect(url).toBe(`${endpoint}/gemini-nano-banana-2.1:generateContent`);
    expect(JSON.parse(String(init?.body)).generationConfig.imageConfig).toEqual({
      aspectRatio: "8:1",
      imageSize: "4K",
    });
  });

  it.each([
    ["gemini-nano-banana-2.1", "--size", "8K", /8K requires gemini-nano-banana-3/],
    ["gemini-3.1-flash-image", "--size", "8K", /8K requires gemini-nano-banana-3/],
    ["gemini-nano-banana-3", "--size", "8k", /Invalid size/],
    ["gemini-3-pro-image", "--aspect-ratio", "1:8", /does not support aspect ratio/],
    ["gemini-2.5-flash-image", "--aspect-ratio", "4:1", /does not support aspect ratio/],
    ["gemini-nano-banana-3", "--aspect-ratio", "7:1", /Invalid aspect ratio/],
    ["models/imagen-4.0-generate-001", "--size", "1K", /Imagen models/],
  ] as const)(
    "rejects %s %s %s before fetching references or requesting images",
    async (model, flag, value, message) => {
      const flags = ["--model", model, flag, value];
      await expect(runImage("generate", ...flags)).rejects.toThrow(message);
      await expect(
        runImage("i2i", "--ref", "https://example.org/image.png", ...flags),
      ).rejects.toThrow(message);
      expect(request).not.toHaveBeenCalled();
    },
  );
});
