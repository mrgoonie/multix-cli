/**
 * The one place a missing provider credential is decided. Every node-side
 * client factory passes the credential it read through requireKey: a real run
 * stops there with MISSING_KEY, before anything is sent. In a dry run the agent
 * runtime accepts stand-ins: the command goes on with `<ENV>_NOT_SET`, so its
 * input is validated and its first request shown, and the variable is reported.
 * Requests never leave the machine in a dry run, so a stand-in is never sent.
 */

import { ConfigError } from "./errors.js";

let standInsAccepted = false;
const missing = new Set<string>();

/** Turned on by the agent runtime for a dry run; also forgets the keys recorded so far. */
export function acceptKeyStandIns(on: boolean): void {
  standInsAccepted = on;
  missing.clear();
}

/** The value sent in place of a missing key; safe in headers and URLs, and never a secret. */
export function keyStandIn(env: string): string {
  return `${env}_NOT_SET`;
}

/**
 * The credential, or for a missing one: ConfigError(`message`) on a real run,
 * a recorded stand-in on a dry run. `env` is the variable to set.
 */
export function requireKey(env: string, value: string | undefined, message: string): string {
  if (value) return value;
  if (!standInsAccepted) throw new ConfigError(message);
  missing.add(env);
  return keyStandIn(env);
}

/** Variables a stand-in replaced in this run, in the order they were needed. */
export function missingKeys(): string[] {
  return [...missing];
}

/**
 * Run `check` with a missing key as an error even in a dry run, for code that
 * picks another route when a key is not set (`speech generate --fallback`).
 */
export function withoutKeyStandIns<T>(check: () => T): T {
  const before = standInsAccepted;
  standInsAccepted = false;
  try {
    return check();
  } finally {
    standInsAccepted = before;
  }
}
