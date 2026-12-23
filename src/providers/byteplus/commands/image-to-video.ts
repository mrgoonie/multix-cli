/**
 * multix byteplus image-to-video <image> — Seedance i2v (alias: i2v).
 */

import path from "node:path";
import type { Command } from "commander";
import { resolveImageInput } from "../../../core/image-input.js";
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
import type { ResolvedRef } from "../types.js";

export function registerBytePlusImageToVideoCommand(parent: Command): void {
  parent
    .command("image-to-video <image>")
    .alias("i2v")
    .description("Generate a video from an image (URL or local) via BytePlus Seedance")
    .requiredOption("--prompt <text>", "Motion prompt")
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
      "Aspect ratio (default 16:9; Seedance 2.5 and 2.6 always keep the first frame's ratio)",
    )
    .option("--audio", "Generate an audio track (model default when omitted)")
    .option("--no-audio", "Generate no audio track")
    .option("--seed <n>", "Fixed seed")
    .option("--negative <text>", "Negative prompt")
    .option("--camera-fixed", "Lock camera")
    .option("--last-frame <path>", "Optional last-frame image (URL or local)")
    .option("--async", "Submit task and exit")
    .option("--wait-timeout <ms>", "Poll timeout in ms", "600000")
    .option("--output <path>", "Output MP4 path")
    .option("--no-thumb", "Skip downloading the thumbnail if the API returns one")
    .option("-v, --verbose", "Verbose logging")
    .action(
      async (
        image: string,
        opts: {
          prompt: string;
          model: string;
          resolution?: string;
          duration: string;
          aspectRatio?: string;
          audio?: boolean;
          seed?: string;
          negative?: string;
          cameraFixed?: boolean;
          lastFrame?: string;
          async?: boolean;
          waitTimeout: string;
          output?: string;
          thumb?: boolean;
          verbose?: boolean;
        },
      ) => {
        const logger = createLogger({ verbose: opts.verbose ?? false });
        const { model, deprecation } = resolveBytePlusVideoModel(opts.model);
        if (deprecation) logger.warn(deprecation);
        const settings = bytePlusVideoSettings(model, opts, true);
        const client = createBytePlusClient();

        const first = await resolveImageInput(image, logger);
        const refs: ResolvedRef[] = [];
        if (opts.lastFrame) {
          const last = await resolveImageInput(opts.lastFrame, logger);
          refs.push({
            kind: "image",
            url: last.kind === "url" ? last.url : last.dataUrl,
            mime: last.kind === "data" ? last.mime : undefined,
            role: "last_frame",
          });
        }

        const body = buildVideoTaskBody({
          model,
          prompt: opts.prompt,
          ...settings,
          audio: opts.audio,
          seed: opts.seed ? Number.parseInt(opts.seed, 10) : undefined,
          negativePrompt: opts.negative,
          cameraFixed: opts.cameraFixed,
          imageInputs: [first],
          references: refs,
        });

        logger.info(`Submitting i2v task (${model})`);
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
            path.join(getOutputDir(), `byteplus-i2v-${taskId.slice(0, 8)}-${outputStamp()}.mp4`);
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
