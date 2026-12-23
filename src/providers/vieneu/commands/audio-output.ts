/**
 * Saving and checking VieNeu audio in the CLI: the requested container is
 * verified from the bytes (and the Content-Type) before a run reports
 * success, headerless pcm/ulaw keep their sample rate in the result, and a
 * streamed file is written to a `.part` file that is deleted when the stream
 * fails. Signed audio URLs are never printed.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { probeDuration } from "../../../agent/output-file-inspect.js";
import { run } from "../../../agent/run-state.js";
import { audioExtFromMime, looksLikeText, sniffAudioKind } from "../../../core/audio-kind.js";
import { ProviderError, ValidationError } from "../../../core/errors.js";
import { downloadToFile, maxDownloadBytes } from "../../../core/http-client.js";
import { getOutputDir } from "../../../core/output-dir.js";
import { outputStamp } from "../../../core/output-name.js";
import { checkUrlSafety } from "../../../core/url-safety.js";
import { VIENEU_CONTAINER, VIENEU_EXTENSIONS, type VieneuFormat } from "../models.js";

/** Content-Types VieNeu may send for each format (application/octet-stream for raw pcm). */
const MIMES: Record<VieneuFormat, readonly string[]> = {
  mp3: ["audio/mpeg", "audio/mp3"],
  wav: ["audio/wav", "audio/wave", "audio/x-wav", "audio/vnd.wave"],
  opus: ["audio/ogg", "audio/opus"],
  pcm: ["audio/pcm", "audio/l16", "application/octet-stream"],
  ulaw: ["audio/basic", "audio/x-mulaw", "audio/mulaw", "application/octet-stream"],
};

export const VIENEU_ENCODING: Partial<Record<VieneuFormat, string>> = {
  pcm: "s16le mono, no header",
  ulaw: "G.711 mu-law mono, no header",
};

export function extensionOf(file: string): string {
  return path.extname(file).slice(1).toLowerCase();
}

/** Refuse an --output whose extension names another format, before anything is sent. */
export function checkOutputExtension(output: string | undefined, format: VieneuFormat): void {
  if (!output) return;
  const ext = extensionOf(output);
  if (ext && !VIENEU_EXTENSIONS[format].includes(ext)) {
    throw new ValidationError(
      `--output ends in .${ext} but --format is ${format} (use .${VIENEU_EXTENSIONS[format].join(" or .")})`,
    );
  }
}

/** Sample rate in a WAV header (bytes 24-27), when the file has one. */
function wavSampleRate(bytes: Uint8Array): number | null {
  if (bytes.byteLength < 28) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rate = view.getUint32(24, true);
  return rate > 0 ? rate : null;
}

/**
 * Whether raw samples are really an error page. One byte proves nothing here,
 * since a sample may be any value, so the start must also decode as text.
 */
function isTextThroughout(bytes: Uint8Array): boolean {
  if (!looksLikeText(bytes)) return false;
  try {
    // stream: a character cut at the end of the slice is not an error.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, 256), {
      stream: true,
    });
    return !/[^\P{Cc}\t\r\n]/u.test(text);
  } catch {
    return false;
  }
}

export interface AudioVerdict {
  ok: boolean;
  problems: string[];
  sample_rate_hz: number | null;
}

/** Check the bytes are `format` audio: container from the first bytes, Content-Type when sent. */
export function checkVieneuAudio(
  bytes: Uint8Array,
  format: VieneuFormat,
  mime: string | null,
): AudioVerdict {
  const problems: string[] = [];
  const expected = VIENEU_CONTAINER[format];
  const raw = expected === null;
  const kind = sniffAudioKind(bytes, { frameSync: !raw });
  if (raw ? isTextThroughout(bytes) : looksLikeText(bytes))
    problems.push("the body starts like text, not audio");
  else if (raw && kind !== undefined) problems.push(`raw ${format} expected, got a ${kind} file`);
  else if (!raw && kind !== expected)
    problems.push(`${format} expected, got ${kind ?? "no recognisable audio header"}`);
  if (mime && !MIMES[format].includes(mime)) {
    problems.push(`Content-Type ${mime} does not match ${format}`);
  }
  if (format === "pcm" && bytes.byteLength % 2 !== 0) {
    problems.push("16-bit PCM with an odd byte count (truncated)");
  }
  return {
    ok: problems.length === 0,
    problems,
    sample_rate_hz: format === "wav" ? wavSampleRate(bytes) : null,
  };
}

/** Seconds of headerless audio from its size; null for container formats. */
export function rawDuration(
  format: VieneuFormat,
  bytes: number,
  sampleRate: number | null,
): number | null {
  if (!sampleRate) return null;
  if (format === "pcm") return Math.round((bytes / 2 / sampleRate) * 1000) / 1000;
  if (format === "ulaw") return Math.round((bytes / sampleRate) * 1000) / 1000;
  return null;
}

export function newOutputPath(ext: string): string {
  return path.join(getOutputDir(), `vieneu_tts_${outputStamp()}.${ext}`);
}

/** Copy the saved file to --output; returns the absolute target. */
export function copyToOutput(saved: string, output: string | undefined): string | null {
  if (!output) return null;
  const target = path.resolve(output);
  if (target === path.resolve(saved)) return target;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(saved, target);
  return target;
}

export function sha256File(file: string): string {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function durationOf(
  file: string,
  format: VieneuFormat | null,
  bytes: number,
  sampleRate: number | null,
): number | null {
  if (format === "pcm" || format === "ulaw") return rawDuration(format, bytes, sampleRate);
  return probeDuration(file) ?? null;
}

/**
 * A writer for a streamed file: chunks go to a .part file renamed only on
 * success. The file is opened by the first chunk, so a refused or dry run
 * leaves nothing behind.
 */
export class PartFile {
  readonly part: string;
  private fd: number | null = null;
  private closed = false;

  constructor(
    readonly dest: string,
    /** Zero bytes put before the first chunk, for a header that `patch` fills in. */
    private readonly headerBytes = 0,
  ) {
    this.part = `${dest}.${process.pid}-${Date.now()}.part`;
  }

  write(chunk: Uint8Array): void {
    if (this.closed) throw new Error("stream file already closed");
    if (this.fd === null) {
      fs.mkdirSync(path.dirname(this.dest), { recursive: true });
      this.fd = fs.openSync(this.part, "w");
      if (this.headerBytes > 0) fs.writeSync(this.fd, new Uint8Array(this.headerBytes));
    }
    fs.writeSync(this.fd, chunk);
  }

  /** Overwrite bytes already written, e.g. a header whose lengths were not known yet. */
  patch(offset: number, bytes: Uint8Array): void {
    if (this.fd === null) throw new Error("stream file is not open");
    fs.writeSync(this.fd, bytes, 0, bytes.byteLength, offset);
  }

  commit(): string {
    this.close();
    fs.renameSync(this.part, this.dest);
    return this.dest;
  }

  discard(): void {
    this.close();
    try {
      fs.rmSync(this.part, { force: true });
    } catch {
      // best effort: the reported error is the stream failure
    }
  }

  private close(): void {
    this.closed = true;
    if (this.fd !== null) {
      fs.closeSync(this.fd);
      this.fd = null;
    }
  }
}

const SIGNAL_EXIT = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

/** Run `work`, deleting the partial file before the run ends when a signal stops it. */
export async function discardOnSignal<T>(
  file: PartFile,
  work: () => Promise<T>,
  outcome?: typeof run.interrupted,
): Promise<T> {
  const signals = Object.keys(SIGNAL_EXIT) as Array<keyof typeof SIGNAL_EXIT>;
  const stop = (signal: keyof typeof SIGNAL_EXIT) => {
    if (outcome) run.interrupted = outcome;
    file.discard();
    process.exit(SIGNAL_EXIT[signal]);
  };
  for (const signal of signals) process.on(signal, stop);
  try {
    return await work();
  } finally {
    for (const signal of signals) process.off(signal, stop);
  }
}

/** Container formats a finished job's audio may come back in. */
const JOB_KINDS: Record<string, VieneuFormat> = { mp3: "mp3", wav: "wav", ogg: "opus" };

export interface JobAudio {
  path: string;
  bytes: number;
  format: VieneuFormat;
  mime: string | null;
  sample_rate_hz: number | null;
}

/**
 * Download a finished job's audio from its signed URL (https, public host,
 * no API key sent) and check it is audio. The URL never reaches a message.
 */
export async function downloadJobAudio(audioUrl: string, jobId: string): Promise<JobAudio> {
  const safeId = jobId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "job";
  const result = await downloadToFile(audioUrl, {
    dest: (response) => {
      const ext = audioExtFromMime(response.headers.get("content-type") ?? undefined) ?? "audio";
      return path.join(getOutputDir(), `vieneu_job_${safeId}_${outputStamp()}.${ext}`);
    },
    validateUrl: (hop) => {
      checkUrlSafety(hop, { provider: "vieneu", action: "download job audio from" });
    },
    maxBytes: maxDownloadBytes(),
    timeoutMs: 600_000,
  });
  const head = fs.readFileSync(result.dest).subarray(0, 64);
  const kind = sniffAudioKind(head);
  const format = kind ? JOB_KINDS[kind] : undefined;
  if (!format || looksLikeText(head)) {
    throw new ProviderError(
      `VieNeu job ${safeId} audio is not mp3, wav or ogg (${kind ?? "unrecognised"}); saved for inspection: ${result.dest}`,
      "vieneu",
    );
  }
  let dest = result.dest;
  const ext = format === "opus" ? "ogg" : format;
  if (extensionOf(dest) !== ext) {
    const renamed = dest.replace(/\.[^.]+$/, `.${ext}`);
    fs.renameSync(dest, renamed);
    dest = renamed;
  }
  const mime = result.contentType?.split(";")[0]?.trim().toLowerCase() || null;
  return {
    path: dest,
    bytes: result.bytes,
    format,
    mime,
    sample_rate_hz: format === "wav" ? wavSampleRate(head) : null,
  };
}
