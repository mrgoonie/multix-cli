/**
 * The provider and model a job runs, recorded with the job (JobRecord) so a
 * catalogue review can name the exact offering a job backs. Only a target
 * the request fixes is returned: when the model is picked at run time (no
 * --model and no catalog default, a speech provider's env default) or a
 * fallback route may run instead, there is none, and such a job cannot back
 * a review.
 */

import type { CliOption } from "./cli-catalog-types.js";
import type { OptionValues } from "./run-option-caps.js";
import { POSITIONAL_MODEL_COMMANDS } from "./run-price.js";

export interface RunTarget {
  provider: string;
  model: string;
}

/** Commands that route to a provider named by --provider or a `provider:model` --model. */
const ROUTING_GROUPS: ReadonlySet<string> = new Set(["generate", "speech"]);

function single(values: OptionValues, name: string): string | undefined {
  const value = values.get(name);
  return Array.isArray(value) && value.length === 1 ? value[0] : undefined;
}

function defaultModel(option: CliOption | undefined): string | undefined {
  return typeof option?.default === "string" && option.default ? option.default : undefined;
}

export function runTarget(
  group: string,
  options: ReadonlyMap<string, CliOption>,
  values: OptionValues,
): RunTarget | undefined {
  if (!options.has("model")) return undefined;
  if (!ROUTING_GROUPS.has(group)) {
    const model = single(values, "model") ?? defaultModel(options.get("model"));
    return model ? { provider: group, model } : undefined;
  }
  // A fallback route runs another provider or model when the first has no key.
  if (values.has("fallback")) return undefined;
  const named = single(values, "model");
  const colon = named?.indexOf(":") ?? -1;
  const prefixed = named && colon > 0 ? named.slice(0, colon) : undefined;
  const model = named && colon > 0 ? named.slice(colon + 1) : named;
  const flag = single(values, "provider")?.split(":")[0];
  if (flag && prefixed && flag !== prefixed) return undefined;
  const provider = flag || prefixed;
  return provider && model ? { provider, model } : undefined;
}

/** The target of a pass-through run that takes its model as the first positional. */
export function positionalTarget(
  command: string,
  group: string,
  positionals: readonly string[],
): RunTarget | undefined {
  const model = POSITIONAL_MODEL_COMMANDS.has(command) ? positionals[0] : undefined;
  return model ? { provider: group, model } : undefined;
}
