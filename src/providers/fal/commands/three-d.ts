/** Typed 3D presets built on the existing fal queue, upload and receipt machinery. */
import path from "node:path";
import type { Command } from "commander";
import { ProviderError, ValidationError } from "../../../core/errors.js";
import { parseJsonInput } from "../../../core/json-input.js";
import { createLogger } from "../../../core/logger.js";
import { getOutputDir } from "../../../core/output-dir.js";
import { checkUrlSafety } from "../../../core/url-safety.js";
import { parseWaitTimeoutMs } from "../../../core/wait-timeout.js";
import { createFalClient, requireFalKey } from "../client.js";
import { inspectLocalMedia, uploadLocalFile } from "../local-files.js";
import { buildReceipt, persistReceipt } from "../request-receipt.js";
import {
  downloadResultMedia,
  extractMediaUrls,
  submitAndWait,
  submitFalRequest,
} from "../run-helpers.js";

import { FAL_3D_PRESETS } from "../three-d-models.js";

export function buildFal3dInput(
  model: string,
  prompt: string | undefined,
  refs: readonly string[],
  extras: Record<string, unknown> = {},
): Record<string, unknown> {
  const preset = FAL_3D_PRESETS.find((item) => item.id === model);
  if (!preset)
    throw new ValidationError("Unsupported fal 3D preset. Use fal run for other models.");
  if (preset.mode === "text") {
    if (!prompt || refs.length) throw new ValidationError("Text-to-3D needs a prompt and no --ref");
    // OpenAPI maxLength counts Unicode code points, not UTF-16 code units.
    if (preset.maxPromptLength !== undefined && [...prompt].length > preset.maxPromptLength) {
      throw new ValidationError(
        `${model} accepts prompts up to ${preset.maxPromptLength} characters`,
      );
    }
    return { ...extras, prompt };
  }
  if (prompt) throw new ValidationError("Image-to-3D model does not take a text prompt");
  const min = preset.mode === "multi-image" && !model.startsWith("meshy/") ? 2 : 1;
  if (refs.length < min || refs.length > preset.maxImages)
    throw new ValidationError(`Model expects ${min}-${preset.maxImages} reference images`);
  return { ...extras, [preset.field]: preset.mode === "multi-image" ? [...refs] : refs[0] };
}

/**
 * Result URLs with the preset's primary mesh field first, so the first mesh
 * saved (the one `multix generate --output` copies) is that field's file,
 * not whichever mesh the result happened to list first.
 */
export function fal3dResultUrls(model: string, result: unknown): string[] {
  const preset = FAL_3D_PRESETS.find((item) => item.id === model);
  const field =
    preset && result !== null && typeof result === "object"
      ? (result as Record<string, unknown>)[preset.output]
      : undefined;
  const primary =
    field !== null && typeof field === "object" ? (field as { url?: unknown }).url : undefined;
  const urls = extractMediaUrls(result);
  return [
    ...new Set(
      typeof primary === "string" && /^https?:\/\//.test(primary) ? [primary, ...urls] : urls,
    ),
  ];
}

const collect = (value: string, previous: string[]) => [...previous, value];
export function registerFal3dCommand(parent: Command): void {
  parent
    .command("3d [prompt]")
    .description("3D via fal.ai: Tripo H3.1, Hi3D v3/v2.1, Hunyuan 3.1 and Meshy v7/v7.1/v7.5")
    .option("-m, --model <id>", "Model preset; defaults to Tripo H3.1 image/text")
    .option("--ref <path|url>", "Reference image, repeat for multi-image models", collect, [])
    .option("--input <json>", "Additional model-specific input JSON or @file.json")
    .option("--detach", "Submit and print resumable receipt")
    .option("--no-download", "Print result JSON instead of files")
    .option("--output-dir <dir>", "Destination directory")
    .option("--wait-timeout <ms>", "Polling timeout in milliseconds", "900000")
    .option("-v, --verbose", "Verbose logging")
    .action(
      async (
        prompt: string | undefined,
        opts: {
          model?: string;
          ref: string[];
          input?: string;
          detach?: boolean;
          download: boolean;
          outputDir?: string;
          waitTimeout: string;
          verbose?: boolean;
        },
      ) => {
        const model =
          opts.model ?? (opts.ref.length ? "tripo3d/h3.1/image-to-3d" : "tripo3d/h3.1/text-to-3d");
        buildFal3dInput(model, prompt, opts.ref); // reject invalid shape before upload/billing
        const waitTimeoutMs = parseWaitTimeoutMs(opts.waitTimeout);
        const logger = createLogger({ verbose: !!opts.verbose, stderr: true });
        const extra = opts.input ? parseJsonInput(opts.input) : {};
        const refs = await Promise.all(
          opts.ref.map(async (ref) => {
            if (ref.startsWith("https://")) {
              checkUrlSafety(ref, { provider: "fal", action: "fetch" });
              return ref;
            }
            if (ref.includes("://"))
              throw new ValidationError("Use a local file or https:// image URL");
            const file = await inspectLocalMedia(ref);
            if (!file.mime.startsWith("image/"))
              throw new ValidationError("fal 3D references must be images");
            return (await uploadLocalFile(ref, requireFalKey(), logger)).url;
          }),
        );
        const input = buildFal3dInput(model, prompt, refs, extra);
        const outDir = opts.outputDir ? path.resolve(opts.outputDir) : getOutputDir();
        if (opts.detach) {
          const submitted = await submitFalRequest(createFalClient(), model, input, logger);
          const receipt = persistReceipt(
            buildReceipt({
              model,
              requestId: submitted.request_id,
              status: submitted.status,
              input,
            }),
            undefined,
            logger,
          );
          console.log(JSON.stringify(receipt, null, 2));
          return;
        }
        const { requestId, result } = await submitAndWait({
          model,
          input,
          logger,
          waitTimeoutMs,
          download: opts.download,
        });
        if (opts.download === false) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        const urls = fal3dResultUrls(model, result);
        if (!urls.length)
          throw new ProviderError("fal 3D completed without downloadable media", "fal");
        const saved = await downloadResultMedia(urls, outDir, requestId, logger);
        if (!saved.length) throw new ProviderError("fal 3D download failed", "fal");
        console.log(JSON.stringify({ request_id: requestId, model, files: saved }, null, 2));
      },
    );
}
