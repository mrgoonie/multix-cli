/** Loudness over time, for drawing. */

/** The loudest value in each of `count` equal parts, 0 to 1, with the loudest part of all at 1. */
export function peaks(channels: Float32Array[], count: number): number[] {
  const length = channels[0]?.length ?? 0;
  if (length === 0 || count < 1) return [];
  // Long recordings: looking at some of the values of each part is enough to draw it.
  const step = Math.max(1, Math.floor(length / count / 400));
  const parts = Array.from(
    { length: Math.min(count, length) },
    (_, i, all = Math.min(count, length)) => {
      const end = Math.floor(((i + 1) * length) / all);
      let top = 0;
      for (let at = Math.floor((i * length) / all); at < end; at += step) {
        for (const channel of channels) top = Math.max(top, Math.abs(channel[at] ?? 0));
      }
      return top;
    },
  );
  const loudest = Math.max(...parts);
  return loudest === 0 ? parts : parts.map((part) => part / loudest);
}
