/**
 * Epoch milliseconds of `--since`: an age (30m, 12h, 7d, 2w) before `now`, or an
 * ISO date. Never before 1970, so an age longer than that means every run and
 * the result can always be written as a date.
 */
export function parseSince(value: string, now = Date.now()): number {
  const m = value.trim().match(/^(\d+(?:\.\d+)?)\s*([smhdw])$/i);
  if (!m) {
    const t = Date.parse(value);
    if (Number.isNaN(t))
      throw new Error(`Invalid --since: ${value}. Use 30m, 12h, 7d or an ISO date.`);
    return t;
  }
  const unit = { s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7, w: 6.048e8 }[m[2]?.toLowerCase() as "s"];
  return Math.max(0, now - Number(m[1]) * unit);
}
