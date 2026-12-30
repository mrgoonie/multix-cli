/** Measure the decoded tracks independently of the model and the sampling cadence. */
import { analyzeMedia } from "../commands/media/media-analyze.js";
import { ProviderError } from "../core/errors.js";
import type { inspectVideo } from "./frames.js";
import type { QaDefect, QaRange } from "./types.js";

const BLACK_SECONDS = 0.5;
const FREEZE_SECONDS = 1;
const SILENCE_SECONDS = 2;
const TIME_TOLERANCE = 0.001;

export async function inspectTechnical(
  source: Awaited<ReturnType<typeof inspectVideo>>,
): Promise<{ audio: "absent" | "present" | "silent"; events: QaDefect[] }> {
  const { duration, audioIndex } = source;
  // At EOF blackdetect reports the timestamp of the last frame, not its end.
  // Start measuring early enough to retain a hold exactly at the duration limit.
  const frame = 1 / source.fps;
  const detectAfter = Math.max(0, BLACK_SECONDS - frame - TIME_TOLERANCE);
  const silenceAfter = Math.min(SILENCE_SECONDS, Math.max(0, duration - TIME_TOLERANCE));
  const result = await analyzeMedia(source.resolved, {
    formatName: source.formatName,
    timeoutMs: 120_000,
    video: {
      streamIndex: source.index,
      black: { minDurationS: detectAfter, pixelThreshold: 0.035, pictureThreshold: 0.995 },
      freeze: { noiseDb: -65, minDurationS: detectAfter },
    },
    audio:
      audioIndex === undefined
        ? undefined
        : {
            streamIndex: audioIndex,
            silence: { noiseDb: -50, minDurationS: silenceAfter },
          },
  });
  if (!result.completed || result.decode_error_count || result.decoded_s === null)
    throw new ProviderError(
      result.timed_out
        ? "FFmpeg technical scan timed out"
        : "FFmpeg technical scan failed to decode the source",
      "ffmpeg",
    );

  const events: QaDefect[] = [];
  const lastHold = result.freeze.at(-1);
  for (const black of result.black) {
    // A closed freeze ending on the last frame means that frame actually changed.
    const throughEnd =
      lastHold?.open_end &&
      lastHold.start_s <= black.end_s &&
      duration - black.end_s <= frame + TIME_TOLERANCE;
    const end_s = throughEnd ? duration : Math.min(black.end_s, duration);
    if (end_s - black.start_s >= BLACK_SECONDS)
      events.push({
        type: "black",
        start_s: black.start_s,
        end_s,
        severity: "major",
        probability: 1,
      });
  }
  const blacks = events.slice();
  // At low frame rates freezedetect can report a single normal frame as a hold.
  const minimumHold = Math.max(FREEZE_SECONDS, 2 * frame - TIME_TOLERANCE);
  const addHold = (start_s: number, end_s: number) => {
    if (end_s - start_s >= minimumHold)
      events.push({ type: "freeze", start_s, end_s, severity: "minor", probability: 1 });
  };
  // A black run also looks like a freeze. Keep only the remaining nonblack holds.
  for (const hold of result.freeze) {
    let start = hold.start_s;
    const end = hold.open_end ? duration : Math.min(hold.end_s, duration);
    for (const black of blacks) {
      if (black.end_s <= start) continue;
      if (black.start_s >= end) break;
      addHold(start, black.start_s);
      start = black.end_s;
    }
    addHold(start, end);
  }
  let silent = false;
  for (const gap of result.silence) {
    const end_s = Math.min(gap.end_s, duration);
    if (end_s <= gap.start_s) continue;
    const wholeTrack = gap.start_s <= TIME_TOLERANCE && duration - end_s <= TIME_TOLERANCE;
    if (wholeTrack) silent = true;
    if (wholeTrack || end_s - gap.start_s >= SILENCE_SECONDS)
      events.push({
        type: "silence",
        start_s: gap.start_s,
        end_s,
        severity: "minor",
        probability: 1,
      });
  }
  events.sort((a, b) => a.start_s - b.start_s);
  return { audio: !source.audio ? "absent" : silent ? "silent" : "present", events };
}

/** A static pose or quiet soundtrack can be intentional. Keep the model's scores and any veto. */
export function applyTechnical(ranges: QaRange[], events: QaDefect[]): void {
  for (const range of ranges) {
    for (const event of events) {
      const start_s = Math.max(range.start_s, event.start_s);
      const end_s = Math.min(range.end_s, event.end_s);
      if (start_s >= end_s) continue;
      if (
        !range.defects.some(
          (d) => d.type === event.type && d.start_s === start_s && d.end_s === end_s,
        )
      )
        range.defects.push({ ...event, start_s, end_s });
      if (event.severity === "major") range.decision = "reject";
      else if (range.decision !== "reject") range.decision = "review";
    }
  }
}
