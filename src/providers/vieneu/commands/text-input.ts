/** The text to speak, from --text, --prompt or --text-file (both VieNeu backends). */

import fs from "node:fs";
import path from "node:path";
import { ValidationError } from "../../../core/errors.js";

const MAX_TEXT_FILE_BYTES = 1024 * 1024;

export interface SpeechTextOptions {
  text?: string;
  prompt?: string;
  textFile?: string;
}

function readText(file: string): string {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new ValidationError(`--text-file file not found: ${file}`);
  }
  if (fs.statSync(resolved).size > MAX_TEXT_FILE_BYTES) {
    throw new ValidationError(`--text-file is larger than ${MAX_TEXT_FILE_BYTES} bytes`);
  }
  return fs.readFileSync(resolved, "utf8").replace(/^\uFEFF/, "");
}

export function readSpeechText(opts: SpeechTextOptions): string {
  if (opts.text !== undefined && opts.prompt !== undefined) {
    throw new ValidationError("--text and --prompt are the same flag: give only one");
  }
  const inline = opts.text ?? opts.prompt;
  if (inline !== undefined && opts.textFile !== undefined) {
    throw new ValidationError("--text and --text-file cannot be combined");
  }
  if (inline === undefined && opts.textFile === undefined) {
    throw new ValidationError("Provide the text with --text, --prompt or --text-file");
  }
  const text = opts.textFile !== undefined ? readText(opts.textFile) : (inline as string);
  if (text.trim() === "") throw new ValidationError("The text to speak is empty");
  return text;
}
