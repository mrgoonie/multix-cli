import { ValidationError } from "./errors.js";

/** Epoch milliseconds of `--since`: an age (30m, 12h, 7d, 2w) before `now`, or an ISO date. */
export function parseSince(value: string, now = Date.now()): number {
  const m = value.trim().match(/^(\d+(?:\.\d+)?)\s*([smhdw])$/i);
  if (!m) {
    const t = Date.parse(value);
    if (Number.isNaN(t))
      throw new Error(`Invalid --since: ${value}. Use 30m, 12h, 7d or an ISO date.`);
    return t;
  }
  // An age past 1970 means every run; clamped, it is still a valid date.
  const unit = { s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7, w: 6.048e8 }[m[2]?.toLowerCase() as "s"];
  return Math.max(0, now - Number(m[1]) * unit);
}

/**
 * The optional `since` filter of the catalogue views (CLI, MCP and REST): the
 * same two forms as `--since`. Empty means no filter.
 */
export function sinceFilter(value: string | undefined, now?: number): number | undefined {
  if (!value) return undefined;
  try {
    return parseSince(value, now);
  } catch {
    throw new ValidationError(
      `Invalid since: ${value}. Use an age (30m, 12h, 7d) or an ISO date such as 2026-12-01.`,
    );
  }
}
