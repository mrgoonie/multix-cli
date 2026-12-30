/** Adaptive evidence uses decoded source frames and their presentation timestamps. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execa } from "execa";
import { ffmpegErrorMessage } from "../commands/media/ffmpeg-runner.js";
import { firstAudio, firstVideo, probeMedia } from "../commands/media/media-probe.js";
import { assertLocalPath, ffInput } from "../commands/media/media-source.js";
import { ProviderError, ValidationError } from "../core/errors.js";
import type { QaRange } from "./types.js";

export type Interval = Pick<QaRange, "start_s" | "end_s">;
export type Sample = { time: number; data: string };
export type Detail = Interval & { samples: Sample[]; parent: QaRange };

export async function inspectVideo(file: string) {
  assertLocalPath(file);
  const resolved = path.resolve(file);
  const probe = await probeMedia(resolved, { timeoutMs: 30_000 });
  const stream = firstVideo(probe);
  if (!stream) throw new ValidationError("A video track is required for film QA");
  const duration = stream.duration_s ?? probe.duration_s;
  const fps = stream.avg_frame_rate?.value ?? stream.r_frame_rate?.value;
  if (!duration || duration < 0.000001 || !fps || fps < 0.01 || fps > 1000)
    throw new ValidationError("Film QA requires a known video duration and frame rate");
  return {
    resolved,
    formatName: probe.format_name,
    index: stream.index,
    audio: Boolean(firstAudio(probe)),
    audioIndex: firstAudio(probe)?.index,
    duration,
    fps,
  };
}

export function windows(duration: number, seconds: number): Interval[] {
  if (!Number.isFinite(seconds) || seconds < 0.25 || seconds > 30)
    throw new ValidationError("Film QA window must be between 0.25 and 30 seconds");
  const count = Math.ceil(duration / seconds - 1e-10);
  if (count > 32)
    throw new ValidationError(
      "Film QA supports up to 32 windows. Increase the window size or split the clip",
    );
  return Array.from({ length: count }, (_, index) => ({
    start_s: Number((index * seconds).toFixed(9)),
    end_s: index === count - 1 ? duration : Number(((index + 1) * seconds).toFixed(9)),
  }));
}

const MAX_SAMPLES = 96;
const MAX_TARGETS = 8;

// Select the first original frame in each time bin. The fps filter would discard
// the original PTS and duplicate frames on slower, variable-rate sources.
function selectExpression(targets: QaRange[]): string {
  const duration = targets.reduce((sum, t) => sum + (t.end_s - t.start_s), 0);
  const rate = Math.min(12, (MAX_SAMPLES - targets.length) / duration);
  return targets
    .map(({ start_s, end_s }) => {
      const bin = (time: string) => `floor((${time}-${start_s})*${rate}+1e-9)`;
      return `gte(t,${start_s})*lt(t,${end_s})*if(isnan(prev_selected_t),1,gt(${bin("t")},${bin("prev_selected_t")}))`;
    })
    .join("+");
}

async function sampleFrames(
  source: Awaited<ReturnType<typeof inspectVideo>>,
  expression: string,
): Promise<Sample[]> {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "multix-qa-"));
  try {
    const result = await execa(
      "ffmpeg",
      [
        "-nostdin",
        "-hide_banner",
        "-nostats",
        "-loglevel",
        "info",
        ...ffInput(source.resolved, source),
        "-map",
        `0:${source.index}`,
        "-an",
        "-vf",
        `select='${expression}',scale='min(768,iw)':'min(768,ih)':force_original_aspect_ratio=decrease,showinfo`,
        "-frames:v",
        String(MAX_SAMPLES),
        "-vsync",
        "0",
        "-q:v",
        "3",
        "frame-%03d.jpg",
      ],
      { cwd: stage, stdin: "ignore", timeout: 120_000, maxBuffer: 4 * 1024 * 1024, reject: false },
    );
    if (result.exitCode !== 0)
      throw new ProviderError(ffmpegErrorMessage(result.stderr, "Frame sampling failed"), "ffmpeg");

    const frames: Sample[] = [];
    for (const match of result.stderr.matchAll(
      /Parsed_showinfo_[^\r\n]*?\bn:\s*(\d+)\s+pts:\s*-?\d+\s+pts_time:\s*([\d.e+-]+)/g,
    )) {
      const time = Number(match[2]);
      const file = path.join(stage, `frame-${String(Number(match[1]) + 1).padStart(3, "0")}.jpg`);
      if (Number.isFinite(time) && fs.existsSync(file))
        frames.push({ time, data: fs.readFileSync(file).toString("base64") });
    }
    return frames;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/** Decode once and bind every observation to its actual source timestamp. */
export async function midpointFrames(
  source: Awaited<ReturnType<typeof inspectVideo>>,
  intervals: Interval[],
) {
  const half = intervals.map((r) => (r.start_s + r.end_s) / 2 - 1e-7);
  const expression = intervals
    .map(
      (r, i) =>
        `gte(t,${half[i]})*lt(t,${r.end_s})*if(isnan(prev_selected_t),1,lt(prev_selected_t,${half[i]}))`,
    )
    .join("+");
  const frames = await sampleFrames(source, expression);
  return intervals.map((r, i) =>
    frames.find((f) => f.time >= (half[i] ?? r.start_s) - 0.00001 && f.time < r.end_s),
  );
}

/** Partition on observed PTS only. Each smaller interval needs at least two samples. */
export async function detailWindows(
  source: Awaited<ReturnType<typeof inspectVideo>>,
  ranges: QaRange[],
): Promise<Detail[]> {
  const candidates = ranges
    .filter((r) => r.decision !== "keep")
    .sort(
      (a, b) =>
        Number(b.decision === "reject") - Number(a.decision === "reject") || a.score - b.score,
    )
    .slice(0, MAX_TARGETS);
  const targets: QaRange[] = [];
  // Keep at least ~3 samples/s even for the longest allowed window.
  let remaining = 30;
  for (const r of candidates) {
    if (r.end_s - r.start_s > remaining + 1e-9) continue;
    targets.push(r);
    remaining -= r.end_s - r.start_s;
  }
  targets.sort((a, b) => a.start_s - b.start_s);
  if (targets.length === 0) return [];
  const frames = await sampleFrames(source, selectExpression(targets));
  return targets.flatMap((parent) => {
    const within = frames.filter((f) => f.time >= parent.start_s && f.time < parent.end_s);
    const parts = Math.min(4, Math.floor(within.length / 2));
    return Array.from({ length: parts }, (_, i) => {
      const start = Math.floor((i * within.length) / parts);
      const end = Math.floor(((i + 1) * within.length) / parts);
      return {
        parent,
        start_s: start > 0 ? (within[start]?.time ?? parent.start_s) : parent.start_s,
        end_s: within[end]?.time ?? parent.end_s,
        samples: within.slice(start, end),
      };
    });
  });
}
