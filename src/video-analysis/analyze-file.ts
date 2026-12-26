/**
 * Node side of an analysis: read the video, send it to Gemini and keep the
 * result beside it as `<video>.analysis.json`.
 */

import fs from "node:fs";
import path from "node:path";
import { ValidationError } from "../core/errors.js";
import type { Logger } from "../core/logger.js";
import { withGeminiKey } from "../providers/gemini/key-pool.js";
import { inlinePart, shouldUseFileApi, uploadLocalFile } from "../providers/gemini/local-files.js";
import { getMimeType } from "../providers/gemini/task-resolver.js";
import { type Analysis, type Generation, parseAnalysis } from "./analysis-document.js";
import { reviewVideo } from "./review-request.js";

export const SIDECAR_SUFFIX = ".analysis.json";

/** An analysis on disk; `video` is relative to the folder the file is in. */
export type Sidecar = Analysis & { video: string };

export const sidecarPath = (video: string): string => `${video}${SIDECAR_SUFFIX}`;

export const isVideoFile = (file: string): boolean => getMimeType(file).startsWith("video/");

export function assertVideo(file: string): void {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new ValidationError(`Video not found: ${file}`);
  }
  if (!isVideoFile(file)) throw new ValidationError(`Not a video file: ${file}`);
}

export interface AnalyzeOptions {
  generation: Generation;
  model: string;
  fps: number;
  language: string;
  logger?: Logger;
}

export function analyzeVideoFile(file: string, options: AnalyzeOptions): Promise<Analysis> {
  const { logger } = options;
  // One key for both steps: an uploaded file only exists for the key that uploaded it.
  return withGeminiKey(
    async (apiKey) => {
      let video = inlinePart(file);
      if (shouldUseFileApi(file)) {
        const ref = await uploadLocalFile(file, { logger, apiKey });
        video = { fileData: { mimeType: ref.mimeType, fileUri: ref.uri } };
      }
      return reviewVideo({ ...options, video, apiKey });
    },
    { logger },
  );
}

/**
 * Written through a file handle on purpose: the run history lists the files a
 * command made, and notes about a video are not one of them.
 */
export async function writeSidecar(video: string, analysis: Analysis): Promise<string> {
  const target = sidecarPath(video);
  const sidecar: Sidecar = { ...analysis, video: path.basename(video) };
  const handle = await fs.promises.open(target, "w");
  try {
    await handle.writeFile(`${JSON.stringify(sidecar, null, 2)}\n`);
  } finally {
    await handle.close();
  }
  return target;
}

export function readSidecar(file: string): { analysis: Analysis; video: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new ValidationError(`Cannot read an analysis from ${file}`);
  }
  const analysis = parseAnalysis(raw);
  // Only a file beside the sidecar: its content must not name another file to send.
  const named = (raw as { video?: unknown }).video;
  const name = typeof named === "string" ? path.basename(named) : "";
  const video = path.join(path.dirname(file), name || path.basename(file, SIDECAR_SUFFIX));
  return { analysis, video };
}
