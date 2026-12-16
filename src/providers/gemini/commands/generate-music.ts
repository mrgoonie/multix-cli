/**
 * multix gemini generate-music — music with Google Lyria over the Interactions API.
 *
 * `lyria-3-clip-preview` (default) returns a 30-second MP3 clip; `lyria-3.5`
 * a full song (MP3, or WAV with --output-format wav); `lyria-4` (paid tier) a
 * 45 s to 5 min song, MP3 or WAV. Lyrics, from --lyrics or --lyrics-file, are
 * added to the prompt text; up to 10 --image references steer the mood on
 * the 3.x models. lyria-4 takes one instrumental --audio reference and edits
 * an earlier lyria-4 song with --previous-interaction-id (each turn billed).
 * One request per run, billed per song, never re-sent on a timeout.
 *
 * The request is a stored background interaction: its id is printed and saved
 * before polling, so `multix gemini music-status <id> --download` resumes a
 * timed-out, interrupted or `--no-wait` run without paying for another song.
 *
 * multix gemini music-status <interactionId> — inspect or resume one with GET
 * requests only. Prints a JSON summary (no audio bytes); --wait polls to a
 * terminal status; --download waits if needed and saves the audio. stdout
 * carries only the result; progress and hints go to stderr.
 */

import fs from "node:fs";
import type { Command } from "commander";
import { nameJob } from "../../../agent/run-state.js";
import { ProviderJobFailedError, ValidationError } from "../../../core/errors.js";
import { createLogger } from "../../../core/logger.js";
import {
  LYRIA_INTERACTION,
  MUSIC_DEFAULT_WAIT_MS,
  generateGeminiMusic,
  musicResumeCommand,
  saveMusic,
} from "../generators/music.js";
import {
  LYRIA_AUDIO_MODES,
  LYRIA_MAX_IMAGES,
  LYRIA_MODELS,
  type LyriaAudioMode,
  MUSIC_OUTPUT_FORMATS,
  type MusicOutputFormat,
  isLyriaInteraction,
  parseLyriaInteraction,
  summarizeLyriaInteraction,
} from "../lyria.js";
import { getDefaultModel } from "../models.js";
import { findInteractionKey, waitForInteraction } from "../omni-flow.js";
import { type Interaction, isTerminalInteraction } from "../omni.js";
import { parseWaitTimeout } from "./video-shared.js";

/** Lyrics files are read whole; this bounds a mistaken path to something huge. */
const MAX_LYRICS_FILE_BYTES = 64 * 1024;

interface GenerateMusicFlags {
  prompt?: string;
  model?: string;
  lyrics?: string;
  lyricsFile?: string;
  image: string[];
  audio?: string;
  audioMode?: string;
  previousInteractionId?: string;
  outputFormat: string;
  output?: string;
  wait?: boolean;
  waitTimeout?: string;
  verbose?: boolean;
}

interface MusicStatusFlags {
  wait?: boolean;
  download?: boolean;
  output?: string;
  waitTimeout?: string;
  verbose?: boolean;
}

const DEFAULT_WAIT = String(MUSIC_DEFAULT_WAIT_MS);

export function readLyricsFile(file: string): string {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new ValidationError(`--lyrics-file not found: ${file}`);
  if (stat.size > MAX_LYRICS_FILE_BYTES) {
    throw new ValidationError(`--lyrics-file is larger than 64 KB: ${file}`);
  }
  const buf = fs.readFileSync(file);
  if (buf.includes(0)) throw new ValidationError(`--lyrics-file is not a text file: ${file}`);
  return buf.toString("utf8").replace(/^﻿/, "");
}

export function registerGeminiGenerateMusicCommand(parent: Command): void {
  parent
    .command("generate-music")
    .description("Generate music with Google Lyria (30 s clip, full song, or lyria-4 song or edit)")
    .option("--prompt <str>", "Music description: genre, mood, instruments, structure, timing")
    .option("--model <id>", `Lyria model (${Object.keys(LYRIA_MODELS).join("|")})`)
    .option("--lyrics <str>", "Lyrics, with optional [Verse]/[Chorus] section tags")
    .option("--lyrics-file <path>", "Read the lyrics from a text file")
    .option(
      "--image <path>",
      `Reference image that steers the mood (lyria-3.x; repeatable, max ${LYRIA_MAX_IMAGES})`,
      (value: string, prev: string[]) => [...prev, value],
      [] as string[],
    )
    .option(
      "--output-format <fmt>",
      `Audio format (${MUSIC_OUTPUT_FORMATS.join("|")}; wav needs lyria-3.5 or lyria-4)`,
      "mp3",
    )
    .option(
      "--audio <path>",
      "lyria-4: one instrumental MP3/WAV reference, 3 s to about 5 min, no vocals",
    )
    .option(
      "--audio-mode <mode>",
      `How --audio is used (${LYRIA_AUDIO_MODES.join("|")}): style = a new song in its style, arrange = build on the clip and keep its timeline`,
    )
    .option(
      "--previous-interaction-id <id>",
      "lyria-4: edit this earlier lyria-4 song (describe the edit in --prompt; billed as a new song)",
    )
    .option("--output <path>", "Copy output audio to this path")
    .option("--no-wait", "Submit, print the interaction id and exit (resume with music-status)")
    .option("--wait-timeout <ms>", "How long to wait for the song, in milliseconds", DEFAULT_WAIT)
    .option("-v, --verbose", "Verbose logging")
    .action(async (opts: GenerateMusicFlags) => {
      // With --no-wait, stdout carries only the JSON result.
      const logger = createLogger({ verbose: opts.verbose ?? false, stderr: opts.wait === false });

      if (!opts.prompt?.trim()) throw new ValidationError("--prompt is required");
      if (opts.lyrics !== undefined && opts.lyricsFile !== undefined) {
        throw new ValidationError("Pass the lyrics once: --lyrics or --lyrics-file");
      }
      if (!MUSIC_OUTPUT_FORMATS.includes(opts.outputFormat as MusicOutputFormat)) {
        throw new ValidationError(
          `--output-format must be one of: ${MUSIC_OUTPUT_FORMATS.join(", ")}`,
        );
      }
      if (opts.wait === false && opts.output !== undefined) {
        throw new ValidationError(
          "--output needs the finished song; with --no-wait pass it to `music-status <id> --download`",
        );
      }
      const waitTimeoutMs = parseWaitTimeout(opts.waitTimeout);
      const lyrics = opts.lyricsFile !== undefined ? readLyricsFile(opts.lyricsFile) : opts.lyrics;

      const result = await generateGeminiMusic({
        model: opts.model ?? getDefaultModel("generate-music"),
        prompt: opts.prompt,
        lyrics,
        imagePaths: opts.image,
        ...(opts.audio !== undefined ? { audioPath: opts.audio } : {}),
        ...(opts.audioMode !== undefined ? { audioMode: opts.audioMode as LyriaAudioMode } : {}),
        ...(opts.previousInteractionId !== undefined
          ? { previousInteractionId: opts.previousInteractionId }
          : {}),
        outputFormat: opts.outputFormat as MusicOutputFormat,
        output: opts.output,
        wait: opts.wait !== false,
        waitTimeoutMs,
        logger,
      });

      if (!result.generatedAudio) {
        console.log(
          JSON.stringify(
            {
              interaction_id: result.interactionId,
              status: result.status ?? "in_progress",
              ...(result.recordPath ? { session: result.recordPath } : {}),
              resume: result.interactionId ? musicResumeCommand(result.interactionId) : undefined,
            },
            null,
            2,
          ),
        );
        return;
      }
      console.log(`\nGenerated music: ${result.generatedAudio}`);
      if (result.lyricsFile) console.log(`Lyrics/structure: ${result.lyricsFile}`);
      if (result.interactionId) console.log(`Interaction: ${result.interactionId}`);
    });

  parent
    .command("music-status <interactionId>")
    .description(
      "Get a Gemini Lyria music interaction's status; --wait/--download to resume it (GET only, no new song)",
    )
    .option("--wait", "Poll until the interaction reaches a terminal status")
    .option("--download", "Wait for the song if needed, then save it")
    .option("--output <path>", "Copy the saved audio to this path")
    .option("--wait-timeout <ms>", "Polling timeout in milliseconds", DEFAULT_WAIT)
    .option("-v, --verbose", "Verbose logging")
    .action(async (interactionId: string, opts: MusicStatusFlags) => {
      const logger = createLogger({ verbose: opts.verbose ?? false, stderr: true });
      const waitTimeoutMs = parseWaitTimeout(opts.waitTimeout);
      if (opts.output !== undefined && !opts.download) {
        throw new ValidationError("--output needs --download");
      }
      // Name the job read here, so a failed read still joins its operation.
      nameJob(interactionId);
      const found = await findInteractionKey(interactionId, logger, { kind: LYRIA_INTERACTION });
      let interaction: Interaction = found.interaction;
      const id = String(interaction.id ?? interactionId);
      if (!isLyriaInteraction(interaction)) {
        throw new ValidationError(
          `Interaction ${id} is a ${interaction.model} interaction, not Lyria music; use the command that created it`,
        );
      }

      if ((opts.wait || opts.download) && !isTerminalInteraction(interaction.status)) {
        interaction = await waitForInteraction(id, found.apiKey, waitTimeoutMs, logger, undefined, {
          kind: LYRIA_INTERACTION,
        });
      }

      if (interaction.status === "completed" && opts.download) {
        const model = (interaction.model ?? "lyria").replace(/^models\//, "");
        const saved = saveMusic(parseLyriaInteraction(interaction), {
          model,
          output: opts.output,
          logger,
        });
        console.log(saved.generatedAudio);
        return;
      }

      console.log(JSON.stringify(summarizeLyriaInteraction(interaction), null, 2));
      if (!isTerminalInteraction(interaction.status)) {
        logger.info(`Still running. Resume with: ${musicResumeCommand(id)}`);
      } else if (interaction.status !== "completed") {
        let detail = `Lyria interaction ${id} ${interaction.status}`;
        try {
          parseLyriaInteraction(interaction);
        } catch (e) {
          detail = `${(e as Error).message} (interaction ${id})`;
        }
        throw new ProviderJobFailedError(detail, "gemini", {
          terminal: interaction.status !== "cancelled",
        });
      }
    });
}
