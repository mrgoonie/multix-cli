/**
 * Before a command runs: when it takes --model and none was given on the
 * command line, take the model from the active preset (MULTIX_PRESET, else
 * the default preset in ~/.multix/presets.json). Registered before the agent
 * runtime's own hook, so the cost pre-flight, the history entry and the
 * envelope all see the chosen model.
 */

import type { Command } from "commander";
import { run } from "../agent/run-state.js";
import { createLogger } from "../core/logger.js";
import {
  NO_PRESET,
  type PresetBook,
  type PresetChoice,
  activePreset,
  presetApplies,
  presetChoice,
} from "./model-presets.js";
import { PRESET_ENV, readPresetFile } from "./preset-file.js";

// stderr: stdout stays the command's own output (it may be piped).
const log = createLogger({ verbose: false, stderr: true });

function commandPath(cmd: Command): string {
  const names: string[] = [];
  for (let c: Command | null = cmd; c?.parent; c = c.parent) names.unshift(c.name());
  return names.join(" ");
}

/** Given on the command line (or by a façade that passed it on). */
function given(action: Command, attribute: string): boolean {
  const source = action.getOptionValueSource(attribute);
  return source !== undefined && source !== "default";
}

/**
 * The presets for one command. An unreadable file only warns, so it cannot
 * stop every command run without --model; a preset named by MULTIX_PRESET
 * still has to be found, so that case fails.
 */
function presetBook(selected: string | undefined): PresetBook | undefined {
  // Presets switched off for this run: the file is not read (nor warned about).
  if (selected?.trim() === NO_PRESET) return undefined;
  try {
    return readPresetFile();
  } catch (error) {
    if (selected && selected !== NO_PRESET) throw error;
    log.warn(`Model presets not used: ${(error as Error).message}`);
    return undefined;
  }
}

/** The preset choice for `action`, or undefined when no preset applies. */
export function choiceFor(
  action: Command,
  selected = process.env[PRESET_ENV],
): PresetChoice | undefined {
  if (!action.options.some((o) => o.long === "--model") || given(action, "model")) return undefined;
  const command = commandPath(action);
  if (!presetApplies(command)) return undefined;
  const book = presetBook(selected);
  const preset = book && activePreset(book, selected);
  if (!preset) return undefined;
  const givenNames = action.options
    .filter((o) => o.long && given(action, o.attributeName()))
    .map((o) => (o.long as string).replace(/^--/, ""));
  const hasProvider = action.options.some((o) => o.long === "--provider");
  const provider =
    hasProvider && given(action, "provider")
      ? String(action.getOptionValue("provider"))
      : undefined;
  return presetChoice(preset, {
    command,
    ...(command === "generate" && typeof action.args[0] === "string"
      ? { task: action.args[0] }
      : {}),
    ...(provider ? { provider } : {}),
    given: givenNames,
  });
}

/** Insert `--name value` pairs before a `--` separator, so a replay of argv runs the same model. */
export function recordInArgv(argv: string[], options: Record<string, string>): void {
  const flags = Object.entries(options).flatMap(([name, value]) => [`--${name}`, value]);
  const end = argv.indexOf("--");
  if (end === -1) argv.push(...flags);
  else argv.splice(end, 0, ...flags);
}

export function applyPresetBeforeAction(program: Command): void {
  program.hook("preAction", (_root, action) => {
    // Only the outermost command takes a preset. A provider command a façade
    // (`multix generate`) runs inside it gets what the façade chose: if the
    // façade's task has no preset model, the inner command must not pick one
    // for another of its tasks.
    if (run.actionStarted) return;
    const choice = choiceFor(action);
    if (!choice) return;
    for (const [name, value] of Object.entries(choice.options)) {
      action.setOptionValueWithSource(name, value, "config");
    }
    recordInArgv(run.argv, choice.options);
    run.preset = {
      name: choice.preset,
      task: choice.task,
      model: `${choice.provider}:${choice.model}`,
    };
    if (!run.json) {
      log.info(
        `Model ${choice.provider}:${choice.model} from preset "${choice.preset}" (${choice.task})`,
      );
    }
  });
}
