/**
 * The pre-flight price of a job, from the CLI's own estimator
 * (src/budget/command-cost.ts), so `--estimate`, `max_cost_usd` and account
 * budgets all use the same prices. Pure: no network, nothing is started.
 */

import { estimateCommand, isFreeCommand } from "../../../src/budget/command-cost.js";
import { UTILITY_COMMANDS } from "../../../src/capabilities/command-capabilities.js";
import type { RunPrice } from "../usage/run-cost.js";
import { GROUP_KEYS } from "./cli-command-policy.js";

/** Commands whose first positional is the model id the estimate needs. */
export const POSITIONAL_MODEL_COMMANDS: ReadonlySet<string> = new Set([
  "fal run",
  "atlas run",
  "wavespeed run",
]);

/** The estimate defaults a run's positionals give: the model of `fal run`, `atlas run` or `wavespeed run`. */
export function positionalModelDefaults(
  command: string,
  args: readonly string[] | undefined,
): { model?: string } {
  const model = POSITIONAL_MODEL_COMMANDS.has(command) ? args?.[0] : undefined;
  return model ? { model } : {};
}

/**
 * The options the CLI will see once the container has downloaded `inputs`.
 * The estimator learns that a file option is set (so it can refuse to price
 * what it cannot read, such as `fish tts --dictionary-file`), never its content.
 */
export function withInputNames(
  options: Record<string, unknown> | undefined,
  inputs: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...options };
  for (const name of Object.keys(inputs ?? {})) {
    const key = name.replace(/^-+/, "");
    if (/^[a-z][a-z0-9-]*$/.test(key) && merged[key] === undefined) merged[key] = "(input file)";
  }
  return merged;
}

/** Read-only commands: they report on, or list, what other runs started. */
const READ_ONLY_RE = /(?:^|[ -])(?:status|models|list|show|me)$/;

/** True when the command cannot start paid work: no provider key, a free quote or a read. */
export function cannotBill(command: string, keyGroups: readonly string[]): boolean {
  if (keyGroups.every((group) => (GROUP_KEYS[group] ?? []).length === 0)) return true;
  if (isFreeCommand(command)) return true;
  return UTILITY_COMMANDS.has(command) && READ_ONLY_RE.test(command);
}

export function runPrice(run: {
  command: string;
  keyGroups: readonly string[];
  options?: Record<string, unknown>;
  args?: readonly string[];
  inputs?: Record<string, unknown>;
  /** Set when the operator caps cannot bound the run; the estimate does not see that part. */
  uncappedSpend?: string;
}): RunPrice {
  if (cannotBill(run.command, run.keyGroups)) {
    return { free: true, expectedUsd: 0, holdUsd: 0, upperBound: "proven" };
  }
  const estimate = estimateCommand(
    run.command,
    withInputNames(run.options, run.inputs),
    positionalModelDefaults(run.command, run.args),
  );
  const trusted = !run.uncappedSpend || estimate.upper_bound === "proven";
  if (estimate.status !== "estimated" || !trusted || estimate.high_usd === null) {
    return { free: false, expectedUsd: null, holdUsd: null, upperBound: "none" };
  }
  return {
    free: false,
    expectedUsd: estimate.expected_usd ?? estimate.high_usd,
    holdUsd: estimate.high_usd,
    upperBound: estimate.upper_bound,
    rateId: estimate.rate?.id,
    rateSource: "list_price",
    rateDate: estimate.rate?.last_checked,
  };
}
