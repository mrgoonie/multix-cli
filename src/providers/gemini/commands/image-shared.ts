import type { Command } from "commander";
import { ValidationError } from "../../../core/errors.js";
import {
  ASPECT_RATIOS,
  type AspectRatio,
  IMAGE_MODEL_DEFAULT,
  IMAGE_SIZES,
  type ImageSize,
  getDefaultModel,
} from "../models.js";

interface ImageOptions {
  model?: string;
  aspectRatio?: string;
  size?: string;
}

export function addImageOptions(cmd: Command, task: "generate" | "edit"): Command {
  const ratioHelp = `Aspect ratio (${ASPECT_RATIOS.join("|")})`;
  cmd.option(
    task === "edit" ? "-m, --model <id>" : "--model <id>",
    `Gemini image model (default ${IMAGE_MODEL_DEFAULT})`,
  );
  if (task === "edit") {
    cmd.option("--aspect-ratio <ratio>", `${ratioHelp}, matches the input when omitted`);
  } else {
    cmd.option("--aspect-ratio <ratio>", ratioHelp, "1:1");
  }
  return cmd.option(
    "--size <sz>",
    `Image size (${IMAGE_SIZES.join("|")}), 8K only on gemini-nano-banana-3`,
  );
}

/** Validate before fetching reference images or spending quota. */
export function resolveImageOptions({ model: override, aspectRatio, size }: ImageOptions) {
  const model = (override ?? getDefaultModel("generate")).replace(/^models\//, "");
  if (model.startsWith("imagen-")) {
    throw new ValidationError(
      `Imagen models are no longer served on the Gemini API; use ${IMAGE_MODEL_DEFAULT} or another Nano Banana model`,
    );
  }
  if (aspectRatio !== undefined && !ASPECT_RATIOS.includes(aspectRatio as AspectRatio)) {
    throw new ValidationError(
      `Invalid aspect ratio: ${aspectRatio}. Valid: ${ASPECT_RATIOS.join(", ")}`,
    );
  }
  if (
    aspectRatio &&
    ["1:4", "1:8", "4:1", "8:1"].includes(aspectRatio) &&
    /^(gemini-2\.5-flash-image|gemini-3-pro-image)(-preview)?$/.test(model)
  ) {
    throw new ValidationError(`${model} does not support aspect ratio ${aspectRatio}`);
  }
  if (size !== undefined && !IMAGE_SIZES.includes(size as ImageSize)) {
    throw new ValidationError(`Invalid size: ${size}. Valid: ${IMAGE_SIZES.join(", ")}`);
  }
  if (size === "8K" && model !== "gemini-nano-banana-3") {
    throw new ValidationError("--size 8K requires gemini-nano-banana-3");
  }

  const imageConfig: Record<string, string> = {};
  if (aspectRatio) imageConfig.aspectRatio = aspectRatio;
  if (size) imageConfig.imageSize = size;
  return {
    model,
    generationConfig: {
      responseModalities: ["IMAGE"],
      ...(aspectRatio || size ? { imageConfig } : {}),
    },
    // Google recommends at least five minutes for high-resolution image responses.
    timeoutMs: size === "4K" || size === "8K" ? 300_000 : undefined,
  };
}
