/** WaveSpeedAI generic and 3D CLI commands. */
import fs from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import { resolveProviderBaseUrl, resolveRoutedKey } from "../../../core/env-loader.js";
import { ProviderError, ValidationError } from "../../../core/errors.js";
import { downloadToFile } from "../../../core/http-client.js";
import { parseJsonInput } from "../../../core/json-input.js";
import { createLogger } from "../../../core/logger.js";
import { getOutputDir } from "../../../core/output-dir.js";
import { requireKey } from "../../../core/required-key.js";
import { checkUrlSafety } from "../../../core/url-safety.js";
import { parseWaitTimeoutMs } from "../../../core/wait-timeout.js";
import { inspectLocalMedia } from "../../fal/local-files.js";
import {
  WAVE_PREDICTION_ID,
  type WavePrediction,
  WaveSpeedClient,
  waveOutputUrls,
} from "../client.js";
import {
  WAVESPEED_3D_MODELS,
  WAVESPEED_DEFAULT_3D_MODEL,
  WAVESPEED_ROUTING,
  validateWaveModelId,
  wave3dModel,
} from "../models.js";

/** Resolve the key and base URL here so the client itself stays runtime-neutral. */
export function createWaveSpeedClient(): WaveSpeedClient {
  const key = requireKey(
    "WAVESPEED_API_KEY",
    resolveRoutedKey(WAVESPEED_ROUTING),
    "WAVESPEED_API_KEY is not set. Get one at https://wavespeed.ai/accesskey",
  );
  return new WaveSpeedClient(key, resolveProviderBaseUrl(WAVESPEED_ROUTING));
}

/**
 * Refuse inputs that would make a paid job's outputs undownloadable: base64
 * outputs are not URLs, so the run would be billed and then fail to save.
 */
function assertDownloadableInput(input: Record<string, unknown>, download: boolean): void {
  if (download && input.enable_base64_output === true)
    throw new ValidationError(
      "enable_base64_output returns no downloadable URL; drop it or pass --no-download",
    );
}

const collect = (v: string, previous: string[]) => [...previous, v];
interface Flags {
  model?: string;
  input?: string;
  file: string[];
  ref: string[];
  detach?: boolean;
  wait?: boolean;
  download: boolean;
  outputDir?: string;
  output?: string;
  waitTimeout: string;
  verbose?: boolean;
}

/** Build a 3D payload with exact input names from WaveSpeed's per-model schema. */
export function buildWave3dInput(
  model: string,
  prompt: string | undefined,
  refs: readonly string[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const spec = wave3dModel(model);
  if (!spec)
    throw new ValidationError(
      "Unsupported 3D preset. Use wavespeed run for custom IDs; wavespeed models lists verified IDs.",
    );
  if (spec.mode === "text") {
    if (!prompt || refs.length) throw new ValidationError("Text-to-3D needs a prompt and no --ref");
    return { ...extra, prompt };
  }
  if (prompt) throw new ValidationError("This model accepts reference images, not text prompts");
  const min = model.includes("multiview") ? 2 : 1;
  if (refs.length < min || refs.length > spec.maxImages) {
    throw new ValidationError(`Model ${model} needs ${min}-${spec.maxImages} reference image(s)`);
  }
  return { ...extra, [spec.field]: spec.field === "images" ? [...refs] : refs[0] };
}

async function uploadMedia(
  client: WaveSpeedClient,
  input: string,
  imageOnly = true,
): Promise<string> {
  if (input.startsWith("https://")) {
    checkUrlSafety(input, { provider: "wavespeed", action: "fetch" });
    return input;
  }
  if (input.includes("://")) throw new ValidationError("Use https:// or local image paths");
  const file = await inspectLocalMedia(input);
  if (imageOnly && !file.mime.startsWith("image/"))
    throw new ValidationError("WaveSpeed 3D requires an image");
  if (file.size > 200 * 1024 * 1024) throw new ValidationError("WaveSpeed 200 MB upload limit");
  const ticket = await client.uploadTicket(file.name, file.size, file.mime);
  return client.uploadBytes(ticket, await fs.readFile(file.abs));
}

async function applyFileFlags(
  client: WaveSpeedClient,
  input: Record<string, unknown>,
  list: readonly string[],
): Promise<void> {
  for (const flag of list) {
    const pivot = flag.indexOf("=");
    const name = flag.slice(0, pivot);
    if (pivot <= 0 || !/^[a-z_][a-z_0-9]*(\[\])?$/.test(name))
      throw new ValidationError("Expected --file name=path or name[]=path");
    const url = await uploadMedia(client, flag.slice(pivot + 1), false);
    if (name.endsWith("[]")) {
      const field = name.slice(0, -2);
      if (input[field] !== undefined && !Array.isArray(input[field]))
        throw new ValidationError(`Existing input ${field} is not an array`);
      input[field] = [...((input[field] as string[]) ?? []), url];
    } else input[name] = url;
  }
}

const MESH_EXT = /\.(glb|gltf|obj|fbx|stl|usdz|3mf|ply|zip)$/i;
const isMeshUrl = (url: string) => MESH_EXT.test(new URL(url).pathname);

const EXT_BY_MIME: Record<string, string> = {
  "model/gltf-binary": ".glb",
  "model/gltf+json": ".gltf",
  "model/obj": ".obj",
  "model/stl": ".stl",
  "model/vnd.usdz+zip": ".usdz",
  "model/3mf": ".3mf",
  "application/zip": ".zip",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "video/mp4": ".mp4",
};

/** Extension for an output URL that has none: from the served Content-Type, else `.bin`. */
export function extFromContentType(contentType: string | null | undefined): string {
  const mime = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  return EXT_BY_MIME[mime] ?? ".bin";
}

/** WaveSpeedAI's result API documents no cost field, so no charge is reported here. */
const WAVE_COST_NOTE =
  "WaveSpeedAI reports no charge for a prediction; check billing in your WaveSpeedAI account.";

/**
 * `id` is the prediction ID this run validated (the submit response or the
 * status argument). File names never use the result body's `id`, which is
 * provider data and could carry path segments.
 */
async function printOrDownload(
  prediction: WavePrediction,
  flags: Flags,
  id: string,
): Promise<void> {
  if (!WAVE_PREDICTION_ID.test(id)) throw new ProviderError("Invalid prediction ID", "wavespeed");
  if (flags.download === false) {
    console.log(JSON.stringify(prediction, null, 2));
    return;
  }
  const urls = [...new Set(waveOutputUrls(prediction))];
  if (!urls.length) throw new ProviderError("Prediction has no downloadable output", "wavespeed");
  for (const url of urls) checkUrlSafety(url, { provider: "wavespeed" });
  const dir = flags.outputDir ? path.resolve(flags.outputDir) : getOutputDir();
  // The job is already paid for: with several files, --output takes the mesh
  // (else the first file) and the rest go to the output directory.
  const primary = flags.output ? Math.max(0, urls.findIndex(isMeshUrl)) : -1;
  const files: string[] = [];
  for (const [index, url] of urls.entries()) {
    const urlExt = path.extname(new URL(url).pathname).toLowerCase();
    const named = (ext: string) => path.join(dir, `wavespeed-${id}-${index + 1}${ext}`);
    const dest =
      flags.output && index === primary
        ? path.resolve(flags.output)
        : /^\.[a-z0-9]{1,8}$/.test(urlExt)
          ? named(urlExt)
          : (response: Response) => named(extFromContentType(response.headers.get("content-type")));
    const saved = await downloadToFile(url, {
      dest,
      validateUrl: (value) => {
        checkUrlSafety(value, { provider: "wavespeed" });
      },
    });
    files.push(saved.dest);
  }
  console.log(
    JSON.stringify(
      {
        id,
        model: prediction.model,
        status: prediction.status,
        files,
        cost_note: WAVE_COST_NOTE,
      },
      null,
      2,
    ),
  );
}

async function generate(
  client: WaveSpeedClient,
  model: string,
  input: Record<string, unknown>,
  flags: Flags,
): Promise<void> {
  const logger = createLogger({ verbose: !!flags.verbose, stderr: true });
  const submitted = await client.submit(model, input); // never retry this paid POST
  if (flags.detach) {
    console.log(
      JSON.stringify(
        {
          id: submitted.id,
          model,
          status: submitted.status,
          resume_command: `multix wavespeed status ${submitted.id} --wait`,
        },
        null,
        2,
      ),
    );
    return;
  }
  try {
    const result =
      submitted.status === "completed"
        ? submitted
        : await client.wait(submitted.id, { timeoutMs: parseWaitTimeoutMs(flags.waitTimeout) });
    await printOrDownload(result, flags, submitted.id);
  } catch (error) {
    logger.error(
      `Prediction ${submitted.id} was accepted. Resume: multix wavespeed status ${submitted.id} --wait`,
    );
    throw error;
  }
}

function addOutputFlags(cmd: Command): Command {
  return cmd
    .option("--detach", "Print accepted prediction ID and return")
    .option("--no-download", "Print raw result instead of downloading")
    .option("--output-dir <dir>", "Output directory")
    .option(
      "--output <file>",
      "File path for the output; with several, the mesh (rest go to the output dir)",
    )
    .option("--wait-timeout <ms>", "Maximum polling duration (ms)", "900000")
    .option("-v, --verbose", "Verbose logging");
}

export function registerWaveSpeedCommands(root: Command): void {
  const parent = root
    .command("wavespeed")
    .description("WaveSpeedAI API: models, 3D generation, upload and resumable jobs");
  parent
    .command("models")
    .description("Curated WaveSpeedAI 3D model IDs")
    .action(() => console.log(JSON.stringify(WAVESPEED_3D_MODELS, null, 2)));

  addOutputFlags(
    parent
      .command("run <model>")
      .description("Run any WaveSpeedAI model by ID")
      .option("--input <json>", "Input JSON or @file.json")
      .option("--file <field=path>", "Upload an image to field; field[]=path appends", collect, []),
  ).action(async (model: string, flags: Flags) => {
    if (!flags.input && !flags.file.length) throw new ValidationError("Provide --input or --file");
    validateWaveModelId(model); // before the key lookup and any --file upload
    parseWaitTimeoutMs(flags.waitTimeout);
    const input = flags.input ? parseJsonInput(flags.input) : {};
    assertDownloadableInput(input, flags.download);
    const client = createWaveSpeedClient();
    await applyFileFlags(client, input, flags.file);
    await generate(client, model, input, flags);
  });

  addOutputFlags(
    parent
      .command("3d [prompt]")
      .description("Image/text/multi-image to 3D with Seed3D, Tripo, Hunyuan and Meshy")
      .option("-m, --model <id>", "Model ID; image default Seed3D 2.0, text default Tripo H3.1")
      .option("--ref <path|url>", "Reference image; repeat for multi-view models", collect, [])
      .option("--input <json>", "Additional provider-specific JSON settings or @file.json"),
  ).action(async (prompt: string | undefined, flags: Flags) => {
    const model =
      flags.model ?? (flags.ref.length ? WAVESPEED_DEFAULT_3D_MODEL : "tripo3d/h3.1/text-to-3d");
    validateWaveModelId(model);
    buildWave3dInput(model, prompt, flags.ref); // preflight before any billable upload
    parseWaitTimeoutMs(flags.waitTimeout);
    const extra = flags.input ? parseJsonInput(flags.input) : {};
    assertDownloadableInput(extra, flags.download);
    const client = createWaveSpeedClient();
    const refs = await Promise.all(flags.ref.map((input) => uploadMedia(client, input)));
    await generate(client, model, buildWave3dInput(model, prompt, refs, extra), flags);
  });

  parent
    .command("status <id>")
    .description("Inspect or resume a prediction without resubmission")
    .option("--wait", "Poll to terminal status")
    .option("--no-download", "Print raw result")
    .option("--output-dir <dir>", "Output directory")
    .option(
      "--output <file>",
      "File path for the output; with several, the mesh (rest go to the output dir)",
    )
    .option("--wait-timeout <ms>", "Maximum polling duration (ms)", "900000")
    .action(async (id: string, flags: Flags) => {
      const timeoutMs = parseWaitTimeoutMs(flags.waitTimeout);
      const client = createWaveSpeedClient();
      const result = flags.wait ? await client.wait(id, { timeoutMs }) : await client.result(id);
      if (flags.wait && result.status === "completed") await printOrDownload(result, flags, id);
      else console.log(JSON.stringify(result, null, 2));
    });

  parent
    .command("upload <file>")
    .description("Upload a local image and print its media URL")
    .action(async (file: string) =>
      console.log(JSON.stringify({ url: await uploadMedia(createWaveSpeedClient(), file, false) })),
    );
}
