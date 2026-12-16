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
import { probeDuration } from "../../../agent/output-file-inspect.js";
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
import { assertInteractionId, createInteraction } from "../client.js";
import { withGeminiKey } from "../key-pool.js";
import { INLINE_MAX_BYTES, uploadLocalFile } from "../local-files.js";
import {
  LYRIA_AUDIO_MAX_SECONDS,
  LYRIA_AUDIO_MIN_SECONDS,
  LYRIA_MAX_IMAGES,
  type LyriaAudio,
  type LyriaAudioMode,
  type LyriaImage,
  type LyriaResult,
  type MusicOutputFormat,
  buildLyriaInteractionBody,
  parseLyriaInteraction,
  validateLyriaRequest,
} from "../lyria.js";
import {
  type InteractionKind,
  findInteractionKey,
  interactionMaxBytes,
  waitForInteraction,
} from "../omni-flow.js";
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
  /** lyria-4: one instrumental MP3/WAV reference. */
  audioPath?: string;
  audioMode?: LyriaAudioMode;
  /** lyria-4: edit this stored song (a new billed turn). */
  previousInteractionId?: string;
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
  /** The song this turn edits (lyria-4). */
  parent_interaction_id?: string;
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

export interface LocalLyriaAudio {
  path: string;
  mimeType: "audio/mpeg" | "audio/wav";
  /** Base64 bytes when the file fits inline; otherwise it is uploaded at submit. */
  inline?: string;
  seconds?: number;
}

/**
 * Seconds of audio in a PCM WAV, from its fmt byte rate and the data bytes
 * the file really holds (`fileSize`), or undefined when the header is not readable.
 */
export function wavSeconds(head: Buffer, fileSize: number): number | undefined {
  if (head.length < 12 || head.toString("ascii", 0, 4) !== "RIFF") return undefined;
  let off = 12;
  let byteRate: number | undefined;
  while (off + 8 <= head.length) {
    const id = head.toString("ascii", off, off + 4);
    const size = head.readUInt32LE(off + 4);
    if (id === "fmt " && off + 16 <= head.length) byteRate = head.readUInt32LE(off + 16);
    if (id === "data") {
      if (!byteRate) return undefined;
      return Math.min(size, fileSize - off - 8) / byteRate;
    }
    off += 8 + size + (size % 2);
  }
  return undefined;
}

/**
 * Check a local audio reference before anything is sent: MP3 or WAV by its
 * bytes, and 3 s to about 307 s long when the length can be measured (WAV
 * header, else ffprobe). Google refuses clips with vocals itself
 * (`prohibited_content`); that cannot be checked locally.
 */
export function readLyriaAudio(p: string, logger?: Logger): LocalLyriaAudio {
  if (/^https?:\/\//i.test(p)) {
    throw new ValidationError(`--audio must be a local file, not a URL: ${p}`);
  }
  const stat = fs.statSync(p, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new ValidationError(`Audio not found: ${p}`);
  const head = Buffer.alloc(Math.min(stat.size, 64 * 1024));
  const fd = fs.openSync(p, "r");
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  const kind = sniffAudioKind(head);
  if (kind !== "mp3" && kind !== "wav") {
    throw new ValidationError(`--audio must be an MP3 or WAV file: ${p}`);
  }
  const seconds = (kind === "wav" ? wavSeconds(head, stat.size) : undefined) ?? probeDuration(p);
  if (seconds !== undefined) {
    if (seconds < LYRIA_AUDIO_MIN_SECONDS) {
      throw new ValidationError(
        `--audio is ${seconds.toFixed(1)} s; Lyria needs at least ${LYRIA_AUDIO_MIN_SECONDS} s`,
      );
    }
    if (seconds > LYRIA_AUDIO_MAX_SECONDS) {
      throw new ValidationError(
        `--audio is ${seconds.toFixed(0)} s; Lyria takes up to ${LYRIA_AUDIO_MAX_SECONDS} s`,
      );
    }
  } else {
    logger?.warn(
      `Could not measure ${path.basename(p)} (install ffprobe); Google refuses clips under ${LYRIA_AUDIO_MIN_SECONDS} s`,
    );
  }
  return {
    path: p,
    mimeType: kind === "mp3" ? "audio/mpeg" : "audio/wav",
    ...(stat.size <= INLINE_MAX_BYTES ? { inline: fs.readFileSync(p).toString("base64") } : {}),
    ...(seconds !== undefined ? { seconds } : {}),
  };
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
  const base = {
    model,
    prompt: opts.prompt,
    lyrics: opts.lyrics,
    outputFormat,
    ...(opts.audioMode ? { audioMode: opts.audioMode } : {}),
    ...(opts.previousInteractionId
      ? { previousInteractionId: assertInteractionId(opts.previousInteractionId) }
      : {}),
  };
  // The model's inputs are checked before any file is read or uploaded.
  validateLyriaRequest({
    ...base,
    ...(opts.imagePaths?.length
      ? { images: opts.imagePaths.map(() => ({ mimeType: "image/png", data: "" })) }
      : {}),
    ...(opts.audioPath ? { audio: { mimeType: "audio/mpeg", data: "-" } } : {}),
  });
  const images = readLyriaImages(opts.imagePaths ?? []);
  const audio = opts.audioPath ? readLyriaAudio(opts.audioPath, logger) : undefined;
  logger?.debug(
    `Lyria model=${model} format=${outputFormat} images=${images.length} audio=${audio !== undefined} lyrics=${opts.lyrics !== undefined} edit=${opts.previousInteractionId !== undefined}`,
  );
  const deadline = Date.now() + (opts.waitTimeoutMs ?? MUSIC_DEFAULT_WAIT_MS);

  // Errors of the --audio upload. The music request is only sent after the
  // upload has finished, so these never leave Google holding a song.
  const uploadFailures = new WeakSet<object>();
  const audioPartFor = async (apiKey: string): Promise<LyriaAudio | undefined> => {
    if (!audio) return undefined;
    if (audio.inline) return { mimeType: audio.mimeType, data: audio.inline };
    // A reference over the inline limit goes through the Files API of the submitting key.
    logger?.info(`Uploading ${path.basename(audio.path)} to the Gemini Files API...`);
    try {
      const ref = await uploadLocalFile(audio.path, { apiKey, ...(logger ? { logger } : {}) });
      return { mimeType: audio.mimeType, uri: ref.uri };
    } catch (e) {
      if (e && typeof e === "object") uploadFailures.add(e);
      throw e;
    }
  };

  const submit = async (apiKey: string, keyName: string) => {
    const audioPart = await audioPartFor(apiKey);
    const body = buildLyriaInteractionBody({
      ...base,
      images,
      ...(audioPart ? { audio: audioPart } : {}),
    });
    const resp = (await createInteraction(body, {
      apiKey,
      logger,
      timeoutMs: MUSIC_SUBMIT_TIMEOUT_MS,
      // A server that finishes before answering may put the song inline.
      maxBytes: interactionMaxBytes(),
      fetch: opts.fetch as FetchLike | undefined,
    })) as Interaction;
    return { apiKey, keyName, resp };
  };

  // An edit runs in the project that stored the song it edits; the lookup is GET only.
  let parent: { apiKey: string; keyName: string } | undefined;
  if (opts.previousInteractionId) {
    const found = await findInteractionKey(opts.previousInteractionId, logger ?? SILENT_LOGGER, {
      kind: LYRIA_INTERACTION,
    });
    const parentModel = found.interaction.model?.replace(/^models\//, "");
    if (parentModel && parentModel !== model) {
      throw new ValidationError(
        `Interaction ${opts.previousInteractionId} was made with ${parentModel}; edit it with --model ${parentModel}`,
      );
    }
    if (found.interaction.status !== "completed") {
      throw new ValidationError(
        `Interaction ${opts.previousInteractionId} is ${found.interaction.status ?? "not completed"}; only a completed song can be edited`,
      );
    }
    parent = { apiKey: found.apiKey, keyName: found.keyName };
  }

  let accepted: { apiKey: string; keyName: string; resp: Interaction };
  try {
    accepted = parent
      ? await submit(parent.apiKey, parent.keyName)
      : await withGeminiKey((apiKey, keyName) => submit(apiKey, keyName), { logger });
  } catch (e) {
    if (e && typeof e === "object" && uploadFailures.has(e)) {
      logger?.warn("Uploading --audio failed; the music request was not sent.");
      throw e;
    }
    if (e instanceof HttpError && [400, 403].includes(e.status) && PAID_TIER_RE.test(e.snippet)) {
      logger?.warn(
        `${model} needs a billing-enabled (paid tier) Gemini API key; nothing was generated.`,
      );
    }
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
      ...(opts.audioPath ? { audio: path.basename(opts.audioPath) } : {}),
      ...(opts.audioMode ? { audio_mode: opts.audioMode } : {}),
    },
    ...(opts.previousInteractionId ? { parent_interaction_id: opts.previousInteractionId } : {}),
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
        logger ?? SILENT_LOGGER,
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
const SILENT_LOGGER = SILENT as unknown as Logger;
/** Wording Google uses when a model needs a paid (billing-enabled) project. */
const PAID_TIER_RE = /billing|paid tier|free tier|FAILED_PRECONDITION|not available on the free/i;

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
