/**
 * Operator caps for `multix_run`, the same limits the Worker's own image and
 * video tools enforce (MULTIX_MCP_MAX_OUTPUTS, MULTIX_MCP_MAX_VIDEO_SECONDS,
 * MULTIX_MCP_ALLOWED_RESOLUTIONS), plus MULTIX_MCP_MAX_AUDIO_SECONDS for
 * generated audio, and MULTIX_MCP_ALLOWED_IMAGE_MODELS and
 * MULTIX_MCP_ALLOWED_VIDEO_MODELS for the models of image and video commands.
 * Applied to the value the CLI would really use: the caller's value, or else
 * the CLI default.
 */

import { commandCapability } from "../../../src/capabilities/command-capabilities.js";
import { BudgetError, ValidationError } from "../../../src/core/errors.js";
import type { Limits } from "../config.js";
import type { CliOption } from "./cli-catalog-types.js";
import type { CapRules, CommandPolicy } from "./cli-command-policy.js";

/** Values per option name after validation: strings, or `true` for a bare flag. */
export type OptionValues = Map<string, string[] | true>;

function single(values: OptionValues, name: string): string | undefined {
  const value = values.get(name);
  return Array.isArray(value) ? value[0] : undefined;
}

function defaultString(option: CliOption | undefined): string | undefined {
  const value = option?.default;
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

/** `720p`, `1080P` and `RESOLUTION_720` all normalise to `720p`; other forms are kept lower-cased. */
export function normaliseResolution(raw: string): string {
  const lower = raw.trim().toLowerCase();
  const digits = /^(?:resolution_)?(\d{3,4})p?$/.exec(lower);
  return digits ? `${digits[1]}p` : lower;
}

/**
 * Plain decimals of at least 1 only. Every CLI parser (parseInt, Number, a
 * digits check, or the provider reading the raw string) then reads at most the
 * value checked here, and never 0: a form like `100e-2` would pass as 1 and
 * reach the provider as 100, and `0.5` would reach it as 0.
 */
const PLAIN_NUMBER_RE = /^\d+(\.\d+)?$/;

function positiveNumber(raw: string, name: string, min = 1): number {
  const n = Number(raw);
  if (!PLAIN_NUMBER_RE.test(raw.trim()) || n < min)
    throw new ValidationError(`--${name} must be a plain decimal number of at least ${min}`);
  return n;
}

/**
 * Check caps and, where the CLI default could exceed the duration cap, set
 * the server default instead. Mutates `values`.
 */
export function applyCaps(
  rules: CapRules | undefined,
  options: ReadonlyMap<string, CliOption>,
  values: OptionValues,
  limits: Limits,
): void {
  for (const name of rules?.count ?? []) {
    const raw = single(values, name) ?? defaultString(options.get(name));
    if (raw !== undefined && positiveNumber(raw, name) > limits.maxOutputs) {
      throw new ValidationError(`--${name} must be at most ${limits.maxOutputs} on this server`);
    }
  }
  for (const name of rules?.duration ?? []) {
    const given = single(values, name);
    if (given !== undefined) {
      if (positiveNumber(given, name) > limits.maxVideoSeconds) {
        throw new ValidationError(
          `--${name} must be at most ${limits.maxVideoSeconds} seconds on this server`,
        );
      }
      continue;
    }
    const fallback = defaultString(options.get(name));
    const fallbackSeconds = fallback === undefined ? Number.NaN : Number(fallback);
    if (!(fallbackSeconds > 0 && fallbackSeconds <= limits.maxVideoSeconds)) {
      // Unknown or too-long provider default: send the server default instead.
      values.set(name, [String(limits.defaultVideoSeconds)]);
    }
  }
  if (rules?.fixedSeconds !== undefined && rules.fixedSeconds > limits.maxVideoSeconds) {
    throw new ValidationError(
      `this command renders up to ${rules.fixedSeconds} seconds of video and has no length option; this server allows at most ${limits.maxVideoSeconds} seconds`,
    );
  }
  for (const rule of rules?.audioLength ?? []) {
    const { option: name, unitsPerSecond, omittedSeconds, notWith, min } = rule;
    const given = single(values, name);
    const maxUnits = limits.maxAudioSeconds * unitsPerSecond;
    if (given !== undefined) {
      if (positiveNumber(given, name, min) > maxUnits) {
        throw new ValidationError(
          `--${name} must be at most ${maxUnits} (${limits.maxAudioSeconds} seconds) on this server`,
        );
      }
    } else if (
      omittedSeconds > limits.maxAudioSeconds &&
      !notWith?.some((other) => values.has(other))
    ) {
      // The provider's own length could exceed the cap: send the cap instead.
      values.set(name, [String(maxUnits)]);
    }
  }
  for (const name of rules?.resolution ?? []) {
    if (
      rules?.fillResolution &&
      single(values, name) === undefined &&
      !defaultString(options.get(name))
    ) {
      // No value the CLI would check: send an allowed one (720p when the operator allows it).
      const fill = limits.allowedResolutions.includes("720p")
        ? "720p"
        : limits.allowedResolutions[0];
      if (fill) values.set(name, [fill]);
    }
    const raw = single(values, name) ?? defaultString(options.get(name));
    if (raw !== undefined && !limits.allowedResolutions.includes(normaliseResolution(raw))) {
      throw new ValidationError(
        `--${name} must be one of ${limits.allowedResolutions.join(", ")} on this server`,
      );
    }
  }
}

const MODEL_OPTION = "model";

/** Output kinds whose model an operator allowlist can bound. */
export type ModelAllowlistKind = "image" | "video";

const PRICE_UNIT: Record<ModelAllowlistKind, string> = {
  image: "the model sets the price of each image",
  video: "the model sets the price of each second of video",
};

/** True when `command` outputs `kind` and takes --model, so that kind's model allowlist applies. */
export function isModelCommand(
  kind: ModelAllowlistKind,
  command: string,
  options: ReadonlyMap<string, CliOption>,
): boolean {
  return options.has(MODEL_OPTION) && (commandCapability(command)?.outputs.includes(kind) ?? false);
}

function allowlistFor(kind: ModelAllowlistKind, limits: Limits): string[] {
  return kind === "image" ? limits.allowedImageModels : limits.allowedVideoModels;
}

function assertAllowedModel(
  kind: ModelAllowlistKind,
  command: string,
  group: string,
  options: ReadonlyMap<string, CliOption>,
  values: OptionValues,
  limits: Limits,
): void {
  const entries = allowlistFor(kind, limits);
  if (entries.length === 0 || !isModelCommand(kind, command, options)) return;
  // `prompt verify` generates with a Gemini image model, so Gemini's list governs it.
  const owner = group === "prompt" ? "gemini" : group;
  const prefix = `${owner}:`;
  const allowed = entries
    .filter((entry) => entry.startsWith(prefix))
    .map((entry) => entry.slice(prefix.length));
  const model = single(values, MODEL_OPTION) ?? defaultString(options.get(MODEL_OPTION));
  if (model !== undefined && allowed.includes(model)) return;
  if (allowed.length === 0) {
    throw new ValidationError(
      `"${command}" is not available on this server: no ${owner} ${kind} model is allowed (${PRICE_UNIT[kind]})`,
    );
  }
  const which = model === undefined ? "pass --model" : "--model must be";
  throw new ValidationError(
    `${which} one of ${allowed.join(", ")} for "${command}" on this server (${PRICE_UNIT[kind]})`,
  );
}

/**
 * The model sets the price of each image or second of video, so with
 * MULTIX_MCP_ALLOWED_IMAGE_MODELS (or MULTIX_MCP_ALLOWED_VIDEO_MODELS) set, a
 * command that outputs images (or video) runs only with a model listed for its
 * group (`<group>:<model>`, since one id can cost more on another provider):
 * the caller's --model, a forced model, or else the catalog default. When the
 * CLI picks the model at run time (no catalog default), the caller must name
 * one. A command with both outputs must pass both lists that are set.
 */
export function assertAllowedModels(
  command: string,
  group: string,
  options: ReadonlyMap<string, CliOption>,
  values: OptionValues,
  limits: Limits,
): void {
  assertAllowedModel("image", command, group, options, values, limits);
  assertAllowedModel("video", command, group, options, values, limits);
}

/**
 * Why the caps cannot bound this run, or undefined when they do: the command
 * is marked uncapped, the caller used an option that merges a raw request
 * body, changed an option that sets the price of each output, or the model
 * picks the number of outputs or the resolution.
 */
export function uncappedReason(
  policy: CommandPolicy,
  options: ReadonlyMap<string, CliOption>,
  values: OptionValues,
  limits: Limits,
): string | undefined {
  if (policy.uncappedSpend) return policy.uncappedSpend;
  const merged = policy.uncappedOptions?.find((name) => values.has(name));
  if (merged) return `with --${merged}, the server caps do not bound the request`;
  const priced = policy.priceOptions?.find((name) => {
    const value = values.get(name);
    if (value === undefined) return false;
    if (value === true) return true;
    const given = value[0]?.trim() ?? "";
    const fallback = defaultString(options.get(name));
    if (fallback === undefined) return true;
    const [n, d] = [Number(given), Number(fallback)];
    return Number.isFinite(n) && Number.isFinite(d) && given !== "" ? n !== d : given !== fallback;
  });
  if (priced) {
    return `--${priced} sets the price of each output, which this server's caps do not bound (omit it to use the default)`;
  }
  if (policy.caps?.countFromModel) {
    const omitted = policy.caps.count?.find((name) => !values.has(name));
    if (omitted) {
      return `--${omitted} is omitted, so the model picks the number of outputs (pass --${omitted}, at most ${limits.maxOutputs})`;
    }
  }
  if (policy.caps?.resolutionFromModel) {
    const omitted = policy.caps.resolution?.find((name) => !values.has(name));
    if (omitted) {
      return `--${omitted} is omitted, so the model picks the resolution (pass --${omitted}: ${limits.allowedResolutions.join(", ")})`;
    }
  }
  return undefined;
}

/**
 * Apply MULTIX_MCP_UNCAPPED_SPEND to a run the caps cannot bound. In `budget`
 * mode the caller must give max_cost_usd; the cost check then refuses any run
 * whose price is unknown or above it, so the run is bounded or never starts.
 */
export function assertSpendGuard(
  command: string,
  reason: string | undefined,
  limits: Limits,
  maxCostUsd: number | undefined,
): void {
  if (reason === undefined || limits.uncappedSpend === "allow") return;
  const why = `"${command}" is not bounded by this server's caps: ${reason}`;
  if (limits.uncappedSpend === "deny") {
    throw new ValidationError(`${why}. This server does not run such commands.`);
  }
  if (maxCostUsd === undefined) {
    throw new BudgetError(
      `${why}. Pass max_cost_usd (USD, next to command): the run starts only when its price is known and fits, so a command without a price estimate is refused.`,
      "BUDGET_REQUIRED",
    );
  }
}
