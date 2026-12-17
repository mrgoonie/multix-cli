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
import { type PresetChoice, activePreset, presetApplies, presetChoice } from "./model-presets.js";
import { PRESET_ENV, readPresetFile } from "./preset-file.js";

// stderr: stdout stays the command's own output (it may be piped).
const log = createLogger({ verbose: false, stderr: true });

function commandPath(cmd: Command): string {
  const names: string[] = [];
  for (let c: Command | null = cmd; c?.parent; c = c.parent) names.unshift(c.name());
  return names.join(" ");
}

/** Given on the command line (or by a façade that passed it on). */
function given(action: Command, name: string): boolean {
  const source = action.getOptionValueSource(name);
  return source !== undefined && source !== "default";
}

/** The preset choice for `action`, or undefined when no preset applies. */
export function choiceFor(
  action: Command,
  selected = process.env[PRESET_ENV],
): PresetChoice | undefined {
  if (!action.options.some((o) => o.long === "--model") || given(action, "model")) return undefined;
  const command = commandPath(action);
  if (!presetApplies(command)) return undefined;
  const book = readPresetFile();
  const preset = activePreset(book, selected);
  if (!preset) return undefined;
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
  });
}

/** Insert `--name value` pairs before a `--` separator, so a replay of argv runs the same model. */
function recordInArgv(options: Record<string, string>): void {
  const flags = Object.entries(options).flatMap(([name, value]) => [`--${name}`, value]);
  const end = run.argv.indexOf("--");
  if (end === -1) run.argv.push(...flags);
  else run.argv.splice(end, 0, ...flags);
}

export function applyPresetBeforeAction(program: Command): void {
  program.hook("preAction", (_root, action) => {
    const choice = choiceFor(action);
    if (!choice) return;
    for (const [name, value] of Object.entries(choice.options)) {
      action.setOptionValueWithSource(name, value, "config");
    }
    // Only the outermost command's argv is recorded; a façade's inner command is not.
    if (!run.actionStarted) {
      recordInArgv(choice.options);
      run.preset = {
        name: choice.preset,
        task: choice.task,
        model: `${choice.provider}:${choice.model}`,
      };
    }
    if (!run.json) {
      log.info(
        `Model ${choice.provider}:${choice.model} from preset "${choice.preset}" (${choice.task})`,
      );
    }
  });
}
