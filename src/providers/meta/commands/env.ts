/**
 * Node-side wiring for `multix meta`: key and base URL, default models, local
 * media to data URLs, audio preparation for Muse Voice Transcribe, and output
 * saving.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { probeDuration } from "../../../agent/output-file-inspect.js";
import { runFfmpeg } from "../../../commands/media/ffmpeg-runner.js";
import { resolveKey, resolveProviderBaseUrl, resolveRoutedKey } from "../../../core/env-loader.js";
import { ValidationError } from "../../../core/errors.js";
import { downloadToFile, maxDownloadBytes } from "../../../core/http-client.js";
import {
  isHttpUrl,
  refUrl,
  resolveAudioInput,
  resolveImageInput,
  resolveVideoInput,
} from "../../../core/image-input.js";
import type { Logger } from "../../../core/logger.js";
import { getOutputDir } from "../../../core/output-dir.js";
import { outputStamp } from "../../../core/output-name.js";
import { requireKey } from "../../../core/required-key.js";
import { trackTempDir } from "../../../core/stdin-file.js";
import { checkBaseUrl, checkUrlSafety } from "../../../core/url-safety.js";
import { readWavLayout, wavBytesSource } from "../../../core/wav-chunks.js";
import { MetaClient } from "../client.js";
import {
  META_DASHBOARD_LINK,
  META_IMAGE_MODEL_ENV,
  META_MODELS,
  META_PROVIDER,
  META_ROUTING,
  META_TRANSCRIBE_LIMITS,
  META_VIDEO_MODEL_ENV,
  extFromMetaFormat,
} from "../models.js";
import type { MetaImagesResponse } from "../types.js";

/** Meta accepts input images and reference media up to 50,000,000 bytes each. */
const MAX_MEDIA_BYTES = 50_000_000;

export function metaImageModel(): string {
  return resolveKey(META_IMAGE_MODEL_ENV)?.trim() || META_MODELS.image;
}

export function metaVideoModel(): string {
  return resolveKey(META_VIDEO_MODEL_ENV)?.trim() || META_MODELS.video;
}

export function metaBaseUrlFromEnv(): string {
  return checkBaseUrl(resolveProviderBaseUrl(META_ROUTING), META_ROUTING.name);
}

export function metaApiKey(): string | undefined {
  return resolveRoutedKey(META_ROUTING);
}

export function createMetaClientFromEnv(): MetaClient {
  const apiKey = requireKey(
    "META_API_KEY",
    metaApiKey(),
    `META_API_KEY is not set. Create one at ${META_DASHBOARD_LINK}`,
  );
  return new MetaClient({ apiKey, baseUrl: metaBaseUrlFromEnv() });
}

function checkPublicUrl(url: string): void {
  try {
    checkUrlSafety(url, { provider: META_PROVIDER, action: "fetch" });
  } catch (e) {
    throw new ValidationError(e instanceof Error ? e.message : String(e));
  }
}

const sizeOpts = { softLimitBytes: 20 * 1024 * 1024, hardLimitBytes: MAX_MEDIA_BYTES };

/** A local image as a data URL, or a public http(s) URL Meta downloads itself. */
export async function metaMediaRef(
  kind: "image" | "video" | "audio",
  ref: string,
  logger?: Logger,
): Promise<string> {
  const v = ref.trim();
  if (!v) throw new ValidationError(`${kind} path or URL cannot be empty`);
  if (isHttpUrl(v)) {
    checkPublicUrl(v);
    return v;
  }
  if (!fs.existsSync(v)) throw new ValidationError(`${kind} file not found: ${v}`);
  const opts = { ...sizeOpts, ...(logger ? { logger } : {}) };
  try {
    const resolved =
      kind === "image"
        ? await resolveImageInput(v, opts)
        : kind === "video"
          ? await resolveVideoInput(v, opts)
          : await resolveAudioInput(v, opts);
    return refUrl(resolved);
  } catch (e) {
    throw new ValidationError(e instanceof Error ? e.message : String(e));
  }
}

/** Map an --output extension to a Meta output_format, or undefined when it names none. */
export function metaFormatFromPath(output: string | undefined): string | undefined {
  const ext = output ? path.extname(output).slice(1).toLowerCase() : "";
  if (ext === "png" || ext === "webp") return ext;
  if (ext === "jpg" || ext === "jpeg") return "jpeg";
  return undefined;
}

/** Image type from its magic bytes: png, jpg or webp; undefined when unknown. */
function sniffImageExt(b: Buffer): string | undefined {
  if (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (
    b.length >= 12 &&
    b.toString("ascii", 0, 4) === "RIFF" &&
    b.toString("ascii", 8, 12) === "WEBP"
  )
    return "webp";
  return undefined;
}

/** Keep the path when its extension already matches the bytes; otherwise swap in the real one. */
function withMetaExt(dest: string, ext: string): string {
  const cur = path.extname(dest).slice(1).toLowerCase();
  const same = cur === ext || (ext === "jpg" && cur === "jpeg");
  return same ? dest : `${cur ? dest.slice(0, -cur.length - 1) : dest}.${ext}`;
}

/** Write the b64 images of a response to the output dir (or --output for the first). */
export function saveMetaImages(
  res: MetaImagesResponse,
  task: "image" | "edit",
  output: string | undefined,
): string[] {
  const fallbackExt = extFromMetaFormat(res.output_format);
  const dir = getOutputDir();
  fs.mkdirSync(dir, { recursive: true });
  const stamp = outputStamp();
  const saved: string[] = [];
  res.data.forEach((item, i) => {
    if (!item.b64_json) return;
    const bytes = Buffer.from(item.b64_json, "base64");
    const ext = sniffImageExt(bytes) ?? fallbackExt;
    const dest =
      i === 0 && output
        ? withMetaExt(path.resolve(output), ext)
        : path.join(dir, `meta-${task}-${stamp}${res.data.length > 1 ? `-${i + 1}` : ""}.${ext}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
    saved.push(dest);
  });
  if (saved.length === 0) throw new ValidationError("Meta returned no image data (b64_json)");
  return saved;
}

export interface PreparedAudio {
  bytes: Uint8Array;
  filename: string;
  mime: string;
  encoding: "WAV" | "OGG_OPUS";
  /** Temp files to remove after the request. */
  cleanup: () => void;
}

export function checkMetaDownloadUrl(url: string): void {
  checkPublicUrl(url);
}

/** True for a RIFF/WAVE file of mono 16-bit integer PCM at 16 or 24 kHz. */
export function isMetaReadyWav(buf: Uint8Array): boolean {
  const layout = readWavLayout(wavBytesSource(buf));
  const f = layout?.format;
  return (
    layout?.container === "RIFF" &&
    !!f &&
    f.format_tag === 1 &&
    f.channels === 1 &&
    f.bits_per_sample === 16 &&
    (f.sample_rate === 16_000 || f.sample_rate === 24_000)
  );
}

/** True for an Ogg container whose first stream is Opus (`OggS` ... `OpusHead`). */
export function isOggOpus(head: Uint8Array): boolean {
  const ascii = Buffer.from(head.subarray(0, 64)).toString("latin1");
  return ascii.startsWith("OggS") && ascii.includes("OpusHead");
}

/** Seconds of PCM in a Meta-ready WAV, from its header (undefined when unknown). */
export function wavSeconds(head: Uint8Array, fileBytes: number): number | undefined {
  const layout = readWavLayout(wavBytesSource(head, fileBytes));
  const rate = layout?.format?.byte_rate;
  const data = layout?.data;
  if (!rate || !data) return undefined;
  const bytes =
    data.placeholder || data.declared_bytes === null
      ? fileBytes - data.offset
      : data.declared_bytes;
  return bytes / rate;
}

function readHead(file: string, bytes = 1024 * 1024): Buffer {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    return buf.subarray(0, fs.readSync(fd, buf, 0, bytes, 0));
  } finally {
    fs.closeSync(fd);
  }
}

function checkAudioLength(seconds: number | undefined): void {
  if (seconds !== undefined && seconds > META_TRANSCRIBE_LIMITS.seconds) {
    throw new ValidationError(
      `Audio is ${Math.round(seconds)} s long; Muse Voice Transcribe takes at most ${META_TRANSCRIBE_LIMITS.seconds / 60} minutes per request. Split it first (multix media split).`,
    );
  }
}

/**
 * Audio Muse Voice Transcribe accepts: mono 16-bit PCM WAV at 16/24 kHz is sent
 * as is, an Ogg Opus file (sniffed) as OGG_OPUS, anything else is converted
 * with ffmpeg to 24 kHz mono WAV (Meta's own recipe). A URL is downloaded
 * first. The temp directory is removed on exit and on Ctrl+C too.
 */
export async function prepareMetaAudio(input: string, logger: Logger): Promise<PreparedAudio> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-meta-audio-"));
  const cleanup = trackTempDir(tmp);
  try {
    let local = input.trim();
    if (isHttpUrl(local)) {
      checkPublicUrl(local);
      const ext = path.extname(new URL(local).pathname).toLowerCase() || ".bin";
      const { dest } = await downloadToFile(local, {
        dest: path.join(tmp, `input${ext.replace(/[^.a-z0-9]/g, "")}`),
        maxBytes: maxDownloadBytes(),
        validateUrl: checkPublicUrl,
      });
      local = dest;
    } else if (!fs.existsSync(local) || !fs.statSync(local).isFile()) {
      throw new ValidationError(`Audio file not found: ${local}`);
    } else {
      local = path.resolve(local);
    }
    const size = fs.statSync(local).size;
    const head = readHead(local);
    let file = local;
    let encoding: PreparedAudio["encoding"] = "WAV";
    let mime = "audio/wav";
    if (isOggOpus(head)) {
      encoding = "OGG_OPUS";
      mime = "audio/ogg";
      checkAudioLength(probeDuration(local));
    } else if (isMetaReadyWav(head)) {
      checkAudioLength(wavSeconds(head, size));
    } else {
      checkAudioLength(probeDuration(local));
      file = path.join(tmp, "converted.wav");
      logger.info("Converting audio to 24 kHz mono 16-bit WAV for Muse Voice Transcribe (ffmpeg)");
      await runFfmpeg(
        [
          "-y",
          "-i",
          local,
          "-ac",
          "1",
          "-ar",
          "24000",
          "-c:a",
          "pcm_s16le",
          "-map_metadata",
          "-1",
          file,
        ],
        { logger },
      );
      const converted = readHead(file);
      checkAudioLength(wavSeconds(converted, fs.statSync(file).size));
    }
    const bytes = fs.statSync(file).size;
    if (bytes > META_TRANSCRIBE_LIMITS.bytes) {
      throw new ValidationError(
        `Audio is ${(bytes / 1_000_000).toFixed(1)} MB; Meta accepts a request body of at most 32 MB. Split it first (multix media split).`,
      );
    }
    return { bytes: fs.readFileSync(file), filename: path.basename(file), mime, encoding, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

export function writeTextOutput(
  prefix: string,
  ext: string,
  text: string,
  output?: string,
): string {
  const dest = output
    ? path.resolve(output)
    : path.join(getOutputDir(), `${prefix}-${outputStamp()}.${ext}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, text);
  return dest;
}
