import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ValidationError } from "../../../../src/core/errors.js";
import { registerOpenRouterCommands } from "../../../../src/providers/openrouter/commands/index.js";
import { OPENROUTER_VIDEOS_URL } from "../../../../src/providers/openrouter/video-client.js";

const first = "https://images.example.com/start.jpg";
const last = "https://images.example.com/end.jpg";
const reference = "https://images.example.com/a.jpg?sig=PRIVATE";
const prompt = "Slow pan";
const model = "meta/muse-video-2";
const image = (url: string) => ({ type: "image_url", image_url: { url } });
const submit = vi.fn<typeof fetch>();
let tmp: string;

async function run(...args: string[]) {
  const program = new Command().exitOverride();
  registerOpenRouterCommands(program);
  await program.parseAsync(["openrouter", ...args, "--prompt", prompt], { from: "user" });
}

function body() {
  expect(submit).toHaveBeenCalledTimes(1);
  const [url, init] = submit.mock.calls[0] ?? [];
  expect(String(url)).toBe(OPENROUTER_VIDEOS_URL);
  expect(init?.method).toBe("POST");
  return JSON.parse(String(init?.body));
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-openrouter-video-"));
  vi.stubEnv("OPENROUTER_API_KEY", "test-only");
  vi.stubEnv("OPENROUTER_VIDEO_MODEL", "");
  vi.stubEnv("OPENROUTER_FALLBACK_MODELS", "other/model");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  submit
    .mockReset()
    .mockImplementation(async () => Response.json({ id: "job-123", status: "pending" }));
  vi.stubGlobal("fetch", submit);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("openrouter image-to-video", () => {
  it("keeps the existing frame request and async job ID, leaving audio to the model", async () => {
    await run("image-to-video", "--image-url", first, "--last-frame-url", last);
    expect(body()).toEqual({
      model: "google/veo-3.1",
      prompt,
      frame_images: [
        { ...image(first), frame_type: "first_frame" },
        { ...image(last), frame_type: "last_frame" },
      ],
    });
    expect(console.log).toHaveBeenCalledWith("job-123");
  });

  it("sets false explicitly for silent single-frame video", async () => {
    await run("i2v", "--image-url", first, "--no-generate-audio");
    expect(body()).toEqual({
      model: "google/veo-3.1",
      prompt,
      generate_audio: false,
      frame_images: [{ ...image(first), frame_type: "first_frame" }],
    });
  });

  it("keeps the order of local files, signed URLs and extensionless hosted inputs", async () => {
    const file = path.join(tmp, "picture.png");
    const downloaded = path.join(tmp, "1-download");
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const jpeg = Buffer.from("ffd8ffe0", "hex");
    fs.writeFileSync(file, png);
    fs.writeFileSync(downloaded, jpeg);
    await run(
      "i2v",
      "--model",
      model,
      "--ref-image",
      file,
      "--ref-image",
      reference,
      "--ref-image",
      downloaded,
      "--generate-audio",
      "--duration",
      "8",
      "--resolution",
      "720p",
      "--aspect-ratio",
      "16:9",
      "--seed",
      "42",
    );
    expect(body()).toEqual({
      model,
      prompt,
      generate_audio: true,
      duration: 8,
      resolution: "720p",
      aspect_ratio: "16:9",
      seed: 42,
      input_references: [
        image(`data:image/png;base64,${png.toString("base64")}`),
        image(reference),
        image(`data:image/jpeg;base64,${jpeg.toString("base64")}`),
      ],
    });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("PRIVATE");
  });

  it("does not infer a first frame or an audio preference from a single reference", async () => {
    await run("i2v", "--ref-image", first, "--model", model);
    expect(body()).toEqual({ model, prompt, input_references: [image(first)] });
  });

  it.each([
    { args: [], error: /--image-url or at least one --ref-image/ },
    { args: ["--last-frame-url", last], error: /requires --image-url/ },
    { args: ["--image-url", first, "--ref-image", "missing.png"], error: /without --image-url/ },
    { args: ["--last-frame-url", last, "--ref-image", first], error: /without --image-url/ },
  ])(
    "rejects invalid combinations before reading files or submitting: $args",
    async ({ args, error }) => {
      await expect(run("i2v", ...args)).rejects.toThrow(error);
      expect(submit).not.toHaveBeenCalled();
    },
  );

  it.each([
    "",
    "http://example.com/p.png",
    "https://",
    "https://localhost/a.png",
    "https://user:pw@example.com/a",
    "data:image/png;base64,AA==",
    "file:///a.png",
    "ftp://example.com/a.png",
  ])("rejects invalid references before submitting (%s)", async (invalid) => {
    await expect(run("i2v", "--ref-image", invalid)).rejects.toThrow(ValidationError);
    expect(submit).not.toHaveBeenCalled();
  });

  it("refuses an unrecognized extensionless download without submitting", async () => {
    const file = path.join(tmp, "0-download");
    fs.writeFileSync(file, "<html>error</html>");
    await expect(run("i2v", "--ref-image", file)).rejects.toThrow(ValidationError);
    expect(submit).not.toHaveBeenCalled();
  });

  it("rejects oversized or empty local references before submitting", async () => {
    const file = path.join(tmp, "too-large.jpg");
    fs.writeFileSync(file, "");
    await expect(run("i2v", "--ref-image", file)).rejects.toThrow(/non-empty image/);
    fs.truncateSync(file, 25 * 1024 * 1024 + 1);
    await expect(run("i2v", "--ref-image", file)).rejects.toThrow(/exceeds 25MB/);
    expect(submit).not.toHaveBeenCalled();
  });

  it("keeps echoed local image bytes out of provider rejection messages", async () => {
    const file = path.join(tmp, "private.png");
    fs.writeFileSync(file, Buffer.from("89504e470d0a1a0a", "hex"));
    submit.mockImplementation(async (_url, init) => {
      const ref = JSON.parse(String(init?.body)).input_references[0].image_url.url;
      return Response.json({ error: `bad image ${ref.slice(0, 30)}` }, { status: 400 });
    });
    await expect(run("i2v", "--ref-image", file)).rejects.toMatchObject({
      message: expect.stringContaining("bad image data:[redacted]"),
      snippet: expect.not.stringContaining("iVBORw0K"),
    });
  });

  it("reports a provider rejection without retrying, falling back or dropping references", async () => {
    submit.mockImplementation(async () =>
      Response.json({ error: "unsupported references" }, { status: 400 }),
    );
    await expect(run("i2v", "--ref-image", first, "--model", model)).rejects.toThrow(
      /unsupported references/,
    );
    expect(body()).toEqual({ model, prompt, input_references: [image(first)] });
  });
});
