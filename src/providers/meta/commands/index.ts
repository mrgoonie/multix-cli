/**
 * `multix meta` — Meta Model API (https://dev.meta.ai): Muse Image 2 image
 * generation and edits, Muse Video 2 video with sound, Muse Voice Transcribe
 * speech-to-text, Segment Anything Model 3.1 segmentation, and the live list
 * of models the key can call.
 */

import path from "node:path";
import type { Command } from "commander";
import { nameJob, trackInFlight } from "../../../agent/run-state.js";
import { ValidationError } from "../../../core/errors.js";
import { downloadToFile } from "../../../core/http-client.js";
import {
  type ImageFormatOpts,
  finalizeGeneratedImages,
  imageFormatOption,
  noWebpOption,
} from "../../../core/image-webp-finalize.js";
import { type Logger, createLogger } from "../../../core/logger.js";
import { getOutputDir } from "../../../core/output-dir.js";
import { outputStamp } from "../../../core/output-name.js";
import { type MetaClient, MetaVideoFailedError } from "../client.js";
import {
  META_IMAGE_OUTPUT_FORMATS,
  META_MAX_IMAGES,
  META_MODELS,
  META_MODERATION_LEVELS,
  META_PRICES,
  META_PRICING_LINK,
  META_REASONING_STRENGTHS,
  META_SAM_DIRECTIONS,
  META_SAM_MASK_ENCODINGS,
  META_TRANSCRIBE_MODES,
  META_VIDEO_DURATION,
  META_VIDEO_LIMITS,
  META_VIDEO_RATIOS,
  metaModelTasks,
} from "../models.js";
import type { MetaImageRequest, MetaVideo, MetaVideoRequest } from "../types.js";
import {
  checkMetaDownloadUrl,
  createMetaClientFromEnv,
  metaFormatFromPath,
  metaImageModel,
  metaMediaRef,
  metaVideoModel,
  prepareMetaAudio,
  saveMetaImages,
  writeTextOutput,
} from "./env.js";

const collect = (value: string, prev: string[]) => [...prev, value];

function oneOf<T extends string>(
  raw: string | undefined,
  values: readonly T[],
  flag: string,
): T | undefined {
  if (raw === undefined) return undefined;
  const v = raw.trim();
  const hit = values.find((x) => x.toLowerCase() === v.toLowerCase());
  if (!hit) throw new ValidationError(`${flag} must be one of ${values.join(", ")}, got "${raw}"`);
  return hit;
}

function intInRange(
  raw: string | undefined,
  flag: string,
  min: number,
  max: number,
): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!/^\d+$/.test(raw.trim()) || n < min || n > max) {
    throw new ValidationError(`${flag} must be a whole number from ${min} to ${max}, got "${raw}"`);
  }
  return n;
}

const SIZE_RE = /^(auto|\d{2,5}x\d{2,5})$/i;

interface ImageOpts extends ImageFormatOpts {
  model?: string;
  image?: string[];
  count?: string;
  size?: string;
  format?: string;
  reasoning?: string;
  moderation?: string;
  output?: string;
  verbose?: boolean;
}

async function runImage(task: "image" | "edit", prompt: string, opts: ImageOpts): Promise<void> {
  const logger = createLogger({ verbose: opts.verbose ?? false });
  if (!prompt.trim()) throw new ValidationError("Prompt cannot be empty");
  const images = opts.image ?? [];
  if (task === "edit" && images.length === 0) {
    throw new ValidationError("meta edit needs at least one --image");
  }
  if (images.length > META_MAX_IMAGES) {
    throw new ValidationError(
      `Meta takes at most ${META_MAX_IMAGES} input images, got ${images.length}`,
    );
  }
  if (opts.size && !SIZE_RE.test(opts.size.trim())) {
    throw new ValidationError(
      `--size must be WIDTHxHEIGHT (e.g. 1280x720) or auto, got "${opts.size}"`,
    );
  }
  const req: MetaImageRequest = {
    model: opts.model?.trim() || metaImageModel(),
    prompt,
  };
  const n = intInRange(opts.count, "--count", 1, META_MAX_IMAGES);
  if (n !== undefined) req.n = n;
  if (opts.size) req.size = opts.size.trim().toLowerCase();
  // Without --format, ask Meta for the format the --output extension names, so
  // `--output a.png` gets PNG bytes instead of Meta's default WebP.
  const fmt =
    oneOf(opts.format, META_IMAGE_OUTPUT_FORMATS, "--format") ?? metaFormatFromPath(opts.output);
  if (fmt) req.output_format = fmt;
  const reasoning = oneOf(opts.reasoning, META_REASONING_STRENGTHS, "--reasoning");
  if (reasoning) req.reasoning_strength = reasoning;
  const moderation = oneOf(opts.moderation, META_MODERATION_LEVELS, "--moderation");
  if (moderation) req.moderation = moderation;
  if (images.length)
    req.images = await Promise.all(images.map((r) => metaMediaRef("image", r, logger)));

  const client = createMetaClientFromEnv();
  logger.info(`Meta ${task === "edit" ? "image edit" : "image"} (${req.model})`);
  const res = await client.image(req);
  const saved = saveMetaImages(res, task, opts.output);
  const finals = finalizeGeneratedImages(saved, {
    ...opts,
    logger,
    explicitProviderFormat: fmt !== undefined,
  });
  console.log(`\nGenerated ${finals.length} image(s):`);
  for (const f of finals) console.log(`  ${f}`);
}

function addImageOptions(cmd: Command): Command {
  return cmd
    .option(
      "-m, --model <id>",
      `Model id (default META_IMAGE_MODEL or ${META_MODELS.image}; also muse-image-1.0)`,
    )
    .option("-n, --count <n>", "Number of images, 1-10 (default 1; $0.01 each)")
    .option(
      "--size <WxH>",
      "Output size, e.g. 1280x720 or 1024x1536; muse-image-2.0 returns it exactly (aspect 1:4 to 4:1, up to ~4.6 MP); auto lets the model pick",
    )
    .option("--format <fmt>", "Provider output_format: png|jpeg|webp (Meta default webp)")
    .option("--reasoning <level>", "reasoning_strength: low (faster, cheaper) or high")
    .option("--moderation <level>", "Moderation level: auto or low (models that enable it)")
    .option("--output <path>", "Save the first image to this path")
    .addOption(imageFormatOption())
    .addOption(noWebpOption())
    .option("-v, --verbose", "Verbose logging");
}

interface VideoOpts {
  model?: string;
  refImage: string[];
  refVideo: string[];
  refAudio: string[];
  previousVideo?: string;
  duration?: string;
  ratio?: string;
  resolution?: string;
  moderation?: string;
  async?: boolean;
  waitTimeout?: string;
  output?: string;
  download?: boolean;
  verbose?: boolean;
}

/** A completed `video_…` id passes as `video_id`; anything else is a file or URL. */
async function videoRef(ref: string, logger: Logger) {
  const v = ref.trim();
  if (/^video_[A-Za-z0-9_-]+$/.test(v)) return { video_id: v };
  return { video_url: await metaMediaRef("video", v, logger) };
}

export function metaResumeCommand(id: string): string {
  return `multix meta status ${id} --wait`;
}

/** Download a finished video, or print its state. */
async function finishVideo(
  client: MetaClient,
  video: MetaVideo,
  opts: { output?: string; download?: boolean },
  logger: Logger,
): Promise<void> {
  if (video.status === "failed") throw new MetaVideoFailedError(video);
  if (video.status !== "completed") {
    console.log(`Video ${video.id}: ${video.status}`);
    console.error(`Poll with: ${metaResumeCommand(video.id)}`);
    return;
  }
  const seconds = Number(video.seconds);
  console.log(
    `\nVideo: ${video.id} (${video.seconds ?? "?"} s${video.size ? `, ${video.size}` : ""})`,
  );
  if (Number.isFinite(seconds))
    console.log(
      `List price: $${(seconds * META_PRICES.videoSecond).toFixed(2)} (input video billed extra)`,
    );
  if (opts.download === false) {
    console.log(client.videoContentUrl(video.id));
    return;
  }
  const dest =
    opts.output && path.extname(opts.output)
      ? path.resolve(opts.output)
      : path.join(
          opts.output ?? getOutputDir(),
          `meta-video-${video.id.slice(-8)}-${outputStamp()}.mp4`,
        );
  await downloadToFile(client.videoContentUrl(video.id), {
    dest,
    headers: client.downloadHeaders(),
    validateUrl: checkMetaDownloadUrl,
    timeoutMs: 300_000,
  });
  logger.success(`Saved ${dest}`);
  console.log(`Saved: ${dest}`);
}

function parseWaitTimeout(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0)
    throw new ValidationError(`--wait-timeout must be a positive integer (ms), got "${raw}"`);
  return n;
}

export function registerMetaCommands(program: Command): void {
  const meta = program
    .command("meta")
    .description(
      "Meta Model API: Muse Image 2 (image, edit), Muse Video 2 (video with sound), Muse Voice Transcribe, SAM 3.1 segmentation, live model list (META_API_KEY)",
    );

  addImageOptions(
    meta
      .command("image")
      .description("Generate images with Muse Image (POST /v1/images/generations)")
      .argument("<prompt>", "Text prompt"),
  ).action((prompt: string, opts: ImageOpts) => runImage("image", prompt, opts));

  addImageOptions(
    meta
      .command("edit")
      .alias("i2i")
      .description(
        "Edit or combine images with Muse Image (POST /v1/images/edits); name inputs in the prompt as @Image1, @Image2, ...",
      )
      .argument("<prompt>", "Edit prompt")
      .requiredOption(
        "--image <pathOrUrl>",
        "Input image file or public https URL (repeatable, 1-10; JPEG, PNG, GIF, WebP)",
        collect,
        [] as string[],
      ),
  ).action((prompt: string, opts: ImageOpts) => runImage("edit", prompt, opts));

  meta
    .command("video")
    .description(
      "Generate a 4-30 s 720p video with sound with Muse Video 2 (POST /v1/videos, async job); reference media are named @Image1, @Video1, @Audio1 in the prompt",
    )
    .argument("<prompt>", "Text prompt (dialogue in quotes is spoken)")
    .option("-m, --model <id>", `Model id (default META_VIDEO_MODEL or ${META_MODELS.video})`)
    .option(
      "--ref-image <pathOrUrl>",
      `Reference image (repeatable, up to ${META_VIDEO_LIMITS.images})`,
      collect,
      [] as string[],
    )
    .option(
      "--ref-video <pathOrUrlOrId>",
      `Reference video to edit or follow: MP4/MOV file, public URL or a completed video_… id (repeatable, up to ${META_VIDEO_LIMITS.videos}; billed $0.08/s)`,
      collect,
      [] as string[],
    )
    .option(
      "--ref-audio <pathOrUrl>",
      `Voice or music reference: MP3, WAV, OGG, FLAC, M4A (repeatable, up to ${META_VIDEO_LIMITS.audios})`,
      collect,
      [] as string[],
    )
    .option(
      "--previous-video <pathOrUrlOrId>",
      "Continue this clip from its last frame (file, URL or video_… id; billed $0.08/s)",
    )
    .option(
      "--duration <s>",
      `Length in whole seconds, ${META_VIDEO_DURATION.min}-${META_VIDEO_DURATION.max}, or auto where the model supports it (default ${META_VIDEO_DURATION.default}; $0.08/s)`,
    )
    .option(
      "--ratio <r>",
      `Aspect ratio: ${META_VIDEO_RATIOS.join(", ")} (default 16:9; auto only where the model supports it)`,
    )
    .option("--resolution <r>", "Resolution: 720p (the only one)")
    .option("--moderation <level>", "Moderation level: auto or low (models that enable it)")
    .option(
      "--async",
      "Submit and exit; print the video id (resume with `meta status <id> --wait`)",
    )
    .option("--wait-timeout <ms>", "Max time to wait for the job", "1200000")
    .option("--output <path>", "Output .mp4 file or directory")
    .option(
      "--no-download",
      "Do not download; print the content URL instead (needs the bearer key)",
    )
    .option("-v, --verbose", "Verbose logging")
    .action(async (prompt: string, opts: VideoOpts) => {
      const logger = createLogger({ verbose: opts.verbose ?? false });
      if (!prompt.trim()) throw new ValidationError("Prompt cannot be empty");
      const timeoutMs = parseWaitTimeout(opts.waitTimeout);
      if (opts.refImage.length > META_VIDEO_LIMITS.images) {
        throw new ValidationError(`At most ${META_VIDEO_LIMITS.images} --ref-image`);
      }
      if (opts.refVideo.length > META_VIDEO_LIMITS.videos) {
        throw new ValidationError(`At most ${META_VIDEO_LIMITS.videos} --ref-video`);
      }
      if (opts.refAudio.length > META_VIDEO_LIMITS.audios) {
        throw new ValidationError(`At most ${META_VIDEO_LIMITS.audios} --ref-audio`);
      }
      // Sent even when omitted: on some models an omitted duration works like auto.
      const req: MetaVideoRequest = {
        model: opts.model?.trim() || metaVideoModel(),
        prompt,
        duration: META_VIDEO_DURATION.default,
      };
      if (opts.duration !== undefined) {
        req.duration =
          opts.duration.trim() === "auto"
            ? "auto"
            : (intInRange(
                opts.duration,
                "--duration",
                META_VIDEO_DURATION.min,
                META_VIDEO_DURATION.max,
              ) as number);
      }
      const ratio = oneOf(opts.ratio, META_VIDEO_RATIOS, "--ratio");
      if (ratio) req.ratio = ratio;
      const resolution = oneOf(opts.resolution, ["720p"] as const, "--resolution");
      if (resolution) req.resolution = resolution;
      const moderation = oneOf(opts.moderation, META_MODERATION_LEVELS, "--moderation");
      if (moderation) req.moderation = moderation;
      if (opts.refImage.length) {
        req.reference_images = await Promise.all(
          opts.refImage.map(async (r) => ({ image_url: await metaMediaRef("image", r, logger) })),
        );
      }
      if (opts.refVideo.length)
        req.reference_videos = await Promise.all(opts.refVideo.map((r) => videoRef(r, logger)));
      if (opts.refAudio.length) {
        req.reference_audios = await Promise.all(
          opts.refAudio.map(async (r) => ({ audio_url: await metaMediaRef("audio", r, logger) })),
        );
      }
      if (opts.previousVideo) req.previous_video = await videoRef(opts.previousVideo, logger);

      const client = createMetaClientFromEnv();
      logger.info(`Submitting Meta video job (${req.model})`);
      const job = await client.createVideo(req);
      const resume = metaResumeCommand(job.id);
      trackInFlight(job.id, resume);
      if (opts.async) {
        console.log(job.id);
        console.error(`Poll with: ${resume}`);
        return;
      }
      const video = await client.waitForVideo(job.id, {
        timeoutMs,
        resumeHint: resume,
        onPoll: (v) => logger.debug(`status ${v.status}`),
      });
      await finishVideo(client, video, opts, logger);
    });

  meta
    .command("status")
    .description("Show a Muse Video job; with --wait, wait for it and download the MP4")
    .argument("<videoId>", "Video id printed by `meta video --async`")
    .option("--wait", "Wait until the job finishes, then download")
    .option("--wait-timeout <ms>", "Max time to wait", "1200000")
    .option("--output <path>", "Output .mp4 file or directory")
    .option("--no-download", "Do not download; print the content URL instead")
    .option("-v, --verbose", "Verbose logging")
    .action(
      async (
        videoId: string,
        opts: {
          wait?: boolean;
          waitTimeout?: string;
          output?: string;
          download?: boolean;
          verbose?: boolean;
        },
      ) => {
        const logger = createLogger({ verbose: opts.verbose ?? false });
        const client = createMetaClientFromEnv();
        const id = videoId.trim();
        nameJob(id);
        const video = opts.wait
          ? await client.waitForVideo(id, {
              timeoutMs: parseWaitTimeout(opts.waitTimeout),
              resumeHint: metaResumeCommand(id),
            })
          : await client.getVideo(id);
        await finishVideo(client, video, opts, logger);
      },
    );

  meta
    .command("transcribe")
    .description(
      "Speech-to-text with Muse Voice Transcribe (POST /v1/asr/transcribe): up to 10 min per request, 25 languages, optional speaker diarization; converts to 24 kHz mono WAV with ffmpeg when needed",
    )
    .requiredOption(
      "--input <file|url>",
      "Audio file or public http(s) URL (any ffmpeg-readable format)",
    )
    .option("-m, --model <id>", `Model id (default ${META_MODELS.transcribe})`)
    .option(
      "--mode <mode>",
      `${META_TRANSCRIBE_MODES.join(" | ")} (default PUSH_TO_TALK: one turn; DIARIZATION labels speakers)`,
    )
    .option(
      "--keyword <term>",
      "Term to bias recognition toward (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--language <name>",
      "Language to bias toward, as a name, e.g. English (repeatable)",
      collect,
      [] as string[],
    )
    .option("--turns", "Save the full JSON response (turns, timings, speakers) instead of text")
    .option("--output <path>", "Write the transcript (or JSON with --turns) to this path")
    .option("-v, --verbose", "Verbose logging")
    .action(
      async (opts: {
        input: string;
        model?: string;
        mode?: string;
        keyword: string[];
        language: string[];
        turns?: boolean;
        output?: string;
        verbose?: boolean;
      }) => {
        const logger = createLogger({ verbose: opts.verbose ?? false });
        const mode = oneOf(opts.mode?.toUpperCase(), META_TRANSCRIBE_MODES, "--mode");
        const client = createMetaClientFromEnv();
        const audio = await prepareMetaAudio(opts.input, logger);
        try {
          const res = await client.transcribe(
            {
              model: opts.model?.trim() || META_MODELS.transcribe,
              audioEncoding: audio.encoding,
              ...(mode ? { mode } : {}),
              ...(opts.keyword.length ? { keywords: opts.keyword } : {}),
              ...(opts.language.length ? { languageBias: opts.language } : {}),
            },
            audio,
          );
          const lines =
            res.turns.length > 0 && res.turns.some((t) => t.speaker)
              ? res.turns.map((t) => `${t.speaker ?? "unknown"}: ${t.transcript}`).join("\n")
              : res.transcript;
          const dest = opts.turns
            ? writeTextOutput(
                "meta-transcript",
                "json",
                `${JSON.stringify(res, null, 2)}\n`,
                opts.output,
              )
            : writeTextOutput("meta-transcript", "txt", `${lines}\n`, opts.output);
          console.log(lines);
          console.error(
            `\n${(res.audioDurationMs / 1000).toFixed(1)} s of audio, session ${res.sessionId}. Saved: ${dest}`,
          );
        } finally {
          audio.cleanup();
        }
      },
    );

  meta
    .command("segment")
    .description(
      "Segment an image or video with Segment Anything Model 3.1 (POST /v1/responses): every match of a short noun phrase as a box and mask; writes JSON",
    )
    .argument("<prompt>", 'A short noun phrase naming one object, e.g. "yellow school bus"')
    .option("--image <pathOrUrl>", "Image file or public URL (JPEG, PNG, WebP, GIF)")
    .option(
      "--video <pathOrUrl>",
      "Video file or public URL (MP4/MOV, H.264/H.265/MPEG-4, up to ~10 min)",
    )
    .option("-m, --model <id>", `Model id (default ${META_MODELS.segment})`)
    .option(
      "--mask-encoding <enc>",
      `${META_SAM_MASK_ENCODINGS.join(" | ")} (default lossless; one_bit is several times smaller)`,
    )
    .option("--confidence", "Include the model's confidence (0-1) for every box and mask")
    .option(
      "--direction <direction>",
      `Video tracking direction for object prompts: ${META_SAM_DIRECTIONS.join(", ")}`,
    )
    .option("--output <path>", "Write the JSON result to this path")
    .option("-v, --verbose", "Verbose logging")
    .action(
      async (
        prompt: string,
        opts: {
          image?: string;
          video?: string;
          model?: string;
          maskEncoding?: string;
          confidence?: boolean;
          direction?: string;
          output?: string;
          verbose?: boolean;
        },
      ) => {
        const logger = createLogger({ verbose: opts.verbose ?? false });
        if (!prompt.trim()) throw new ValidationError("Prompt cannot be empty");
        if (!opts.image === !opts.video)
          throw new ValidationError("Pass exactly one of --image or --video");
        const kind = opts.image ? "image" : "video";
        if (opts.direction && kind === "image") {
          throw new ValidationError("--direction applies to video only (tracking direction)");
        }
        const url = await metaMediaRef(kind, (opts.image ?? opts.video) as string, logger);
        const maskEncoding = oneOf(opts.maskEncoding, META_SAM_MASK_ENCODINGS, "--mask-encoding");
        const direction = oneOf(opts.direction, META_SAM_DIRECTIONS, "--direction");
        const client = createMetaClientFromEnv();
        logger.info(`Meta segmentation (${opts.model?.trim() || META_MODELS.segment}, ${kind})`);
        const res = await client.segment({
          model: opts.model?.trim() || META_MODELS.segment,
          prompt,
          media: { kind, url },
          ...(maskEncoding ? { maskEncoding } : {}),
          ...(opts.confidence ? { includeConfidence: true } : {}),
          ...(direction ? { direction } : {}),
        });
        const objects = new Set(res.frames.flatMap((f) => f.objects.map((o) => o.id)));
        const dest = writeTextOutput(
          "meta-segment",
          "json",
          `${JSON.stringify({ model: opts.model?.trim() || META_MODELS.segment, prompt, kind, ...res }, null, 2)}\n`,
          opts.output,
        );
        if (res.parse_errors?.length) {
          logger.warn(
            `${res.parse_errors.length} output line(s) did not parse; they are kept verbatim under parse_errors`,
          );
        }
        if (res.frames.length === 0) console.log(`No "${prompt}" found.`);
        else {
          console.log(`${objects.size} object(s) across ${res.frames.length} frame(s).`);
          for (const o of res.frames[0]?.objects ?? []) {
            const b = o.box;
            console.log(
              `  #${o.id} box ${b.x1},${b.y1} → ${b.x2},${b.y2} (of ${b.w}x${b.h})${o.confidence !== undefined ? ` c=${o.confidence}` : ""}`,
            );
          }
        }
        console.log(`Saved: ${dest}`);
      },
    );

  meta
    .command("models")
    .description("List the models this META_API_KEY can call (GET /v1/models, live)")
    .option(
      "--all",
      "Include text models (Muse Wonder, Spark, Ember), not only the media models multix runs",
    )
    .action(async (opts: { all?: boolean }) => {
      const { models } = await createMetaClientFromEnv().listModels();
      const rows = models
        .filter((m) => opts.all || metaModelTasks(m.id))
        .map((m) => ({
          // biome-ignore lint/suspicious/noControlCharactersInRegex: server text reaches the terminal
          id: m.id.replace(/[\u0000-\u001f\u007f-\u009f]/g, ""),
          tasks: metaModelTasks(m.id) ?? [],
          ...(typeof m.created === "number"
            ? { created: new Date(m.created * 1000).toISOString().slice(0, 10) }
            : {}),
          ...(m.owned_by ? { owned_by: m.owned_by } : {}),
        }));
      for (const r of rows) console.log(`${r.id}\t${r.tasks.join(",") || "-"}\t${r.created ?? ""}`);
      console.error(`${rows.length} models. Prices: ${META_PRICING_LINK}`);
    });
}
