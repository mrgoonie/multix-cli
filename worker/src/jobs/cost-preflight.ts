/** The price check of a run before anything is started, for every client. */

import {
  API_BUDGET_FIELDS,
  checkBudget,
  estimateCommand,
  parseCostPolicy,
} from "../../../src/budget/command-cost.js";
import { BudgetError } from "../../../src/core/errors.js";
import { positionalModelDefaults, withInputNames } from "./run-price.js";

/**
 * The CLI's --estimate / --max-cost for multix_run, from the same pricing
 * code: an estimate-only call returns the price and never starts a job; a
 * budget the run cannot be proven to fit throws (nothing is started).
 */
export function costPreflight(
  command: string,
  args: {
    options?: Record<string, unknown>;
    /** Positionals: `fal run` / `atlas run` take the model id first. */
    args?: readonly string[];
    /** File options given as URLs; the container downloads them, so the price never reads them. */
    inputs?: Record<string, unknown>;
    estimate?: boolean;
    max_cost_usd?: number;
    cost_policy?: string;
  },
): Record<string, unknown> | undefined {
  if (!args.estimate && args.max_cost_usd === undefined) return undefined;
  const estimate = estimateCommand(
    command,
    withInputNames(args.options, args.inputs),
    positionalModelDefaults(command, args.args),
  );
  let budget: Record<string, unknown> | undefined;
  if (args.max_cost_usd !== undefined) {
    const policy = parseCostPolicy(args.cost_policy);
    try {
      checkBudget(estimate, args.max_cost_usd, policy, API_BUDGET_FIELDS);
      budget = { ok: true, max_cost_usd: args.max_cost_usd, policy };
    } catch (error) {
      if (!args.estimate || !(error instanceof BudgetError)) throw error;
      budget = {
        ok: false,
        max_cost_usd: args.max_cost_usd,
        policy,
        code: error.code,
        message: error.message,
      };
    }
  }
  if (!args.estimate) return undefined;
  return { estimate_only: true, command, estimate, ...(budget ? { budget } : {}) };
}
