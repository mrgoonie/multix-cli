/**
 * Gemini Lyria music generation (Node side): reads images and lyrics files,
 * submits one stored background interaction, records its id, polls it and
 * saves the song under the extension its bytes really have.
 *
 * Billing safety (the same rules as the Omni video flow in omni-flow.ts):
 * - The submit is never re-sent on an ambiguous failure (timeout, dropped
 *   connection, gateway error): Google may already have accepted and billed
 *   the song. Only a rate-limit answer (nothing accepted) rotates keys.
 * - Once accepted, the id is printed, written to `gemini_lyria_<stamp>.json`
 *   and tracked as in flight before polling, so a timed-out, interrupted or
 *   `--no-wait` run is resumed with `gemini music-status <id> --download`
 *   (GET requests only) instead of paying for a second song.
 * - Polling stays on the key that created the interaction.
 */

import fs from "node:fs";
import path from "node:path";
import { run, trackInFlight } from "../../../agent/run-state.js";
import { PollTimeoutError } from "../../../core/async-poll.js";
import { sniffAudioKind } from "../../../core/audio-kind.js";
import {
  HttpError,
  MultixError,
  ProviderError,
  ProviderJobFailedError,
  ValidationError,
} from "../../../core/errors.js";
import type { FetchLike } from "../../../core/fetch-json.js";
import type { Logger } from "../../../core/logger.js";
import { getOutputDir } from "../../../core/output-dir.js";
import { outputStamp } from "../../../core/output-name.js";
import { NOT_SENT_CODES, UNKNOWN_REMOTE_STATE, errorCodes } from "../../../core/response-read.js";
import { createInteraction } from "../client.js";
import { withGeminiKey } from "../key-pool.js";
import { INLINE_MAX_BYTES } from "../local-files.js";
import {
  LYRIA_MAX_IMAGES,
  type LyriaImage,
  type LyriaResult,
  type MusicOutputFormat,
  buildLyriaInteractionBody,
  parseLyriaInteraction,
} from "../lyria.js";
import { type InteractionKind, interactionMaxBytes, waitForInteraction } from "../omni-flow.js";
import { type Interaction, isTerminalInteraction } from "../omni.js";
import { getMimeType } from "../task-resolver.js";

/** A background submit answers with the id at once; this only bounds a stuck connection. */
export const MUSIC_SUBMIT_TIMEOUT_MS = 120_000;
/** Default wait for a song: a full song takes minutes to compose. */
export const MUSIC_DEFAULT_WAIT_MS = 600_000;

export function musicResumeCommand(id: string): string {
  return `multix gemini music-status ${id} --download`;
}

export const LYRIA_INTERACTION: InteractionKind = {
  label: "Gemini Lyria",
  media: "song",
  resume: musicResumeCommand,
};

export interface GeminiMusicOpts {
  model: string;
  prompt: string;
  lyrics?: string;
  imagePaths?: string[];
  outputFormat: MusicOutputFormat;
  output?: string;
  /** Poll until done and save the song (default true). false: submit and return the id. */
  wait?: boolean;
  waitTimeoutMs?: number;
  logger?: Logger;
  /** Test seam; defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Test seam for the poll delay. */
  sleep?: (ms: number) => Promise<void>;
}

export interface GeminiMusicResult {
  /** Saved audio; absent with `wait: false`. */
  generatedAudio?: string;
  /** Copy written to --output, when given. */
  output?: string;
  /** Lyrics or song structure the model returned, saved next to the audio. */
  lyricsFile?: string;
  model: string;
  mimeType?: string;
  interactionId?: string;
  /** Session record holding the interaction id (never a key or audio bytes). */
  recordPath?: string;
  status?: string;
}

/** Portable session record written before polling. */
export interface LyriaSessionRecord {
  provider: "gemini";
  interaction_id: string;
  model: string;
  /** Env var of the key that owns the interaction (never its value). */
  key_alias: string;
  status: string;
  created_at: string;
  updated_at: string;
  request: Record<string, unknown>;
  output_path?: string;
  lyrics_path?: string;
  error?: string;
}

/** Read local images as base64 parts; each must be an image under the inline size limit. */
export function readLyriaImages(paths: string[]): LyriaImage[] {
  return paths.map((p) => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(p);
    } catch {
      throw new ValidationError(`Image not found: ${p}`);
    }
    if (!stat.isFile()) throw new ValidationError(`Not a file: ${p}`);
    if (stat.size > INLINE_MAX_BYTES) {
      throw new ValidationError(`Image is larger than ${INLINE_MAX_BYTES / 1024 / 1024} MB: ${p}`);
    }
    const mimeType = getMimeType(p);
    if (!mimeType.startsWith("image/")) throw new ValidationError(`Not an image file: ${p}`);
    return { mimeType, data: fs.readFileSync(p).toString("base64") };
  });
}

/**
 * A failure after the request may have reached Google: a dropped connection
 * or timeout (unless the connection was never made), or a gateway error after
 * a long generation. The song may exist and be billed, so it is not retryable.
 */
function isAmbiguousFailure(e: unknown): boolean {
  if (!(e instanceof HttpError)) return false;
  if (e.status === 0) return !errorCodes(e).some((c) => NOT_SENT_CODES.has(c));
  return e.status === 502 || e.status === 503 || e.status === 504;
}

function writeRecord(file: string, record: LyriaSessionRecord): void {
  record.updated_at = new Date().toISOString();
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
}

export async function generateGeminiMusic(opts: GeminiMusicOpts): Promise<GeminiMusicResult> {
  const { model, outputFormat, logger } = opts;
  const wait = opts.wait ?? true;
  if (!wait && opts.output !== undefined) {
    throw new ValidationError(
      "--output needs the finished song; with --no-wait pass it to `music-status <id> --download`",
    );
  }
  if ((opts.imagePaths?.length ?? 0) > LYRIA_MAX_IMAGES) {
    throw new ValidationError(
      `Lyria takes at most ${LYRIA_MAX_IMAGES} images (got ${opts.imagePaths?.length})`,
    );
  }
  const body = buildLyriaInteractionBody({
    model,
    prompt: opts.prompt,
    lyrics: opts.lyrics,
    images: readLyriaImages(opts.imagePaths ?? []),
    outputFormat,
  });
  logger?.debug(
    `Lyria model=${model} format=${outputFormat} images=${opts.imagePaths?.length ?? 0} lyrics=${opts.lyrics !== undefined}`,
  );
  const deadline = Date.now() + (opts.waitTimeoutMs ?? MUSIC_DEFAULT_WAIT_MS);

  let accepted: { apiKey: string; keyName: string; resp: Interaction };
  try {
    accepted = await withGeminiKey(
      async (apiKey, keyName) => {
        const resp = (await createInteraction(body, {
          apiKey,
          logger,
          timeoutMs: MUSIC_SUBMIT_TIMEOUT_MS,
          // A server that finishes before answering may put the song inline.
          maxBytes: interactionMaxBytes(),
          fetch: opts.fetch as FetchLike | undefined,
        })) as Interaction;
        return { apiKey, keyName, resp };
      },
      { logger },
    );
  } catch (e) {
    if (isAmbiguousFailure(e)) {
      throw new MultixError(
        `${(e as Error).message}. The music request was not re-sent: Google may still have generated and billed it. Check https://aistudio.google.com before running it again, or you may pay twice.`,
        UNKNOWN_REMOTE_STATE,
        { cause: e },
      );
    }
    throw e;
  }
  // Billed per song once accepted; recorded now so a run stopped or failed
  // from here on still shows the spent request on its receipt.
  run.postUsage.push({ tokens: {}, metrics: { "request.count": 1 }, ids: [] });

  const { apiKey, keyName } = accepted;
  let interaction = accepted.resp;
  const interactionId =
    typeof interaction?.id === "string" && interaction.id ? interaction.id : undefined;
  if (!interactionId) {
    // Without an id nothing can be polled; a finished answer is still saved.
    if (interaction?.status === "completed") {
      return saveMusic(parseLyriaInteraction(interaction), opts);
    }
    throw new ProviderError("Gemini Lyria returned no interaction id", "gemini");
  }

  const resume = musicResumeCommand(interactionId);
  trackInFlight(interactionId, resume);
  logger?.info(`Interaction ID: ${interactionId}`);
  const outDir = getOutputDir();
  const recordPath = path.join(outDir, `gemini_lyria_${outputStamp()}.json`);
  const now = new Date().toISOString();
  const record: LyriaSessionRecord = {
    provider: "gemini",
    interaction_id: interactionId,
    model,
    key_alias: keyName,
    status: interaction.status ?? "in_progress",
    created_at: now,
    updated_at: now,
    request: {
      prompt: opts.prompt,
      ...(opts.lyrics !== undefined ? { lyrics: opts.lyrics } : {}),
      output_format: outputFormat,
      ...(opts.imagePaths?.length ? { images: opts.imagePaths.map((p) => path.basename(p)) } : {}),
    },
  };
  // The song is accepted and billed: the id is shown even if the record cannot be written.
  let recorded: string | undefined;
  try {
    fs.mkdirSync(outDir, { recursive: true });
    writeRecord(recordPath, record);
    recorded = recordPath;
    logger?.info(`Session record: ${recordPath}`);
  } catch (error) {
    logger?.warn(`Could not write the session record ${recordPath}: ${(error as Error).message}`);
  }

  if (!wait) {
    logger?.info(`Resume with: ${resume}`);
    return {
      model,
      interactionId,
      status: record.status,
      ...(recorded ? { recordPath: recorded } : {}),
    };
  }

  if (!isTerminalInteraction(interaction.status)) {
    logger?.info("Generating music with Gemini Lyria (a full song takes a few minutes)...");
    try {
      interaction = await waitForInteraction(
        interactionId,
        apiKey,
        Math.max(1, deadline - Date.now()),
        (logger ?? SILENT) as Logger,
        opts.sleep,
        { kind: LYRIA_INTERACTION, fetch: opts.fetch as FetchLike | undefined },
      );
    } catch (error) {
      if (error instanceof PollTimeoutError && recorded) writeRecord(recordPath, record);
      throw error;
    }
  }

  record.status = interaction.status ?? "unknown";
  if (interaction.status !== "completed") {
    let detail: string;
    try {
      parseLyriaInteraction(interaction);
      detail = `Lyria interaction ${record.status}`;
    } catch (e) {
      detail = (e as Error).message;
    }
    record.error = detail;
    if (recorded) writeRecord(recordPath, record);
    throw new ProviderJobFailedError(`${detail} (interaction ${interactionId})`, "gemini", {
      terminal: isTerminalInteraction(interaction.status) && interaction.status !== "cancelled",
    });
  }

  const saved = saveMusic(parseLyriaInteraction(interaction), opts);
  record.output_path = saved.generatedAudio;
  if (saved.lyricsFile) record.lyrics_path = saved.lyricsFile;
  if (recorded) writeRecord(recordPath, record);
  return {
    ...saved,
    interactionId,
    status: "completed",
    ...(recorded ? { recordPath: recorded } : {}),
  };
}

const SILENT = { info() {}, debug() {}, warn() {}, success() {}, error() {} };

/**
 * Save a finished song (and any lyrics the model returned) to the output
 * directory, copying it to `opts.output`. Shared with `music-status --download`.
 */
export function saveMusic(
  result: LyriaResult,
  opts: { model: string; outputFormat?: MusicOutputFormat; output?: string; logger?: Logger },
): GeminiMusicResult & { generatedAudio: string } {
  const { logger, outputFormat } = opts;
  const bytes = Buffer.from(result.audio.data, "base64");
  if (bytes.length === 0) throw new ProviderError("Lyria returned empty audio", "gemini");
  const kind = sniffAudioKind(bytes);
  if (kind !== "mp3" && kind !== "wav") {
    throw new ProviderError(
      `Lyria returned audio that is neither MP3 nor WAV (mime ${result.audio.mimeType})`,
      "gemini",
    );
  }
  if (outputFormat && kind !== outputFormat) {
    logger?.warn(`Asked for ${outputFormat} but Lyria returned ${kind}; saved as ${kind}.`);
  }

  const stamp = outputStamp();
  const outDir = getOutputDir();
  const dest = path.join(outDir, `gemini_music_${stamp}.${kind}`);
  fs.writeFileSync(dest, bytes);
  logger?.success(`Saved: ${dest} (${(bytes.length / 1024).toFixed(1)} KB)`);

  let lyricsFile: string | undefined;
  if (result.text) {
    lyricsFile = path.join(outDir, `gemini_music_${stamp}.txt`);
    fs.writeFileSync(lyricsFile, `${result.text}\n`);
    logger?.success(`Lyrics/structure: ${lyricsFile}`);
  }

  let output: string | undefined;
  if (opts.output) {
    const ext = path.extname(opts.output).slice(1).toLowerCase();
    if (ext && ext !== kind) {
      logger?.warn(`--output ends in .${ext} but the audio is ${kind}`);
    }
    fs.mkdirSync(path.dirname(path.resolve(opts.output)), { recursive: true });
    fs.copyFileSync(dest, opts.output);
    output = opts.output;
    logger?.success(`Copied to: ${opts.output}`);
  }

  return {
    generatedAudio: dest,
    ...(output ? { output } : {}),
    ...(lyricsFile ? { lyricsFile } : {}),
    model: opts.model,
    mimeType: result.audio.mimeType,
    ...(result.id ? { interactionId: result.id } : {}),
  };
}
