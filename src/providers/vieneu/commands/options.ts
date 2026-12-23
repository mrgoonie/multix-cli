/**
 * Shared option parsing for `multix vieneu` (validated before anything is sent).
 */

import { ValidationError } from "../../../core/errors.js";
import {
  VIENEU_ENGINE,
  VIENEU_FORMATS,
  VIENEU_MODES,
  VIENEU_SAMPLE_RATES,
  VIENEU_SPEED_MAX,
  VIENEU_SPEED_MIN,
  VIENEU_STREAM_FORMATS,
  VIENEU_STREAM_MODES,
  VIENEU_V4_CUE_ALIASES,
  VIENEU_V4_CUE_TAGS,
  type VieneuFormat,
  type VieneuMode,
  type VieneuStreamMode,
  isVieneuPauseTag,
} from "../models.js";

export function parseVieneuMode(value: string | undefined): VieneuMode {
  const mode = (value ?? "cloud").trim().toLowerCase();
  if (!(VIENEU_MODES as readonly string[]).includes(mode)) {
    throw new ValidationError(
      `--mode must be cloud (the hosted VieNeu Cloud API v4) or local (your own VieNeu-TTS v3 Turbo server), got "${value}"`,
    );
  }
  return mode as VieneuMode;
}

/** For a command only the hosted API has. */
export function requireCloudMode(value: string | undefined, what: string): void {
  if (parseVieneuMode(value) !== "cloud") {
    throw new ValidationError(`${what} only exist on the hosted API: use --mode cloud`);
  }
}

/** Refuse options that belong to the other backend, instead of dropping them silently. */
export function refuseOptions(
  given: Readonly<Record<string, boolean>>,
  mode: VieneuMode,
  why = "",
): void {
  const flags = Object.keys(given).filter((flag) => given[flag]);
  if (flags.length === 0) return;
  throw new ValidationError(`${flags.join(", ")} cannot be used with --mode ${mode}${why}`);
}

export function parseVieneuEngine(value: string | undefined): "v4" {
  if (value === undefined) return VIENEU_ENGINE;
  const engine = value.trim().toLowerCase();
  if (engine === "v3") {
    throw new ValidationError(
      'Engine "v3" was retired from the VieNeu Cloud API on 2026-09-24: use v4 and a voice from multix vieneu voices list',
    );
  }
  if (engine !== VIENEU_ENGINE) {
    throw new ValidationError(`--engine must be ${VIENEU_ENGINE}, got "${value}"`);
  }
  return VIENEU_ENGINE;
}

export function parseVieneuFormat(value: string): VieneuFormat {
  const format = value.trim().toLowerCase();
  if (!(VIENEU_FORMATS as readonly string[]).includes(format)) {
    throw new ValidationError(`--format must be one of ${VIENEU_FORMATS.join(", ")}`);
  }
  return format as VieneuFormat;
}

export function parseStreamMode(value: string | boolean | undefined): VieneuStreamMode | null {
  if (value === undefined || value === false) return null;
  if (value === true) return "sse";
  const mode = value.trim().toLowerCase();
  if (!(VIENEU_STREAM_MODES as readonly string[]).includes(mode)) {
    throw new ValidationError(`--stream must be ${VIENEU_STREAM_MODES.join(" or ")}`);
  }
  return mode as VieneuStreamMode;
}

/** Streamed chunks are encoded independently, so only raw formats join into valid audio. */
export function checkStreamFormat(format: VieneuFormat): void {
  if (!(VIENEU_STREAM_FORMATS as readonly string[]).includes(format)) {
    throw new ValidationError(
      `--stream needs --format ${VIENEU_STREAM_FORMATS.join(" or ")}: streamed ${format} chunks would not join into one playable file (drop --stream for a complete ${format} file)`,
    );
  }
}

export function parseSampleRate(
  value: string | undefined,
  format: VieneuFormat,
): number | undefined {
  if (value === undefined) return undefined;
  const rate = Number(value.trim());
  if (!(VIENEU_SAMPLE_RATES as readonly number[]).includes(rate)) {
    throw new ValidationError(`--sample-rate must be one of ${VIENEU_SAMPLE_RATES.join(", ")}`);
  }
  if (format === "opus" && rate !== 48000) {
    throw new ValidationError("opus is always 48000 Hz");
  }
  if (format === "ulaw" && rate !== 8000) {
    throw new ValidationError("ulaw is always 8000 Hz");
  }
  return rate;
}

export function parseSpeed(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const speed = Number(value.trim());
  if (value.trim() === "" || !Number.isFinite(speed)) {
    throw new ValidationError("--speed must be a number");
  }
  if (speed < VIENEU_SPEED_MIN || speed > VIENEU_SPEED_MAX) {
    throw new ValidationError(
      `--speed must be between ${VIENEU_SPEED_MIN} and ${VIENEU_SPEED_MAX} (the range VieNeu v4 honours)`,
    );
  }
  return speed;
}

/** [tags] v4 cannot voice (not a cue, alias or pause of at most 10 s): it deletes them. */
export function unsupportedCueTags(text: string): string[] {
  const known = new Set(
    [...VIENEU_V4_CUE_TAGS, ...VIENEU_V4_CUE_ALIASES].map((t) => t.normalize("NFC").toLowerCase()),
  );
  const found = new Set<string>();
  for (const match of text.matchAll(/\[([^\]\n]{1,40})\]/g)) {
    const tag = (match[1] ?? "").trim().normalize("NFC").toLowerCase();
    if (!known.has(tag) && !isVieneuPauseTag(tag)) found.add(`[${match[1]}]`);
  }
  return [...found];
}

/** Lower case without Vietnamese accents, for matching names. */
export const foldText = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
