import { describe, expect, it, vi } from "vitest";
import { MultixError, ProviderError, ValidationError } from "../../../../src/core/errors.js";
import {
  buildFal3dInput,
  fal3dResultUrls,
} from "../../../../src/providers/fal/commands/three-d.js";
import { WaveSpeedClient, waveOutputUrls } from "../../../../src/providers/wavespeed/client.js";
import { buildWave3dInput } from "../../../../src/providers/wavespeed/commands/index.js";
import {
  WAVESPEED_DEFAULT_3D_MODEL,
  validateWaveModelId,
} from "../../../../src/providers/wavespeed/models.js";

function data(value: unknown): Response {
  return new Response(JSON.stringify({ code: 200, message: "success", data: value }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
function makeClient(fetcher: typeof fetch) {
  return new WaveSpeedClient("private-key", "https://api.wavespeed.ai/api/v3", fetcher);
}

describe("WaveSpeedAI 3D input presets", () => {
  it("maps Seed3D image to documented image field", () => {
    expect(
      buildWave3dInput(WAVESPEED_DEFAULT_3D_MODEL, undefined, ["https://example.com/cat.png"]),
    ).toEqual({
      image: "https://example.com/cat.png",
    });
  });

  it("maps Tripo H3.1 text prompts, multiview photos and custom settings", () => {
    const text = buildWave3dInput("tripo3d/h3.1/text-to-3d", "a castle", []);
    expect(text.prompt).toBe("a castle");
    const images = buildWave3dInput("tripo3d/h3.1/multiview-to-3d", undefined, ["a.png", "b.png"], {
      quad: true,
    });
    expect(images).toEqual({ images: ["a.png", "b.png"], quad: true });
  });

  it("allows one image with Meshy multi-image but requires two with Tripo", () => {
    expect(buildWave3dInput("meshy/v7.1/multi-image-to-3d", undefined, ["a.png"]).images).toEqual([
      "a.png",
    ]);
    expect(() => buildWave3dInput("tripo3d/h3.1/multiview-to-3d", undefined, ["a.png"])).toThrow(
      ValidationError,
    );
  });

  it("rejects wrong input counts and model IDs before any upload", () => {
    expect(() => buildWave3dInput(WAVESPEED_DEFAULT_3D_MODEL, "prompt", ["a.png"])).toThrow(
      ValidationError,
    );
    expect(() =>
      buildWave3dInput(WAVESPEED_DEFAULT_3D_MODEL, undefined, ["a.png", "b.png"]),
    ).toThrow(ValidationError);
    expect(() => buildWave3dInput("missing/unknown", undefined, ["a.png"])).toThrow(
      ValidationError,
    );
    expect(() => validateWaveModelId("../../../evil")).toThrow();
  });
});

describe("fal.ai 3D presets", () => {
  it("correctly maps fal Hunyuan and Tripo model-specific input names", () => {
    expect(buildFal3dInput("fal-ai/hunyuan-3d/v3.1/pro/image-to-3d", undefined, ["a.png"])).toEqual(
      { input_image_url: "a.png" },
    );
    expect(buildFal3dInput("tripo3d/h3.1/multiview-to-3d", undefined, ["a.png", "b.png"])).toEqual({
      image_urls: ["a.png", "b.png"],
    });
  });
  it("supports Meshy one-to-four multi-images but not Tripo one-image multiview", () => {
    expect(buildFal3dInput("meshy/v7.1/multi-image-to-3d", undefined, ["a.png"])).toEqual({
      image_urls: ["a.png"],
    });
    expect(() => buildFal3dInput("tripo3d/h3.1/multiview-to-3d", undefined, ["a.png"])).toThrow(
      ValidationError,
    );
  });
  it("rejects a prompt on an image-only endpoint", () => {
    expect(() => buildFal3dInput("hitem3d/hi3d/v3.0/image-to-3d", "prompt", ["a.png"])).toThrow(
      ValidationError,
    );
  });

  it("maps one Meshy v7.5 image and keeps the explicit reference over --input", () => {
    const model = "meshy/v7.5/image-to-3d";
    const extras = { image_url: "ignored.png", enable_pbr: true };
    expect(buildFal3dInput(model, undefined, ["a.png"], extras)).toEqual({
      image_url: "a.png",
      enable_pbr: true,
    });
    expect(() => buildFal3dInput(model, undefined, [])).toThrow(/1-1 reference/);
    expect(() => buildFal3dInput(model, undefined, ["a.png", "b.png"])).toThrow(/1-1 reference/);
    expect(() => buildFal3dInput(model, "a chair", ["a.png"])).toThrow(/text prompt/);
  });

  it("accepts one to four ordered Meshy v7.5 views and refuses to drop extra views", () => {
    const model = "meshy/v7.5/multi-image-to-3d";
    const views = ["front.png", "side.png", "top.png", "back.png"];
    expect(buildFal3dInput(model, undefined, ["a.png"])).toEqual({ image_urls: ["a.png"] });
    expect(buildFal3dInput(model, undefined, views, { image_urls: [] })).toEqual({
      image_urls: views,
    });
    expect(() => buildFal3dInput(model, undefined, [])).toThrow(/1-4 reference/);
    expect(() => buildFal3dInput(model, undefined, [...views, "fifth.png"])).toThrow(
      /1-4 reference/,
    );
  });

  it("checks the Meshy v7.5 text limit in Unicode characters without changing older presets", () => {
    const model = "meshy/v7.5/text-to-3d";
    const prompt = "🪑".repeat(800);
    expect(buildFal3dInput(model, prompt, [], { prompt: "ignored" })).toEqual({ prompt });
    expect(() => buildFal3dInput(model, `${prompt}x`, [])).toThrow(/800 characters/);
    expect(() => buildFal3dInput(model, undefined, [])).toThrow(/prompt/);
    expect(() => buildFal3dInput(model, prompt, ["a.png"])).toThrow(/no --ref/);
    for (const version of ["v7", "v7.1"]) {
      expect(buildFal3dInput(`meshy/${version}/text-to-3d`, `${prompt}x`, [])).toEqual({
        prompt: `${prompt}x`,
      });
    }
  });
});

describe("fal.ai 3D result order", () => {
  const tripo = {
    rendered_image: { url: "https://v3.fal.media/files/render.webp" },
    base_model: { url: "https://v3.fal.media/files/base.glb" },
    pbr_model: { url: "https://v3.fal.media/files/pbr.glb" },
    model_mesh: { url: "https://v3.fal.media/files/mesh.glb" },
  };

  it("puts the preset's primary mesh field first for Tripo", () => {
    const urls = fal3dResultUrls("tripo3d/h3.1/image-to-3d", tripo);
    expect(urls[0]).toBe("https://v3.fal.media/files/mesh.glb");
    expect(urls).toHaveLength(4);
    expect(new Set(urls).size).toBe(4);
  });

  it("saves the Meshy v7.5 GLB first and keeps auxiliary downloads without duplicates", () => {
    const glb = { url: "https://v3.fal.media/files/model.glb" };
    const fbx = { url: "https://v3.fal.media/files/model.fbx" };
    const result = { model_urls: { fbx, glb }, model_glb: glb };
    expect(fal3dResultUrls("meshy/v7.5/image-to-3d", result)).toEqual([glb.url, fbx.url]);
  });

  it("uses model_glb for Hunyuan and keeps the scan order without a primary field", () => {
    const hunyuan = {
      thumbnail: { url: "https://v3.fal.media/files/thumb.png" },
      model_glb: { url: "https://v3.fal.media/files/h.glb" },
    };
    expect(fal3dResultUrls("fal-ai/hunyuan-3d/v3.1/pro/image-to-3d", hunyuan)[0]).toBe(
      "https://v3.fal.media/files/h.glb",
    );
    const { model_mesh: _m, ...rest } = tripo;
    expect(fal3dResultUrls("tripo3d/h3.1/image-to-3d", rest)[0]).toBe(
      "https://v3.fal.media/files/render.webp",
    );
  });
});

describe("WaveSpeedAI API transport", () => {
  it("submits once with Bearer auth to the exact documented endpoint", async () => {
    const fetcher = vi.fn(async () => data({ id: "pred_abc123", status: "created" }));
    const submitted = await makeClient(fetcher as typeof fetch).submit(
      "bytedance/seed3d-2.0/image-to-3d",
      { image: "https://example.com/cat.png" },
    );
    expect(submitted.id).toBe("pred_abc123");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe("https://api.wavespeed.ai/api/v3/bytedance/seed3d-2.0/image-to-3d");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer private-key");
  });

  it("does not retry an ambiguous paid submit after network failure", async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError("connection lost");
    });
    const err = await makeClient(fetcher as typeof fetch)
      .submit("bytedance/seed3d-2.0/image-to-3d", { image: "x" })
      .catch((error: unknown) => error);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(err).toBeInstanceOf(MultixError);
    expect((err as MultixError).code).toBe("UNKNOWN_REMOTE_STATE");
  });

  it("waits for completion by GET only and returns GLB output", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(data({ id: "pred_42", status: "created", outputs: [] }))
      .mockResolvedValueOnce(
        data({
          id: "pred_42",
          status: "completed",
          outputs: ["https://cdn.example.com/model.glb"],
        }),
      );
    const result = await makeClient(fetcher as typeof fetch).wait("pred_42", {
      timeoutMs: 90_000,
      sleep: async () => {},
    });
    expect(result.status).toBe("completed");
    expect(waveOutputUrls(result)).toEqual(["https://cdn.example.com/model.glb"]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [, init] of fetcher.mock.calls) expect(init.method).toBe("GET");
  });

  it("stops on failed prediction without resubmission", async () => {
    const fetcher = vi.fn(async () =>
      data({ id: "pred_42", status: "failed", error: "unavailable" }),
    );
    await expect(
      makeClient(fetcher as typeof fetch).wait("pred_42", { sleep: async () => {} }),
    ).rejects.toBeInstanceOf(ProviderError);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("uploads binary without forwarding the API key to signed storage", async () => {
    const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (String(url).endsWith("/media/uploads")) {
        return data({
          download_url: "https://cdn.wavespeed.ai/media/image.png",
          upload: {
            url: "https://storage.example.com/signed?token=private",
            method: "PUT",
            headers: { "Content-Type": "image/png", Authorization: "must-not-forward" },
          },
        });
      }
      return new Response(null, { status: 204 });
    });
    const client = makeClient(fetcher as typeof fetch);
    const ticket = await client.uploadTicket("image.png", 3, "image/png");
    const url = await client.uploadBytes(ticket, new Uint8Array([1, 2, 3]));
    expect(url).toBe("https://cdn.wavespeed.ai/media/image.png");
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [, storageInit] = fetcher.mock.calls[1] as unknown as [string, RequestInit];
    expect(storageInit.method).toBe("PUT");
    expect(storageInit.redirect).toBe("manual");
    expect(JSON.stringify(storageInit.headers).toLowerCase()).not.toContain("authorization");
    expect(JSON.stringify(storageInit.headers)).not.toContain("private-key");
  });

  it("rejects a local/private storage destination before sending any bytes", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    const client = makeClient(fetcher as typeof fetch);
    await expect(
      client.uploadBytes(
        {
          download_url: "https://cdn.example.com/model.png",
          upload: { url: "https://127.0.0.1/internal", method: "PUT", headers: {} },
        },
        new Uint8Array([1]),
      ),
    ).rejects.toBeInstanceOf(ProviderError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
