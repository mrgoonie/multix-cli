import { describe, expect, it } from "vitest";
import {
  buildImageEditForm,
  buildImageGenerationBody,
  buildPriceEstimateBody,
  parseParams,
} from "../../../../src/providers/iteracompute/request-body.js";

describe("IteraCompute request builders", () => {
  it("builds image generation payload with normalized fields and dotted --param extras", () => {
    const body = buildImageGenerationBody({
      model: "openai/gpt-image-2.6-sunburst",
      prompt: "a ceramic teapot on linen",
      count: 2,
      size: "1024x1024",
      quality: "medium",
      aspectRatio: "16:9",
      area: "2k",
      outputFormat: "png",
      responseFormat: "b64_json",
      background: "transparent",
      seed: 42,
      extra: parseParams(["style=vivid", "meta.watermark=false"]),
    });
    expect(body).toEqual({
      model: "openai/gpt-image-2.6-sunburst",
      prompt: "a ceramic teapot on linen",
      n: 2,
      size: "1024x1024",
      quality: "medium",
      aspect_ratio: "16:9",
      area: "2K",
      output_format: "png",
      response_format: "b64_json",
      background: "transparent",
      seed: 42,
      style: "vivid",
      meta: { watermark: false },
    });
  });

  it("refuses priced keys and prototype-pollution segments in --param", () => {
    for (const key of [
      "model",
      "prompt",
      "n",
      "size",
      "quality",
      "area",
      "aspect_ratio",
      "operation",
    ]) {
      expect(() =>
        buildImageGenerationBody({
          model: "openai/gpt-image-2.6-sunburst",
          prompt: "p",
          extra: { [key]: "1" },
        }),
      ).toThrow(/is priced/);
    }
    for (const bad of ["__proto__.polluted", "constructor.x", "a.prototype.b"]) {
      expect(() =>
        buildImageGenerationBody({
          model: "openai/gpt-image-2.6-sunburst",
          prompt: "p",
          extra: { [bad]: true },
        }),
      ).toThrow(/Disallowed --param/);
    }
  });

  it("builds multipart/form-data for image edits with multiple images and optional mask", () => {
    const img1 = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const img2 = new Blob([new Uint8Array([4, 5, 6])], { type: "image/jpeg" });
    const mask = new Blob([new Uint8Array([7, 8, 9])], { type: "image/png" });

    const form = buildImageEditForm({
      model: "openai/gpt-image-2.6-sunburst",
      prompt: "replace the sky",
      images: [
        { blob: img1, filename: "a.png" },
        { blob: img2, filename: "b.jpg" },
      ],
      mask: { blob: mask, filename: "mask.png" },
      n: 2,
      size: "1024x1024",
      quality: "high",
      outputFormat: "webp",
      responseFormat: "url",
      extra: { background: "opaque" },
    });

    expect(form.get("model")).toBe("openai/gpt-image-2.6-sunburst");
    expect(form.get("prompt")).toBe("replace the sky");
    expect(form.getAll("image")).toHaveLength(2);
    expect(form.get("mask")).toBeInstanceOf(File);
    expect(form.get("n")).toBe("2");
    expect(form.get("size")).toBe("1024x1024");
    expect(form.get("quality")).toBe("high");
    expect(form.get("output_format")).toBe("webp");
    expect(form.get("response_format")).toBe("url");
    expect(form.get("background")).toBe("opaque");
  });

  it("validates required inputs for generation, edit and price-estimate", () => {
    expect(() => buildImageGenerationBody({ model: " ", prompt: "p" })).toThrow(/model id/);
    expect(() => buildImageGenerationBody({ model: "m", prompt: " " })).toThrow(/prompt/);
    expect(() => buildImageGenerationBody({ model: "m", prompt: "p", count: 0 })).toThrow(
      /positive integer/,
    );
    expect(() => buildImageEditForm({ model: "m", prompt: "p", images: [] })).toThrow(/--image/);
    expect(() => parseParams(["missing-equals"])).toThrow(/key=value/);
  });

  it("builds live-compatible price-estimate body with prompt and default placeholder", () => {
    const withPrompt = buildPriceEstimateBody({
      model: "openai/gpt-image-2.6-sunburst",
      prompt: "a blue ceramic cup",
      count: 3,
      size: "1024x1024",
      quality: "medium",
    });
    expect(withPrompt).toEqual({
      model: "openai/gpt-image-2.6-sunburst",
      prompt: "a blue ceramic cup",
      n: 3,
      size: "1024x1024",
      quality: "medium",
    });
    expect("operation" in withPrompt).toBe(false);

    const defaulted = buildPriceEstimateBody({
      model: "minimax/MiniMax-H3-Image",
      area: "2k",
      aspectRatio: "16:9",
    });
    expect(defaulted).toEqual({
      model: "minimax/MiniMax-H3-Image",
      prompt: "estimate",
      area: "2K",
      aspect_ratio: "16:9",
    });
  });
});
