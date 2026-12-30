/**
 * Node side of an analysis: read the video, send it to Gemini and keep the
 * result beside it as `<video>.analysis.json`.
 */

import fs from "node:fs";
import path from "node:path";
import { ProviderError, ValidationError } from "../core/errors.js";
import type { Logger } from "../core/logger.js";
import { describeFile } from "../media-library/file-upload.js";
import { withGeminiKey } from "../providers/gemini/key-pool.js";
import { inlinePart, shouldUseFileApi, uploadLocalFile } from "../providers/gemini/local-files.js";
import { getMimeType } from "../providers/gemini/task-resolver.js";
import {
  type Analysis,
  type Generation,
  parseAnalysis,
  parseGeneration,
} from "./analysis-document.js";
import { UnreadableAnswer, reviewVideo } from "./review-request.js";

export const SIDECAR_SUFFIX = ".analysis.json";

/** An analysis on disk; `video` is relative to the folder the file is in. */
export type Sidecar = Analysis & { video: string; video_sha256?: string };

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

export async function analyzeVideoFile(file: string, options: AnalyzeOptions): Promise<Analysis> {
  const { logger } = options;
  // Refused now rather than after the model was paid.
  parseGeneration(options.generation);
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
  ).catch(async (error: unknown) => {
    if (!(error instanceof UnreadableAnswer)) throw error;
    const kept = `${file}.analysis-answer.txt`;
    await writeUntracked(kept, error.answer);
    throw new ProviderError(`${error.message}; what it sent is in ${kept}`, "gemini", {
      cause: error,
    });
  });
}

/**
 * Written through a file handle on purpose: the run history lists the files a
 * command made, and notes about a video are not one of them.
 */
async function writeUntracked(target: string, content: string): Promise<void> {
  const handle = await fs.promises.open(target, "w");
  try {
    await handle.writeFile(content);
  } finally {
    await handle.close();
  }
}

export async function writeSidecar(video: string, analysis: Analysis): Promise<string> {
  const target = sidecarPath(video);
  const { sha256 } = await describeFile(video);
  const sidecar: Sidecar = { ...analysis, video: path.basename(video), video_sha256: sha256 };
  await writeUntracked(target, `${JSON.stringify(sidecar, null, 2)}\n`);
  return target;
}

export function readSidecar(file: string): {
  analysis: Analysis;
  video: string;
  sha256?: string;
} {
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
  const sha256 = (raw as { video_sha256?: unknown }).video_sha256;
  return { analysis, video, ...(typeof sha256 === "string" ? { sha256 } : {}) };
}
