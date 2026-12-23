/** Which moment of a video to show for the next or the previous frame. */

/** Used until the video has shown how long its frames are. */
const USUAL_FPS = 30;
const RATES = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120];

/** Frames per second from the times frames were shown at; null when they do not tell. */
export function frameRate(times: number[]): number | null {
  const sorted = [...new Set(times)].sort((a, b) => a - b);
  const gaps = sorted.slice(1).map((time, i) => time - (sorted[i] as number));
  // Frames are skipped now and then, so the shortest gap is about one frame. The
  // times are rounded, so the rate comes from all frames between first and last.
  const shortest = Math.min(...gaps.filter((gap) => gap > 0.002));
  if (!Number.isFinite(shortest)) return null;
  const frames = gaps.reduce((sum, gap) => sum + Math.round(gap / shortest), 0);
  const fps = frames / ((sorted.at(-1) as number) - (sorted[0] as number));
  const off = (rate: number) => Math.abs(rate - fps) / rate;
  const nearest = RATES.reduce((best, rate) => (off(rate) < off(best) ? rate : best));
  return off(nearest) < 0.004 ? nearest : fps;
}

/**
 * The time in the middle of the frame `step` frames away from the one shown
 * at `time`, so rounding never lands on its neighbour.
 */
export function frameTime(
  time: number,
  step: number,
  fps: number | null,
  duration: number,
): number {
  const rate = fps ?? USUAL_FPS;
  const frame = Math.max(0, Math.floor(time * rate + 0.01) + step);
  const last = Number.isFinite(duration) ? Math.max(0, duration - 0.5 / rate) : (frame + 1) / rate;
  return Math.min((frame + 0.5) / rate, last);
}
