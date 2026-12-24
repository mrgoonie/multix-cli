/**
 * Refuses an option whose value is missing. An empty shell variable gives an
 * empty value, or lets the option take the next flag as its value: a preview
 * would then lose its plan, or a command would go to another server.
 */

import type { Command } from "commander";
import { ValidationError } from "../../core/errors.js";

/** `library edit --tags ""` removes all tags, `--description ""` the description. */
const MAY_BE_EMPTY: ReadonlySet<string> = new Set(["edit --tags", "edit --description"]);

function flagsOf(command: Command | null): string[] {
  if (!command) return [];
  return [
    ...command.options.flatMap(({ long }) => (long ? [long] : [])),
    ...flagsOf(command.parent),
  ];
}

export function checkGivenValues(command: Command): void {
  const flags = new Set(flagsOf(command));
  for (const option of command.options) {
    const { long } = option;
    const name = option.attributeName();
    if (!long || command.getOptionValueSource(name) !== "cli") continue;
    for (const value of [command.getOptionValue(name)].flat()) {
      if (typeof value !== "string") continue;
      if (value.trim() === "" && !MAY_BE_EMPTY.has(`${command.name()} ${long}`)) {
        throw new ValidationError(`${long} is empty: give it a value or leave it out`);
      }
      const next = value.split("=", 1)[0] ?? "";
      if (flags.has(next)) {
        throw new ValidationError(`${long} has no value: ${next} comes right after it`);
      }
    }
  }
  if (command.args.some((value) => value.trim() === "")) {
    throw new ValidationError(`An argument of "library ${command.name()}" is empty`);
  }
}
