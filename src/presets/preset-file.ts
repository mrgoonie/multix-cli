/**
 * The CLI's model presets: ~/.multix/presets.json, or MULTIX_PRESETS_FILE.
 * With MULTIX_DISABLE_HOME_ENV (tests) and no MULTIX_PRESETS_FILE there is no
 * file, so a developer's own presets never change a test run.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ValidationError } from "../core/errors.js";
import { type PresetBook, emptyBook, readBook } from "./model-presets.js";

export const PRESETS_FILE_ENV = "MULTIX_PRESETS_FILE";
/** Name of the preset to use for one command, or `none` for no preset. */
export const PRESET_ENV = "MULTIX_PRESET";
/** Largest presets file read: 50 presets of a few refs each fit many times over. */
const MAX_FILE_BYTES = 1024 * 1024;

/** The presets file, or undefined when presets are off (tests without MULTIX_PRESETS_FILE). */
export function presetsFile(): string | undefined {
  const override = process.env[PRESETS_FILE_ENV]?.trim();
  if (override) return path.resolve(override);
  if (process.env.MULTIX_DISABLE_HOME_ENV) return undefined;
  return path.join(os.homedir(), ".multix", "presets.json");
}

/** The stored presets; a missing file is an empty book, an unreadable one an error. */
export function readPresetFile(file: string | undefined = presetsFile()): PresetBook {
  if (!file) return emptyBook();
  let text: string;
  try {
    if (fs.statSync(file).size > MAX_FILE_BYTES) {
      throw new ValidationError(
        `${file} is larger than ${MAX_FILE_BYTES} bytes; not a presets file`,
      );
    }
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyBook();
    throw error;
  }
  try {
    return readBook(JSON.parse(text));
  } catch {
    throw new ValidationError(
      `${file} is not valid JSON; fix or remove it (multix presets list shows what is stored)`,
    );
  }
}

/** Write the book atomically (temp file + rename), readable only by the user. */
export function writePresetFile(
  book: PresetBook,
  file: string | undefined = presetsFile(),
): string {
  if (!file) {
    throw new ValidationError(
      `Presets are disabled here (MULTIX_DISABLE_HOME_ENV); set ${PRESETS_FILE_ENV} to a file`,
    );
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(book, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
  return file;
}
