/**
 * With MULTIX_ANALYZE_VIDEOS on, every video a command made is analyzed right
 * after it. The command has printed its result by then: a failure here only
 * warns and changes neither its output nor its exit code.
 */

import path from "node:path";
import { readHistory } from "../agent/history-store.js";
import { createLogger } from "../core/logger.js";
import { analyzeVideoFile, isVideoFile, writeSidecar } from "./analyze-file.js";
import { generationOf } from "./generation-from-history.js";
import { REVIEW_FPS_DEFAULT, REVIEW_MODEL_DEFAULT } from "./review-request.js";

/** Commands that make videos with a model; editing with ffmpeg is not one. */
const NOT_GENERATING = /^(media|video|library|doc|history)\b/;

export const analyzeVideosEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  /^(1|true|on)$/i.test(env.MULTIX_ANALYZE_VIDEOS?.trim() ?? "");

export async function analyzeAfterRun(
  runId: string | undefined,
  warn: (message: string) => void,
  note: (message: string) => void,
): Promise<void> {
  if (!runId || !analyzeVideosEnabled()) return;
  const entry = readHistory().find((e) => e.id === runId);
  if (!entry || NOT_GENERATING.test(entry.command)) return;
  for (const output of entry.outputs ?? []) {
    const video = path.resolve(entry.cwd, output.path);
    if (!isVideoFile(video)) continue;
    try {
      const analysis = await analyzeVideoFile(video, {
        generation: generationOf(entry),
        model: process.env.MULTIX_ANALYZE_MODEL?.trim() || REVIEW_MODEL_DEFAULT,
        fps: REVIEW_FPS_DEFAULT,
        language: "English",
        logger: createLogger({ verbose: false }),
      });
      note(`Analysis of ${output.path}: ${await writeSidecar(video, analysis)}`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      warn(`${output.path} was not analyzed: ${reason}. Run: multix video analyze "${video}"`);
    }
  }
}
