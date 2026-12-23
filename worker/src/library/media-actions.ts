/**
 * What can be done with a file: the commands with an input that takes its
 * kind. Read from the same catalog, policy and table of kinds that a run is
 * checked against, so an offered command never refuses the file's type.
 */

import { TASKS, type Task, isTask } from "../../../src/capabilities/capability-types.js";
import { commandCapability } from "../../../src/capabilities/command-capabilities.js";
import { type MediaKind, mediaKindsOf } from "../../../src/media-library/media-input-kinds.js";
import { hasGroupKeys } from "../jobs/catalog-view.js";
import type { CliCommand } from "../jobs/cli-catalog-types.js";
import { CLI_CATALOG, isRepeatable, optionName } from "../jobs/cli-catalog.js";
import { EXCLUDED_COMMANDS, policyFor } from "../jobs/cli-command-policy.js";
import type { ProviderKeys } from "../provider-secret-names.js";
import { bad } from "./input-checks.js";

/** A place in a command where a file goes. */
export interface MediaInput {
  name: string;
  /** The field of a run request the reference goes in. */
  field: "inputs" | "options";
  kinds: readonly MediaKind[];
  required: boolean;
  multiple: boolean;
  description: string;
}

/** The media inputs of a command, in the order the command lists them. */
export function mediaInputsOf(command: CliCommand): MediaInput[] {
  const policy = policyFor(command.command);
  const inputs: MediaInput[] = [];
  for (const { name, required, variadic, description } of command.positionals) {
    const kinds = policy.filePositionals?.includes(name) && mediaKindsOf(command.command, name);
    if (kinds) {
      inputs.push({ name, field: "inputs", kinds, required, multiple: variadic, description });
    }
  }
  for (const option of command.options) {
    const name = optionName(option);
    const kind = policy.fileOptions?.[name];
    if (!kind && !policy.urlOptions?.includes(name)) continue;
    const kinds = mediaKindsOf(command.command, name);
    if (!kinds) continue;
    inputs.push({
      name,
      field: kind ? "inputs" : "options",
      kinds,
      required: option.required,
      multiple: kind === "dir" || isRepeatable(option, policy),
      description: option.description,
    });
  }
  return inputs;
}

export function mediaActions(kind: MediaKind, keys: ProviderKeys, task?: string) {
  if (task !== undefined && !isTask(task)) bad(`task must be one of ${TASKS.join(", ")}`);
  const actions = CLI_CATALOG.groups.flatMap(({ group, commands }) => {
    const ready = hasGroupKeys(group, keys);
    return commands
      .filter(({ command }) => !EXCLUDED_COMMANDS.has(command))
      .flatMap((command) => {
        const tasks = commandCapability(command.command)?.tasks ?? [];
        if (task !== undefined && !tasks.includes(task as Task)) return [];
        return mediaInputsOf(command)
          .filter(({ kinds }) => kinds.includes(kind))
          .map(({ name, field, required, multiple, description }) => ({
            command: command.command,
            input: name,
            /** Where the reference goes in a run: `inputs` or `options`. */
            field,
            required,
            multiple,
            tasks: [...tasks],
            has_keys: ready,
            description: description || command.description,
          }));
      });
  });
  // Commands that can run now come first; the catalog order is kept otherwise.
  return [...actions.filter((a) => a.has_keys), ...actions.filter((a) => !a.has_keys)];
}

export type MediaAction = ReturnType<typeof mediaActions>[number];
