/**
 * `multix iteracompute` — IteraCompute multi-model API gateway
 * (https://iteracompute.com): image generation, image editing, pre-flight
 * price estimation, and live model discovery on one key and balance.
 */

import type { Command } from "commander";
import { ValidationError } from "../../../core/errors.js";
import {
  type ImageFormatOpts,
  finalizeGeneratedImages,
  imageFormatOption,
  noWebpOption,
} from "../../../core/image-webp-finalize.js";
import { createLogger } from "../../../core/logger.js";
import { listIteraComputeModels } from "../client.js";
import { extractEstimateTotalUsd } from "../cost.js";
import {
  ITERACOMPUTE_IMAGE_OUTPUT_FORMATS,
  ITERACOMPUTE_MODELS_LINK,
  ITERACOMPUTE_RESPONSE_FORMATS,
  type IteraComputeImageOutputFormat,
  type IteraComputeResponseFormat,
} from "../models.js";
import { buildImageGenerationBody, buildPriceEstimateBody, parseParams } from "../request-body.js";
import {
  copyFinalizedOutput,
  createIteraComputeClientFromEnv,
  iteracomputeBaseUrlFromEnv,
  iteracomputeDefaultModel,
  resolveIteraComputeImageFile,
  saveIteraComputeImages,
} from "./env.js";

const collect = (value: string, prev: string[]) => [...prev, value];

function parsePositiveInt(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim())) {
    throw new ValidationError(`${flag} must be a positive integer, got "${raw}"`);
  }
  const n = Number.parseInt(raw, 10);
  if (n <= 0) throw new ValidationError(`${flag} must be a positive integer, got "${raw}"`);
  return n;
}

function parseIntOpt(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new ValidationError(`${flag} must be an integer, got "${raw}"`);
  }
  return Number.parseInt(raw, 10);
}

function parseOutputFormat(raw: string | undefined): IteraComputeImageOutputFormat | undefined {
  if (raw === undefined) return undefined;
  const v = raw.trim().toLowerCase();
  if ((ITERACOMPUTE_IMAGE_OUTPUT_FORMATS as readonly string[]).includes(v)) {
    return v as IteraComputeImageOutputFormat;
  }
  throw new ValidationError(
    `Invalid --format: "${raw}". Valid: ${ITERACOMPUTE_IMAGE_OUTPUT_FORMATS.join(", ")}`,
  );
}

function parseResponseFormat(raw: string | undefined): IteraComputeResponseFormat | undefined {
  if (raw === undefined) return undefined;
  const v = raw.trim().toLowerCase();
  if ((ITERACOMPUTE_RESPONSE_FORMATS as readonly string[]).includes(v)) {
    return v as IteraComputeResponseFormat;
  }
  throw new ValidationError(
    `Invalid --response-format: "${raw}". Valid: ${ITERACOMPUTE_RESPONSE_FORMATS.join(", ")}`,
  );
}

interface ImageOpts extends ImageFormatOpts {
  model?: string;
  count?: string;
  size?: string;
  quality?: string;
  aspectRatio?: string;
  area?: string;
  format?: string;
  responseFormat?: string;
  background?: string;
  seed?: string;
  param: string[];
  verbose?: boolean;
}

interface EditOpts extends ImageFormatOpts {
  image: string[];
  mask?: string;
  model?: string;
  count?: string;
  size?: string;
  quality?: string;
  format?: string;
  responseFormat?: string;
  param: string[];
  verbose?: boolean;
}

interface EstimateOpts {
  model?: string;
  prompt?: string;
  count?: string;
  size?: string;
  quality?: string;
  area?: string;
  aspectRatio?: string;
  param: string[];
}

export function registerIteraComputeCommands(program: Command): void {
  const ic = program
    .command("iteracompute")
    .description(
      "IteraCompute aggregator: pay-as-you-go image generation/editing (GPT-Image, Gemini Nano Banana, Qwen Image, MiniMax H3) and pre-flight price estimates",
    );

  ic.command("image")
    .description("Generate images via POST /v1/images/generations")
    .argument("<prompt>", "Text prompt")
    .option(
      "-m, --model <id>",
      "Model id (default ITERACOMPUTE_IMAGE_MODEL or openai/gpt-image-2.6-sunburst)",
    )
    .option("-n, --count <n>", "Number of images (model dependent, typically 1-4)")
    .option("--size <size>", "Image size, e.g. 1024x1024, 1024x1536, 1536x1024")
    .option("--quality <q>", "Quality tier, e.g. auto, low, medium, high, xhigh, max")
    .option("--aspect-ratio <r>", "Aspect ratio, e.g. 16:9, 1:1 (MiniMax H3 models)")
    .option("--area <tier>", "Resolution tier: 1K, 2K or 4K (MiniMax H3 models)")
    .option(
      "--format <fmt>",
      "Provider output_format: png|jpeg|webp (explicit value keeps it; default converts to WebP)",
    )
    .option("--response-format <fmt>", "API response_format: b64_json|url")
    .option("--background <bg>", "Background: auto|opaque|transparent (GPT-Image models)")
    .option("--seed <n>", "Fixed integer seed (Qwen Image models)")
    .option(
      "--param <key=value>",
      "Extra model field sent as-is; dotted keys nest, JSON values parse (repeatable)",
      collect,
      [] as string[],
    )
    .option("--output <path>", "Save first finalized image to this path")
    .addOption(imageFormatOption())
    .addOption(noWebpOption())
    .option("-v, --verbose", "Verbose logging")
    .action(async (prompt: string, opts: ImageOpts) => {
      const logger = createLogger({ verbose: opts.verbose ?? false });
      const model = opts.model?.trim() || iteracomputeDefaultModel();
      const outputFormat = parseOutputFormat(opts.format);
      const responseFormat = parseResponseFormat(opts.responseFormat);
      const body = buildImageGenerationBody({
        model,
        prompt,
        count: parsePositiveInt(opts.count, "--count"),
        size: opts.size,
        quality: opts.quality,
        aspectRatio: opts.aspectRatio,
        area: opts.area,
        outputFormat,
        responseFormat,
        background: opts.background,
        seed: parseIntOpt(opts.seed, "--seed"),
        extra: parseParams(opts.param),
      });
      const client = createIteraComputeClientFromEnv();
      const response = await client.generateImage(body);
      const saved = await saveIteraComputeImages({
        data: response.data,
        task: "image",
        logger,
      });
      const finalImages = finalizeGeneratedImages(saved, {
        ...opts,
        logger,
        explicitProviderFormat: opts.format !== undefined,
      });
      for (const f of finalImages) logger.success(`Saved: ${f}`);
      copyFinalizedOutput(finalImages, opts.output, logger);
      console.log(`\nGenerated ${finalImages.length} image(s):`);
      for (const f of finalImages) console.log(`  ${f}`);
    });

  ic.command("edit")
    .alias("i2i")
    .description("Edit images via POST /v1/images/edits (multipart/form-data)")
    .argument("<prompt>", "Edit prompt")
    .requiredOption(
      "--image <pathOrUrl>",
      "Source image file path or https:// URL (repeatable)",
      collect,
      [] as string[],
    )
    .option("--mask <pathOrUrl>", "Optional PNG mask file path or https:// URL")
    .option(
      "-m, --model <id>",
      "Model id (default ITERACOMPUTE_IMAGE_MODEL or openai/gpt-image-2.6-sunburst)",
    )
    .option("-n, --count <n>", "Number of images (model dependent, typically 1-4)")
    .option("--size <size>", "Image size, e.g. 1024x1024")
    .option("--quality <q>", "Quality tier, e.g. auto, low, medium, high")
    .option(
      "--format <fmt>",
      "Provider output_format: png|jpeg|webp (explicit value keeps it; default converts to WebP)",
    )
    .option("--response-format <fmt>", "API response_format: b64_json|url")
    .option(
      "--param <key=value>",
      "Extra form field sent as-is (repeatable)",
      collect,
      [] as string[],
    )
    .option("--output <path>", "Save first finalized edited image to this path")
    .addOption(imageFormatOption())
    .addOption(noWebpOption())
    .option("-v, --verbose", "Verbose logging")
    .action(async (prompt: string, opts: EditOpts) => {
      if (!opts.image || opts.image.length === 0) {
        throw new ValidationError("At least one --image is required for iteracompute edit");
      }
      const logger = createLogger({ verbose: opts.verbose ?? false });
      const model = opts.model?.trim() || iteracomputeDefaultModel();
      const outputFormat = parseOutputFormat(opts.format);
      const responseFormat = parseResponseFormat(opts.responseFormat);
      const images = await Promise.all(opts.image.map((ref) => resolveIteraComputeImageFile(ref)));
      const mask = opts.mask ? await resolveIteraComputeImageFile(opts.mask) : undefined;
      const client = createIteraComputeClientFromEnv();
      const response = await client.editImage({
        model,
        prompt,
        images,
        mask,
        n: parsePositiveInt(opts.count, "--count"),
        size: opts.size,
        quality: opts.quality,
        outputFormat,
        responseFormat,
        extra: parseParams(opts.param),
      });
      const saved = await saveIteraComputeImages({
        data: response.data,
        task: "edit",
        logger,
      });
      const finalImages = finalizeGeneratedImages(saved, {
        ...opts,
        logger,
        explicitProviderFormat: opts.format !== undefined,
      });
      for (const f of finalImages) logger.success(`Saved: ${f}`);
      copyFinalizedOutput(finalImages, opts.output, logger);
      console.log(`\nGenerated ${finalImages.length} edited image(s):`);
      for (const f of finalImages) console.log(`  ${f}`);
    });

  ic.command("estimate")
    .description(
      "Pre-flight total USD cost estimate via POST /v1/images/price-estimate (nothing billed)",
    )
    .option(
      "-m, --model <id>",
      "Model id (default ITERACOMPUTE_IMAGE_MODEL or openai/gpt-image-2.6-sunburst)",
    )
    .option("--prompt <text>", "Prompt text to include in the estimate (default: estimate)")
    .option("-n, --count <n>", "Number of images")
    .option("--size <size>", "Image size, e.g. 1024x1024")
    .option("--quality <q>", "Quality tier")
    .option("--area <tier>", "Resolution tier: 1K, 2K or 4K")
    .option("--aspect-ratio <r>", "Aspect ratio")
    .option("--param <key=value>", "Extra estimate parameter (repeatable)", collect, [] as string[])
    .action(async (opts: EstimateOpts) => {
      const model = opts.model?.trim() || iteracomputeDefaultModel();
      const count = parsePositiveInt(opts.count, "--count");
      const body = buildPriceEstimateBody({
        model,
        prompt: opts.prompt,
        count,
        size: opts.size,
        quality: opts.quality,
        area: opts.area,
        aspectRatio: opts.aspectRatio,
        extra: parseParams(opts.param),
      });
      const quote = await createIteraComputeClientFromEnv().estimateImagePrice(body);
      const parsed = extractEstimateTotalUsd(quote);
      const currency = quote.currency ?? "USD";
      const n = quote.n ?? count ?? 1;
      const display = parsed
        ? `$${parsed.usd.toFixed(4)} ${currency} (${parsed.kind}, n=${n})`
        : "unknown";
      console.log(`${quote.model ?? model}: ${display}`);
    });

  ic.command("models")
    .description("List live IteraCompute models from GET /v1/models (no key required)")
    .option("--all", "List every model in the catalog, not only image models")
    .action(async (opts: { all?: boolean }) => {
      const models = await listIteraComputeModels({
        baseUrl: iteracomputeBaseUrlFromEnv(),
        imageOnly: !opts.all,
      });
      for (const m of models) {
        const endpoints = m.model_disclosure?.request_contract?.gateway_endpoints ?? [];
        console.log(`${m.id}\t${endpoints.join(",")}`);
      }
      console.error(`${models.length} models. Catalog & rates: ${ITERACOMPUTE_MODELS_LINK}`);
    });
}
