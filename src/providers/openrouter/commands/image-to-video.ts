/**
 * multix openrouter image-to-video — submit an image-to-video job to OpenRouter.
 *
 * Async — prints the job id to stdout. Poll with `multix openrouter video-status <id>`.
 *
 * Choose frame URLs for interpolation or ordered image references for guidance.
 */

import type { Command } from "commander";
import { envDefault } from "../../../core/env-default.js";
import { ValidationError } from "../../../core/errors.js";
import { refUrl, resolveImageInput } from "../../../core/image-input.js";
import { createLogger } from "../../../core/logger.js";
import { poll } from "../../leonardo/poll.js";
import { type OpenRouterVideoPollResponse, pollVideoJob, submitVideoJob } from "../video-client.js";
import { assertVideoOptions } from "../video-guidance.js";
import { downloadOpenRouterVideo, isStoppedVideoJob, toVideoJobError } from "./video-status.js";

const imagePart = (url: string) => ({ type: "image_url", image_url: { url } });

export function registerOpenRouterImageToVideoCommand(parent: Command): void {
  parent
    .command("image-to-video")
    .alias("i2v")
    .description(
      "Generate a video from frame URLs or reference images via OpenRouter (async). Input and audio support depend on the model.",
    )
    .requiredOption("--prompt <text>", "Motion/scene prompt")
    .option("--image-url <url>", "First-frame image URL (HTTPS), required unless using --ref-image")
    .option("--last-frame-url <url>", "Optional last-frame URL with --image-url")
    .option(
      "--ref-image <pathOrUrl>",
      "Reference image (local path or public HTTPS URL, repeatable in order). Omit both frame flags.",
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option(
      "--generate-audio",
      "Generate a soundtrack (omit both audio flags for the model default)",
    )
    .option("--no-generate-audio", "Request a silent video")
    .option("--model <id>", "OpenRouter video model id (e.g. google/veo-3.1)")
    .option("--resolution <r>", "Resolution hint (e.g. 720p, 1080p)")
    .option("--aspect-ratio <r>", "Aspect ratio hint (e.g. 16:9, 9:16)")
    .option("--duration <n>", "Duration seconds")
    .option("--seed <n>", "Fixed seed")
    .option("--wait", "Poll until the job completes, fails, is cancelled or expires")
    .option("--wait-timeout <ms>", "Poll timeout in ms (with --wait)", "600000")
    .option("--download", "Download the generated video on success (implies --wait)")
    .option("--output <path>", "Copy downloaded video to this path")
    .option("--no-thumb", "Skip downloading the thumbnail if the API returns one")
    .option("-v, --verbose", "Verbose logging")
    .action(
      async (opts: {
        prompt: string;
        imageUrl?: string;
        lastFrameUrl?: string;
        refImage: string[];
        generateAudio?: boolean;
        model?: string;
        resolution?: string;
        aspectRatio?: string;
        duration?: string;
        seed?: string;
        wait?: boolean;
        waitTimeout: string;
        download?: boolean;
        output?: string;
        thumb?: boolean;
        verbose?: boolean;
      }) => {
        const logger = createLogger({ verbose: opts.verbose ?? false });
        const model = opts.model ?? envDefault("OPENROUTER_VIDEO_MODEL", "google/veo-3.1");

        assertVideoOptions(opts);
        const body: Record<string, unknown> = { model, prompt: opts.prompt };
        if (opts.imageUrl) {
          const frames = [{ ...imagePart(opts.imageUrl), frame_type: "first_frame" }];
          if (opts.lastFrameUrl) {
            frames.push({ ...imagePart(opts.lastFrameUrl), frame_type: "last_frame" });
          }
          body.frame_images = frames;
        } else {
          const references = [];
          for (const input of opts.refImage) {
            try {
              const image = await resolveImageInput(input, { logger, sniffImageType: true });
              references.push(imagePart(refUrl(image)));
            } catch (error) {
              throw new ValidationError(
                `--ref-image: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
          body.input_references = references;
        }
        if (opts.generateAudio !== undefined) body.generate_audio = opts.generateAudio;
        if (opts.resolution) body.resolution = opts.resolution;
        if (opts.aspectRatio) body.aspect_ratio = opts.aspectRatio;
        if (opts.duration) body.duration = Number.parseInt(opts.duration, 10);
        if (opts.seed) body.seed = Number.parseInt(opts.seed, 10);

        logger.info(`Submitting image-to-video job (model=${model})`);
        const res = await submitVideoJob(body);
        logger.success(`Job ${res.id} (status: ${res.status})`);

        const shouldWait = !!(opts.wait || opts.download);
        if (!shouldWait) {
          console.log(res.id);
          console.error(`Poll with: multix openrouter video-status ${res.id}`);
          return;
        }

        let final: OpenRouterVideoPollResponse;
        try {
          final = await poll<OpenRouterVideoPollResponse>({
            fetch: () => pollVideoJob(res.id),
            done: (v) => v.status === "completed",
            failed: isStoppedVideoJob,
            intervalMs: 5000,
            maxAttempts: Math.max(
              1,
              Math.ceil((Number.parseInt(opts.waitTimeout, 10) || 600_000) / 5000),
            ),
            onTick: (n, v) => logger.debug(`attempt ${n} — status: ${v.status}`),
          });
        } catch (e) {
          throw toVideoJobError(e, res.id, !!opts.download);
        }

        console.error(`status: ${final.status}`);
        for (const u of final.unsigned_urls ?? []) console.log(u);

        if (opts.download) {
          await downloadOpenRouterVideo({
            jobId: res.id,
            output: opts.output,
            thumb: opts.thumb,
            logger,
            source: final,
          });
        }
      },
    );
}
