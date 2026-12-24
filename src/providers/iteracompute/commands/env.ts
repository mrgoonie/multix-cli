/**
 * Node-side wiring for IteraCompute: env resolution, base URL validation,
 * size-capped local/remote image loading, output saving, and pre-flight price quotes.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveKey, resolveProviderBaseUrl, resolveRoutedKey } from "../../../core/env-loader.js";
import { ProviderError, ValidationError } from "../../../core/errors.js";
import type { FetchLike } from "../../../core/fetch-json.js";
import {
  DownloadTooLargeError,
  downloadToFile,
  maxDownloadBytes,
} from "../../../core/http-client.js";
import { isHttpUrl } from "../../../core/image-input.js";
import type { Logger } from "../../../core/logger.js";
import { getOutputDir } from "../../../core/output-dir.js";
import { outputStamp } from "../../../core/output-name.js";
import { requireKey } from "../../../core/required-key.js";
import { checkBaseUrl, checkUrlSafety } from "../../../core/url-safety.js";
import { IteraComputeClient } from "../client.js";
import type { IteraComputePriceEstimateSnapshot } from "../cost.js";
import {
  DEFAULT_ITERACOMPUTE_IMAGE_MODEL,
  ITERACOMPUTE_DASHBOARD_LINK,
  ITERACOMPUTE_IMAGE_MODEL_ENV,
  ITERACOMPUTE_PROVIDER,
  ITERACOMPUTE_ROUTING,
} from "../models.js";
import { buildPriceEstimateBody, parseParams } from "../request-body.js";
import type {
  IteraComputeImageFile,
  IteraComputeImageItem,
  IteraComputeImageOperation,
} from "../types.js";

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const MAX_EDIT_IMAGE_BYTES = 50 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 300_000;
const NON_MEDIA_TYPE_RE = /^(text\/|application\/(json|xml|xhtml\+xml|problem\+json)$)/;

export function iteracomputeDefaultModel(): string {
  return resolveKey(ITERACOMPUTE_IMAGE_MODEL_ENV)?.trim() || DEFAULT_ITERACOMPUTE_IMAGE_MODEL;
}

export function iteracomputeBaseUrlFromEnv(): string {
  return checkBaseUrl(resolveProviderBaseUrl(ITERACOMPUTE_ROUTING), ITERACOMPUTE_ROUTING.name);
}

export function createIteraComputeClientFromEnv(fetchImpl?: FetchLike): IteraComputeClient {
  const apiKey = requireKey(
    "ITERACOMPUTE_API_KEY",
    resolveRoutedKey(ITERACOMPUTE_ROUTING),
    `ITERACOMPUTE_API_KEY is not set. Create one at ${ITERACOMPUTE_DASHBOARD_LINK}`,
  );
  const baseUrl = iteracomputeBaseUrlFromEnv();
  return new IteraComputeClient({ apiKey, baseUrl, fetch: fetchImpl });
}

/** Sniff PNG, JPEG, WebP, or GIF from magic bytes. Returns undefined for unknown bytes. */
export function sniffImageMime(buf: Uint8Array): string | undefined {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (
    buf.length >= 12 &&
    Buffer.from(buf.subarray(0, 4)).toString("ascii") === "RIFF" &&
    Buffer.from(buf.subarray(8, 12)).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (buf.length >= 6) {
    const sig = Buffer.from(buf.subarray(0, 6)).toString("ascii");
    if (sig === "GIF87a" || sig === "GIF89a") return "image/gif";
  }
  return undefined;
}

function extFromSniffedMime(mime: string): string {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  if (mime === "image/gif") return "gif";
  return "png";
}

function readHeaderBytes(filePath: string, length = 16): Buffer {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Load a local image file (resolving symlinks and refusing non-image files) or
 * a remote https:// image URL (validated on every redirect hop and capped by
 * both MULTIX_MAX_DOWNLOAD_MB and the 50 MB edit upload limit).
 */
export async function resolveIteraComputeImageFile(
  ref: string,
  opts: { fetch?: FetchLike } = {},
): Promise<IteraComputeImageFile> {
  const trimmed = ref.trim();
  if (!trimmed) throw new ValidationError("Image path or URL cannot be empty");
  if (isHttpUrl(trimmed)) {
    const maxBytes = Math.min(maxDownloadBytes(), MAX_EDIT_IMAGE_BYTES);
    try {
      checkUrlSafety(trimmed, { provider: ITERACOMPUTE_PROVIDER, action: "fetch" });
    } catch (e) {
      throw new ValidationError(e instanceof Error ? e.message : String(e));
    }
    const parsedUrl = new URL(trimmed);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-iteracompute-ref-"));
    try {
      const { dest } = await downloadToFile(trimmed, {
        dest: (response) => {
          const ct = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
          if (ct && NON_MEDIA_TYPE_RE.test(ct)) {
            throw new ValidationError(
              `Remote image from ${parsedUrl.hostname} returned ${ct}, not an image`,
            );
          }
          return path.join(tmpDir, "reference.bin");
        },
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
        maxBytes,
        fetch: opts.fetch,
        validateUrl: (hop) => {
          checkUrlSafety(hop, { provider: ITERACOMPUTE_PROVIDER, action: "fetch" });
        },
      });
      const bytes = await fsp.readFile(dest);
      if (bytes.length === 0) {
        throw new ValidationError(`Remote image from ${parsedUrl.hostname} is empty`);
      }
      const mime = sniffImageMime(bytes);
      if (!mime) {
        throw new ValidationError(
          `Remote image from ${parsedUrl.hostname} is not a recognized PNG, JPEG, WebP, or GIF image`,
        );
      }
      const ext = extFromSniffedMime(mime);
      const rawBase = path.posix.basename(parsedUrl.pathname);
      const filename =
        rawBase && IMAGE_MIME_BY_EXT[path.extname(rawBase).toLowerCase()]
          ? rawBase
          : `reference.${ext}`;
      return { blob: new Blob([new Uint8Array(bytes)], { type: mime }), filename };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  if (/^data:/i.test(trimmed)) {
    throw new ValidationError("Pass a local image file path or https:// URL, not a data: URI");
  }
  let abs: string;
  try {
    abs = await fsp.realpath(path.resolve(trimmed));
  } catch {
    throw new ValidationError(`File not found: ${ref}`);
  }
  const filename = path.basename(abs);
  const ext = path.extname(filename).toLowerCase();
  const allowedMime = IMAGE_MIME_BY_EXT[ext];
  if (!allowedMime) {
    throw new ValidationError(
      `Refusing to send ${ref}: not a supported image file. Allowed: ${Object.keys(IMAGE_MIME_BY_EXT).join(", ")}`,
    );
  }
  let stat: Awaited<ReturnType<typeof fsp.stat>>;
  try {
    stat = await fsp.stat(abs);
  } catch {
    throw new ValidationError(`File not found: ${ref}`);
  }
  if (!stat.isFile() || stat.size === 0) {
    throw new ValidationError(`Not a non-empty file: ${ref}`);
  }
  if (stat.size > MAX_EDIT_IMAGE_BYTES) {
    throw new ValidationError(`${ref} exceeds the 50 MB image upload limit`);
  }
  const bytes = await fsp.readFile(abs);
  const mime = sniffImageMime(bytes);
  if (!mime) {
    throw new ValidationError(
      `Refusing to send ${ref}: file bytes are not a recognized PNG, JPEG, WebP, or GIF image`,
    );
  }
  return { blob: new Blob([new Uint8Array(bytes)], { type: mime }), filename };
}

/**
 * Persist images returned by IteraCompute (`b64_json` or `url`) to `outDir`
 * with `MULTIX_MAX_DOWNLOAD_MB` enforcement, per-hop URL safety validation,
 * and magic-byte verification (never silently saving unknown bytes as `.png`).
 *
 * Does NOT copy `--output`: callers run `finalizeGeneratedImages` first, then
 * call `copyFinalizedOutput` so `--output` receives the finalized image.
 */
export async function saveIteraComputeImages(opts: {
  data: readonly IteraComputeImageItem[];
  task: "image" | "edit";
  outDir?: string;
  logger?: Logger;
  fetch?: FetchLike;
}): Promise<string[]> {
  if (opts.data.length === 0) {
    throw new ProviderError("No images in IteraCompute response", ITERACOMPUTE_PROVIDER);
  }
  // Read the cap up front so an invalid MULTIX_MAX_DOWNLOAD_MB fails before any write/download.
  const maxBytes = maxDownloadBytes();
  const outDir = opts.outDir ?? getOutputDir();
  fs.mkdirSync(outDir, { recursive: true });
  const ts = outputStamp();
  const saved: string[] = [];

  for (let i = 0; i < opts.data.length; i++) {
    const item = opts.data[i];
    if (item?.b64_json) {
      const bytes = Buffer.from(item.b64_json, "base64");
      if (bytes.length === 0) {
        throw new ProviderError(
          `IteraCompute image #${i + 1} returned empty b64_json`,
          ITERACOMPUTE_PROVIDER,
        );
      }
      if (bytes.length > maxBytes) {
        throw new DownloadTooLargeError(maxBytes, `${iteracomputeBaseUrlFromEnv()}/images`);
      }
      const mime = sniffImageMime(bytes);
      if (!mime) {
        throw new ProviderError(
          `IteraCompute image #${i + 1} is not a recognized PNG, JPEG, WebP, or GIF image`,
          ITERACOMPUTE_PROVIDER,
        );
      }
      const dest = path.join(
        outDir,
        `iteracompute-${opts.task}-${ts}-${i + 1}.${extFromSniffedMime(mime)}`,
      );
      fs.writeFileSync(dest, bytes);
      saved.push(dest);
      opts.logger?.debug(`Downloaded: ${dest}`);
    } else if (item?.url && isHttpUrl(item.url)) {
      const tmpDest = path.join(
        outDir,
        `.iteracompute-${opts.task}-${ts}-${i + 1}-${process.pid}.download`,
      );
      try {
        await downloadToFile(item.url, {
          dest: (response) => {
            const ct = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
            if (ct && NON_MEDIA_TYPE_RE.test(ct)) {
              throw new ProviderError(
                `IteraCompute image #${i + 1} URL returned ${ct}, not an image`,
                ITERACOMPUTE_PROVIDER,
              );
            }
            return tmpDest;
          },
          timeoutMs: DOWNLOAD_TIMEOUT_MS,
          maxBytes,
          fetch: opts.fetch,
          validateUrl: (hop) => {
            checkUrlSafety(hop, { provider: ITERACOMPUTE_PROVIDER });
          },
        });
        const header = readHeaderBytes(tmpDest);
        const mime = sniffImageMime(header);
        if (!mime) {
          throw new ProviderError(
            `IteraCompute image #${i + 1} download is not a recognized PNG, JPEG, WebP, or GIF image`,
            ITERACOMPUTE_PROVIDER,
          );
        }
        const dest = path.join(
          outDir,
          `iteracompute-${opts.task}-${ts}-${i + 1}.${extFromSniffedMime(mime)}`,
        );
        fs.renameSync(tmpDest, dest);
        saved.push(dest);
        opts.logger?.debug(`Downloaded: ${dest}`);
      } catch (err) {
        fs.rmSync(tmpDest, { force: true });
        throw err;
      }
    } else {
      throw new ProviderError(
        "IteraCompute image response item has neither b64_json nor url",
        ITERACOMPUTE_PROVIDER,
      );
    }
  }

  return saved;
}

/**
 * Copy the first finalized image to `--output` after `finalizeGeneratedImages`
 * has finished (so `--output` receives the finalized WebP or original bytes).
 */
export function copyFinalizedOutput(
  finalImages: readonly string[],
  output?: string,
  logger?: Logger,
): string | undefined {
  if (!output || !finalImages[0]) return undefined;
  const target = path.resolve(output);
  if (path.resolve(finalImages[0]) !== target) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(finalImages[0], target);
  }
  logger?.success(`Copied to: ${output}`);
  return target;
}

function strOpt(options: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = options[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number") return String(value);
  }
  return undefined;
}

function intOpt(options: Record<string, unknown>, ...keys: string[]): number | undefined {
  const raw = strOpt(options, ...keys);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Fetch a live pre-flight quote from `POST /v1/images/price-estimate` for
 * `--estimate` / `--max-cost`. Never throws: failures are returned in `error`
 * so the budget estimator fails closed as "unknown".
 */
export async function fetchIteraComputePriceEstimate(opts: {
  operation: IteraComputeImageOperation;
  prompt?: string;
  options: Record<string, unknown>;
  fetchImpl?: FetchLike;
}): Promise<IteraComputePriceEstimateSnapshot> {
  const fetchedAt = new Date().toISOString();
  const model = strOpt(opts.options, "model") || iteracomputeDefaultModel();
  let source = `${ITERACOMPUTE_ROUTING.defaultUrl}/images/price-estimate`;
  try {
    const client = createIteraComputeClientFromEnv(opts.fetchImpl);
    source = `${client.baseUrl}/images/price-estimate`;
    const paramList = Array.isArray(opts.options.param)
      ? opts.options.param.filter((p): p is string => typeof p === "string")
      : [];
    const body = buildPriceEstimateBody({
      model,
      prompt: opts.prompt ?? strOpt(opts.options, "prompt"),
      count: intOpt(opts.options, "count", "n"),
      size: strOpt(opts.options, "size"),
      quality: strOpt(opts.options, "quality"),
      area: strOpt(opts.options, "area"),
      aspectRatio: strOpt(opts.options, "aspectRatio", "aspect-ratio"),
      extra: parseParams(paramList),
    });
    const response = await client.estimateImagePrice(body);
    return { fetched_at: fetchedAt, source, operation: opts.operation, response };
  } catch (error) {
    return {
      fetched_at: fetchedAt,
      source,
      operation: opts.operation,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
