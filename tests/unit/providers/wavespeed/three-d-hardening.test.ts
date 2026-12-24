import { describe, expect, it, vi } from "vitest";
import {
  MODEL_CAPABILITIES,
  checkModelInput,
  findModelCapability,
} from "../../../../src/capabilities/model-registry.js";
import { ProviderError, ValidationError } from "../../../../src/core/errors.js";
import { parseWaitTimeoutMs } from "../../../../src/core/wait-timeout.js";
import { FAL_3D_PRESETS } from "../../../../src/providers/fal/three-d-models.js";
import { WaveSpeedClient } from "../../../../src/providers/wavespeed/client.js";
import {
  WAVESPEED_3D_MODELS,
  validateWaveModelId,
} from "../../../../src/providers/wavespeed/models.js";

const ticket = (method: string) => ({
  download_url: "https://cdn.wavespeed.ai/media/image.png",
  upload: { url: "https://storage.example.com/signed?token=t", method, headers: {} },
});

describe("WaveSpeedAI upload ticket", () => {
  it("refuses an upload method other than PUT or POST before sending bytes", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    const client = new WaveSpeedClient("private-key", undefined, fetcher as typeof fetch);
    await expect(client.uploadBytes(ticket("DELETE"), new Uint8Array([1]))).rejects.toBeInstanceOf(
      ProviderError,
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("accepts a lower-case put from the ticket", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 200 }));
    const client = new WaveSpeedClient("private-key", undefined, fetcher as typeof fetch);
    await expect(client.uploadBytes(ticket("put"), new Uint8Array([1]))).resolves.toBe(
      "https://cdn.wavespeed.ai/media/image.png",
    );
    const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe("PUT");
  });

  it("treats a redirect from storage as a failed upload", async () => {
    const fetcher = vi.fn(
      async () => new Response(null, { status: 302, headers: { location: "https://x.test" } }),
    );
    const client = new WaveSpeedClient("private-key", undefined, fetcher as typeof fetch);
    await expect(client.uploadBytes(ticket("PUT"), new Uint8Array([1]))).rejects.toBeInstanceOf(
      ProviderError,
    );
  });
});

describe("WaveSpeedAI model IDs", () => {
  it("rejects path traversal as a validation error", () => {
    expect(() => validateWaveModelId("a/../b")).toThrow(ValidationError);
    expect(() => validateWaveModelId("https://evil.test/x")).toThrow(ValidationError);
  });
});

describe("--wait-timeout", () => {
  it("parses a positive integer", () => {
    expect(parseWaitTimeoutMs("900000")).toBe(900_000);
  });
  it.each(["0", "-1", "abc", "1.5", "", "15m"])("rejects %j", (value) => {
    expect(() => parseWaitTimeoutMs(value)).toThrow(ValidationError);
  });
});

describe("3D model registry rows", () => {
  it("points every WaveSpeedAI 3D model at its own model page", () => {
    for (const spec of WAVESPEED_3D_MODELS) {
      expect(spec.source).toBe(`https://wavespeed.ai/models/${spec.id}`);
    }
  });

  it("names each fal preset's real output field from its schema", () => {
    const row = (id: string) =>
      MODEL_CAPABILITIES.find((m) => m.provider === "fal" && m.model === id);
    expect(row("tripo3d/h3.1/image-to-3d")?.outputs[0]?.field).toBe("model_mesh");
    expect(row("hitem3d/hi3d/v3.0/image-to-3d")?.outputs[0]?.field).toBe("model_mesh");
    expect(row("meshy/v7.1/image-to-3d")?.outputs[0]?.field).toBe("model_glb");
    expect(row("fal-ai/hunyuan-3d/v3.1/pro/image-to-3d")?.outputs[0]?.field).toBe("model_glb");
    expect(row("fal-ai/hunyuan-3d/v3.1/rapid/text-to-3d")?.outputs[0]).toMatchObject({
      field: "model_obj",
      formats: ["obj"],
    });
  });

  it("registers every 3D preset with a dated source", () => {
    const ids = [...WAVESPEED_3D_MODELS, ...FAL_3D_PRESETS].map((m) => m.id);
    for (const id of ids) {
      const rows = MODEL_CAPABILITIES.filter((m) => m.model === id && m.tasks.includes("3d"));
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(r.source?.verified_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it.each([
    ["image-to-3d", "image_url", "string"],
    ["multi-image-to-3d", "image_urls", "array"],
    ["text-to-3d", "prompt", "string"],
  ])("publishes the verified fal Meshy v7.5 %s contract", (mode, field, type) => {
    const model = `meshy/v7.5/${mode}`;
    const row = MODEL_CAPABILITIES.find((m) => m.provider === "fal" && m.model === model);
    expect(row).toMatchObject({
      command: "fal 3d",
      tasks: ["3d"],
      inputs: {
        [field]: { type, required: true, ...(field === "prompt" ? { max_length: 800 } : {}) },
      },
      outputs: [{ field: "model_glb", modality: "3d", formats: ["glb"] }],
      source: {
        url: `https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=${model}`,
        verified_at: "2026-12-21",
      },
    });
  });

  it.each([
    ["image-to-3d", { image_url: "a.png", should_texture: true, model_type: "standard" }, "mode"],
    [
      "multi-image-to-3d",
      { image_urls: ["a.png"], texture_image_urls: ["paint.png"] },
      "model_type",
    ],
    [
      "text-to-3d",
      { prompt: "a chair", mode: "full", enable_prompt_expansion: true },
      "should_texture",
    ],
  ] as const)(
    "recognizes valid fal run options for Meshy v7.5 %s only",
    (mode, input, wrongField) => {
      const cap = findModelCapability(`meshy/v7.5/${mode}`, "fal");
      if (!cap) throw new Error("Meshy v7.5 preset missing");
      expect(
        checkModelInput(cap, {
          ...input,
          enable_pbr: true,
          geometry_resolution: "2k",
          [wrongField]: true,
        }),
      ).toEqual({
        unsupported: [wrongField],
        missing: [],
        invalid: [],
      });
    },
  );
});

describe("wavespeed 3d command preflight", () => {
  async function run(args: string[]) {
    const { Command } = await import("commander");
    const { registerWaveSpeedCommands } = await import(
      "../../../../src/providers/wavespeed/commands/index.js"
    );
    const program = new Command().exitOverride();
    registerWaveSpeedCommands(program);
    return program.parseAsync(["node", "multix", "wavespeed", ...args]);
  }

  it("rejects a bad --wait-timeout and base64 output before any request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      await expect(
        run(["3d", "--ref", "https://example.com/a.png", "--wait-timeout", "15m"]),
      ).rejects.toBeInstanceOf(ValidationError);
      await expect(
        run([
          "3d",
          "--ref",
          "https://example.com/a.png",
          "--input",
          '{"enable_base64_output":true}',
        ]),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
