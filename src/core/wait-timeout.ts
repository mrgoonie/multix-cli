import { ValidationError } from "./errors.js";

/**
 * Parse a `--wait-timeout <ms>` value. A typo must fail before any paid
 * request, not turn into a zero-length wait that abandons an accepted job.
 */
export function parseWaitTimeoutMs(value: string): number {
  const text = value.trim();
  const ms = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(ms) || ms <= 0)
    throw new ValidationError("--wait-timeout must be a positive number of milliseconds");
  return ms;
}
