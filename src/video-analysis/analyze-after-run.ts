/**
 * With MULTIX_ANALYZE_VIDEOS on, every video a command made is analyzed right
 * after it, and kept in the media library too when `multix library sync` is on.
 * The command has printed its result by then: a failure here only warns and
 * changes neither its output nor its exit code.
 */

import path from "node:path";
import { type HistoryEntry, readHistory } from "../agent/history-store.js";
import { createLogger } from "../core/logger.js";
import { describeFile } from "../media-library/file-upload.js";
import { requireApiKey } from "../media-library/output-sync.js";
import { RemoteLibrary } from "../media-library/remote-library.js";
import { readProfiles } from "../media-library/sync-profiles.js";
import {
  analyzeVideoFile,
  isVideoFile,
  readSidecar,
  sidecarPath,
  writeSidecar,
} from "./analyze-file.js";
import { generationOfRun } from "./generation-from-history.js";
import { REVIEW_FPS_DEFAULT, REVIEW_MODEL_DEFAULT } from "./review-request.js";
import { saveToLibrary } from "./save-to-library.js";

/** Commands that make videos with a model; editing with ffmpeg is not one. */
const NOT_GENERATING = /^(media|video|library|doc|history)\b/;

export const analyzeVideosEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  /^(1|true|on)$/i.test(env.MULTIX_ANALYZE_VIDEOS?.trim() ?? "");

export interface AfterRun {
  warn: (message: string) => void;
  note: (message: string) => void;
  /** The server whose library gets the analysis when sync is on for it. */
  server?: () => string;
}

/** The same bytes were analyzed before: asking again would only cost money. */
async function alreadyAnalyzed(video: string): Promise<boolean> {
  try {
    return readSidecar(sidecarPath(video)).sha256 === (await describeFile(video)).sha256;
  } catch {
    return false;
  }
}

function libraryFor(server: (() => string) | undefined): RemoteLibrary | null {
  if (!server || !process.env.MULTIX_API_KEY?.trim()) return null;
  const url = server();
  if (!readProfiles().some((p) => p.enabled && p.server === url)) return null;
  return new RemoteLibrary(url, requireApiKey(url, "library:write"));
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export async function analyzeAfterRun(
  runId: string | undefined,
  { warn, note, server }: AfterRun,
): Promise<void> {
  if (!runId || !analyzeVideosEnabled()) return;
  const entries: HistoryEntry[] = readHistory();
  const entry = entries.find((e) => e.id === runId);
  if (!entry || NOT_GENERATING.test(entry.command)) return;
  const videos = (entry.outputs ?? [])
    .map((output) => path.resolve(entry.cwd, output.path))
    .filter(isVideoFile);
  if (videos.length === 0) return;
  // A spending limit covers the generation only, so nothing more is bought under one.
  if (entry.argv.some((a) => a === "--max-cost" || a.startsWith("--max-cost="))) {
    warn("Videos were not analyzed because --max-cost was given; run multix video analyze");
    return;
  }
  for (const video of videos) {
    try {
      if (await alreadyAnalyzed(video)) continue;
      const analysis = await analyzeVideoFile(video, {
        generation: generationOfRun(entry, entries),
        model: process.env.MULTIX_ANALYZE_MODEL?.trim() || REVIEW_MODEL_DEFAULT,
        fps: REVIEW_FPS_DEFAULT,
        language: "English",
        logger: createLogger({ verbose: false }),
      });
      note(`Analyzed (paid, Gemini): ${await writeSidecar(video, analysis)}`);
    } catch (error) {
      warn(`${video} was not analyzed: ${reason(error)}. Run: multix video analyze "${video}"`);
      continue;
    }
    try {
      const library = libraryFor(server);
      if (!library) continue;
      const { analysis } = readSidecar(sidecarPath(video));
      note(`Saved to the library: ${await saveToLibrary(library, video, analysis)}`);
    } catch (error) {
      warn(
        `The analysis is not in the library: ${reason(error)}. Run: multix video save "${sidecarPath(video)}"`,
      );
    }
  }
}
