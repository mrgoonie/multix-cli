/**
 * Voices of a self-hosted VieNeu-TTS v3 Turbo server: `voices list --mode
 * local`, and `voices clone --mode local`, which enrolls a voice from a short
 * clip (POST /v1/voices). The server keeps clones in memory only and has no
 * delete route, so a restart drops them and the clip must be enrolled again.
 */

import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { probeDuration } from "../../../agent/output-file-inspect.js";
import { run } from "../../../agent/run-state.js";
import { looksLikeText } from "../../../core/audio-kind.js";
import { ValidationError } from "../../../core/errors.js";
import { type Logger, createLogger } from "../../../core/logger.js";
import { localVieneuClient } from "../client.js";
import { cloneVieneuLocalVoice, listVieneuLocalVoices } from "../local-client.js";
import {
  VIENEU_LOCAL_CLIP_EXTENSIONS,
  VIENEU_LOCAL_CLIP_SECONDS,
  VIENEU_LOCAL_LABEL,
  VIENEU_LOCAL_MAX_CLIP_BYTES,
} from "../models.js";
import { extensionOf } from "./audio-output.js";
import { foldText, parseVieneuMode, refuseOptions } from "./options.js";

interface LocalListOptions {
  engine?: string;
  kind?: string;
  region?: string;
  gender?: string;
  search?: string;
}

export async function listLocalVoices(opts: LocalListOptions, logger: Logger): Promise<void> {
  refuseOptions(
    {
      "--engine": opts.engine !== undefined,
      "--kind": opts.kind !== undefined,
      "--region": opts.region !== undefined,
    },
    "local",
    ": a self-hosted server does not report them",
  );
  const client = localVieneuClient();
  const all = await listVieneuLocalVoices(client);
  const needle = opts.search ? foldText(opts.search) : undefined;
  const list = all.filter(
    (v) =>
      (opts.gender === undefined || foldText(v.gender) === foldText(opts.gender)) &&
      (needle === undefined ||
        [v.id, v.name, v.description, ...v.aliases].some((f) => foldText(f).includes(needle))),
  );
  if (run.json) {
    console.log(
      JSON.stringify({
        provider: "vieneu",
        mode: "local",
        base_url_host: new URL(client.baseUrl).host,
        count: list.length,
        voices: list,
      }),
    );
    return;
  }
  for (const v of list) {
    const name = v.name === v.id ? null : v.name;
    console.log(`${v.id}  ${[name, v.gender, v.description].filter(Boolean).join(" | ")}`.trim());
  }
  logger.info(`${list.length} of ${all.length} voices on ${new URL(client.baseUrl).host}`);
}

interface CloneOptions {
  mode?: string;
  name: string;
  file: string;
  denoise?: boolean;
  description?: string;
  verbose?: boolean;
}

function checkLabel(flag: string, value: string): string {
  const label = value.trim().normalize("NFC");
  if (!VIENEU_LOCAL_LABEL.test(label)) {
    throw new ValidationError(
      `${flag} must be 1 to 64 letters, digits, spaces, ".", "-" or "_", starting with a letter or digit`,
    );
  }
  return label;
}

/** Read the reference clip after checking what the server would refuse. */
function readClip(file: string): { bytes: Uint8Array<ArrayBuffer>; ext: string } {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new ValidationError(`--file file not found: ${file}`);
  }
  const ext = extensionOf(resolved);
  if (!(VIENEU_LOCAL_CLIP_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new ValidationError(`--file must be ${VIENEU_LOCAL_CLIP_EXTENSIONS.join(", ")} audio`);
  }
  const { size } = fs.statSync(resolved);
  if (size === 0) throw new ValidationError("--file is empty");
  if (size > VIENEU_LOCAL_MAX_CLIP_BYTES) {
    throw new ValidationError(
      `--file is ${size} bytes; the server takes at most 20 MB (${VIENEU_LOCAL_MAX_CLIP_BYTES} bytes)`,
    );
  }
  const bytes = new Uint8Array(fs.readFileSync(resolved));
  if (looksLikeText(bytes)) throw new ValidationError("--file holds text, not audio");
  return { bytes, ext };
}

export function registerVieneuCloneCommand(voices: Command): void {
  voices
    .command("clone")
    .description(
      "Enroll a voice from a 3-8 second clip on your own VieNeu-TTS server (--mode local); it is lost when that server restarts",
    )
    .option("--mode <mode>", "Must be local: the hosted API has no cloning route", "cloud")
    .requiredOption("--name <name>", "Voice name to use with tts --voice")
    .requiredOption(
      "--file <path>",
      `Reference clip (${VIENEU_LOCAL_CLIP_EXTENSIONS.join(", ")}; at most 20 MB; 3-8 seconds of one speaker)`,
    )
    .option("--no-denoise", "Keep background noise instead of cleaning the clip first")
    .option("--description <text>", "Short label shown in the voice list")
    .option("-v, --verbose", "Verbose logging")
    .action(async (opts: CloneOptions) => {
      if (parseVieneuMode(opts.mode) !== "local") {
        throw new ValidationError(
          "The hosted VieNeu Cloud API has no cloning route: create the voice on the Clone page of vieneu.io, or pass --mode local to enroll it on your own server",
        );
      }
      const logger = createLogger({ verbose: opts.verbose ?? false, stderr: run.json });
      const name = checkLabel("--name", opts.name);
      const description = opts.description?.trim()
        ? checkLabel("--description", opts.description)
        : undefined;
      const clip = readClip(opts.file);
      const seconds = probeDuration(path.resolve(opts.file)) ?? null;
      const { min, max } = VIENEU_LOCAL_CLIP_SECONDS;
      const warnings: string[] = [];
      if (seconds !== null && (seconds < min || seconds > max)) {
        warnings.push(
          `the clip is ${seconds} s; ${min} to ${max} s works best (the server trims longer ones)`,
        );
      }
      const client = localVieneuClient();
      const voice = await cloneVieneuLocalVoice({
        ...client,
        name,
        clip: new Blob([clip.bytes]),
        // The local file name stays here: only its extension is used.
        filename: `reference.${clip.ext}`,
        denoise: opts.denoise !== false,
        description,
      });
      warnings.push(
        "the server keeps this voice in memory only: keep the clip and enroll it again after a server restart",
      );
      if (run.json) {
        console.log(
          JSON.stringify({
            provider: "vieneu",
            mode: "local",
            base_url_host: new URL(client.baseUrl).host,
            voice,
            clip_seconds: seconds,
            denoise: opts.denoise !== false,
            persistent: false,
            warnings,
          }),
        );
        return;
      }
      logger.success(`Enrolled voice "${voice.name}" on ${new URL(client.baseUrl).host}`);
      for (const warning of warnings) logger.warn(warning);
      console.log(`  Use it: multix vieneu tts --mode local --voice "${voice.id}" --text "..."`);
    });
}
