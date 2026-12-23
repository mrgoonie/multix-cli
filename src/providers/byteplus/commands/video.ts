/**
 * multix byteplus video — Seedance text-to-video (async).
 */

import path from "node:path";
import type { Command } from "commander";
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
import { BYTEPLUS_DEFAULTS, bytePlusVideoSettings, resolveBytePlusVideoModel } from "../models.js";

export function registerBytePlusVideoCommand(parent: Command): void {
  parent
    .command("video")
    .description("Generate a video from a text prompt via BytePlus Seedance")
    .requiredOption("--prompt <text>", "Text prompt")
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
    .option(
      "--aspect-ratio <r>",
      "Aspect ratio (16:9, 9:16, 1:1, ...)",
      BYTEPLUS_DEFAULTS.videoAspectRatio,
    )
    .option("--audio", "Generate an audio track (model default when omitted)")
    .option("--no-audio", "Generate no audio track")
    .option("--seed <n>", "Fixed seed")
    .option("--negative <text>", "Negative prompt")
    .option("--camera-fixed", "Lock camera (no motion)")
    .option("--async", "Submit task and exit; print taskId only")
    .option("--wait-timeout <ms>", "Poll timeout in ms", "600000")
    .option("--output <path>", "Output MP4 path")
    .option("--no-thumb", "Skip downloading the thumbnail if the API returns one")
    .option("-v, --verbose", "Verbose logging")
    .action(
      async (opts: {
        prompt: string;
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
        const client = createBytePlusClient();

        const body = buildVideoTaskBody({
          model,
          prompt: opts.prompt,
          ...settings,
          audio: opts.audio,
          seed: opts.seed ? Number.parseInt(opts.seed, 10) : undefined,
          negativePrompt: opts.negative,
          cameraFixed: opts.cameraFixed,
        });

        logger.info(
          `Submitting Seedance task (${model}, ${settings.resolution}, ${settings.duration}s)`,
        );
        const submitted = await submitVideoTask(client, body, logger);
        const taskId = submitted.id;
        logger.debug(`taskId: ${taskId}`);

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
            path.join(getOutputDir(), `byteplus-video-${taskId.slice(0, 8)}-${outputStamp()}.mp4`);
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
