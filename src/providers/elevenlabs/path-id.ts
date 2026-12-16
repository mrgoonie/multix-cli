/**
 * IDs and language codes that go into an ElevenLabs URL path (runtime-neutral).
 * `new URL()` resolves `..`, and `/`, `?` or `#` would change the endpoint, so
 * anything outside the ID charset is refused before a request or file write.
 */

import { ValidationError } from "../../core/errors.js";

/** Voice and dubbing IDs and language codes all fit this charset. */
const PATH_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type PathIdKind = "voice ID" | "dubbing ID" | "language code";

/**
 * Validate `value` as one URL path segment and return it encoded.
 * `label` names the argument in the error (e.g. `--voice`), `hint` follows it.
 */
export function pathId(label: string, kind: PathIdKind, value: string, hint?: string): string {
  if (!PATH_ID.test(value)) {
    throw new ValidationError(
      `${label} must be an ElevenLabs ${kind} (letters, digits, "_" or "-"; got "${value}").${hint ? ` ${hint}` : ""}`,
    );
  }
  return encodeURIComponent(value);
}
