/**
 * multix byteplus reference-to-video — video from image, video and audio
 * references (limits depend on the model). Each ref accepts `path[:role]`.
 */

import path from "node:path";
import type { Command } from "commander";
import { ValidationError } from "../../../core/errors.js";
import { createLogger } from "../../../core/logger.js";
import { getOutputDir } from "../../../core/output-dir.js";
import { outputStamp } from "../../../core/output-name.js";
import { maybeDownloadThumb } from "../../../core/video-thumb.js";
import { createBytePlusClient } from "../client.js";
import {
  buildVideoTaskBody,
  downloadVideo,
  missingTaskOutputError,
  submitVideoTask,
  toTaskWaitError,
  waitForVideoTask,
} from "../generators/video.js";
import {
  BYTEPLUS_DEFAULTS,
  bytePlusVideoSettings,
  findBytePlusVideoModel,
  resolveBytePlusVideoModel,
} from "../models.js";
import { resolveRefSpecs, validateRefCounts } from "../reference-input.js";

function collect(value: string, prev: string[]): string[] {
  return [...prev, value];
}

export function registerBytePlusReferenceToVideoCommand(parent: Command): void {
  parent
    .command("reference-to-video")
    .alias("r2v")
    .description(
      "Generate video from multimodal references (Seedance 2.0: up to 9 images, 3 videos, 3 audio; 2.5 and 2.6: 30/10/10; 2.5 and 2.6 Flash: 10/5/5). Say in the prompt what each one is for (Image 1, Video 1, ...). Escape a colon in a file path as \\:.",
    )
    .requiredOption("--prompt <text>", "Text prompt")
    .option(
      "--ref-image <spec>",
      "Image ref (path|url[:role]); repeatable",
      collect,
      [] as string[],
    )
    .option(
      "--ref-video <spec>",
      "Video ref (path|url[:role]); repeatable",
      collect,
      [] as string[],
    )
    .option(
      "--ref-audio <spec>",
      "Audio ref (path|url[:role]); repeatable",
      collect,
      [] as string[],
    )
    .option("-m, --model <id>", "Model id", BYTEPLUS_DEFAULTS.videoModel)
    .option(
      "--resolution <r>",
      "480p|720p|1080p|4k, by model (default 1080p, or 720p on models without it)",
    )
    .option(
      "--duration <n>",
      "Duration seconds: 4-15 (Seedance 2.0) or 4-30 (2.5, 2.6); -1 lets the model pick",
      String(BYTEPLUS_DEFAULTS.videoDuration),
    )
    .option("--aspect-ratio <r>", "Aspect ratio", BYTEPLUS_DEFAULTS.videoAspectRatio)
    .option("--audio", "Generate an audio track (model default when omitted)")
    .option("--no-audio", "Generate no audio track")
    .option("--seed <n>", "Fixed seed")
    .option("--negative <text>", "Negative prompt")
    .option("--camera-fixed", "Lock camera")
    .option("--async", "Submit task and exit")
    .option("--wait-timeout <ms>", "Poll timeout in ms", "600000")
    .option("--output <path>", "Output MP4 path")
    .option("--no-thumb", "Skip downloading the thumbnail if the API returns one")
    .option("-v, --verbose", "Verbose logging")
    .action(
      async (opts: {
        prompt: string;
        refImage: string[];
        refVideo: string[];
        refAudio: string[];
        model: string;
        resolution?: string;
        duration: string;
        aspectRatio: string;
        audio?: boolean;
        seed?: string;
        negative?: string;
        cameraFixed?: boolean;
        async?: boolean;
        waitTimeout: string;
        output?: string;
        thumb?: boolean;
        verbose?: boolean;
      }) => {
        const logger = createLogger({ verbose: opts.verbose ?? false });
        const { model, deprecation } = resolveBytePlusVideoModel(opts.model);
        if (deprecation) logger.warn(deprecation);
        const settings = bytePlusVideoSettings(model, opts);

        const specs = [
          ...opts.refImage.map((s) => ({ kind: "image" as const, spec: s })),
          ...opts.refVideo.map((s) => ({ kind: "video" as const, spec: s })),
          ...opts.refAudio.map((s) => ({ kind: "audio" as const, spec: s })),
        ];
        if (specs.length === 0) {
          throw new ValidationError(
            "At least one --ref-image / --ref-video / --ref-audio is required",
          );
        }

        validateRefCounts(specs, findBytePlusVideoModel(model)?.refs);
        const refs = await resolveRefSpecs(specs, logger);

        const client = createBytePlusClient();
        const body = buildVideoTaskBody({
          model,
          prompt: opts.prompt,
          ...settings,
          audio: opts.audio,
          seed: opts.seed ? Number.parseInt(opts.seed, 10) : undefined,
          negativePrompt: opts.negative,
          cameraFixed: opts.cameraFixed,
          references: refs,
        });

        logger.info(`Submitting r2v task (${model}, ${refs.length} refs)`);
        const submitted = await submitVideoTask(client, body, logger);
        const taskId = submitted.id;

        if (opts.async) {
          console.log(taskId);
          console.error(`Poll with: multix byteplus status ${taskId}`);
          return;
        }

        try {
          const final = await waitForVideoTask(client, taskId, {
            waitTimeoutMs: Number.parseInt(opts.waitTimeout, 10) || 600_000,
            logger,
          });
          const url = final.content?.video_url;
          if (!url) throw missingTaskOutputError(taskId, "video URL");
          const outPath =
            opts.output ??
            path.join(getOutputDir(), `byteplus-r2v-${taskId.slice(0, 8)}-${outputStamp()}.mp4`);
          await downloadVideo(url, outPath, logger);
          await maybeDownloadThumb(final, outPath, {
            skip: opts.thumb === false,
            copyTo: opts.output,
            logger,
          });
          console.log(`\nTask: ${taskId}`);
          console.log(`Saved: ${outPath}`);
        } catch (e) {
          throw toTaskWaitError(e, taskId, `multix byteplus status ${taskId} --wait --download`);
        }
      },
    );
}
