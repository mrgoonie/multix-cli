/** Checks shared by everything that reads library input from a client. */

import { LibraryError } from "./library-errors.js";

export function bad(message: string): never {
  throw new LibraryError("bad_request", message);
}

export const isEmpty = (value: unknown): boolean =>
  value === undefined || value === null || value === "";

export function text(value: unknown, name: string, max: number): string | undefined {
  if (isEmpty(value)) return undefined;
  if (typeof value !== "string" || value.length > max) {
    bad(`${name} must be text of at most ${max} characters`);
  }
  return value as string;
}

export function oneOf<T extends string>(
  value: unknown,
  name: string,
  values: readonly T[],
): T | undefined {
  if (isEmpty(value)) return undefined;
  if (!values.includes(value as T)) bad(`${name} must be one of: ${values.join(", ")}`);
  return value as T;
}

export function wholeNumber(value: unknown, name: string, min: number, max: number): number {
  const n = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) {
    bad(`${name} must be a whole number from ${min} to ${max}`);
  }
  return n as number;
}

export function flag(value: unknown, name: string): boolean {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return bad(`${name} must be true or false`);
}
