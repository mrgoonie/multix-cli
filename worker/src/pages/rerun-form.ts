/**
 * The recorded request of a run as the values of its command's form, and back:
 * only what the reader changed is sent as a change, so that whatever was not
 * recorded or cannot be repeated is still asked for.
 */

import type { RerunChanges } from "../jobs/rerun.js";
import type { RunRequest } from "../jobs/run-argv-builder.js";
import { type FieldValues, type RunnableCommand, commandBody } from "./run-fields.js";

export type RecordedRun = Pick<RunRequest, "args" | "options" | "inputs"> & {
  /** Fields that are incomplete, such as `options.prompt`. */
  redacted: readonly string[];
};

const fieldOf = (key: string): string => {
  const place = { o: "options", i: "inputs", a: "args" }[key[0] as "o" | "i" | "a"];
  return `${place}.${key.slice(2)}`;
};
const textOf = (value: unknown): string =>
  value === true ? "1" : value === false || value === undefined ? "" : [value].flat().join("\n");

export function recordedValues(
  { fields }: RunnableCommand,
  { args = [], options = {}, inputs = {}, redacted }: RecordedRun,
): Record<string, string> {
  const values: Record<string, string> = {};
  const cut = new Set(redacted);
  let position = 0;
  for (const { key, multiple } of fields) {
    const name = key.slice(2);
    let value: unknown;
    let field = fieldOf(key);
    if (key[0] === "a") {
      field = `args.${position}`;
      value = multiple ? args.slice(position) : args[position];
      position += multiple ? args.length : 1;
    } else value = key[0] === "o" ? options[name] : inputs[name];
    const text = textOf(value);
    if (text && !cut.has(field)) values[key] = text;
  }
  return values;
}

/** What the filled form asks for that the recorded request does not. */
export function changesOf(
  command: RunnableCommand,
  values: FieldValues,
  recorded: RecordedRun,
): RerunChanges {
  const before = recordedValues(command, recorded);
  const cut = new Set(recorded.redacted);
  const clean = (value = "") => value.replace(/\r\n/g, "\n");
  const body = commandBody(command, values) as Required<Pick<RunRequest, "options" | "inputs">> & {
    args: string[];
  };
  const changes: RerunChanges = {};
  const options: NonNullable<RerunChanges["options"]> = {};
  const inputs: NonNullable<RerunChanges["inputs"]> = {};
  for (const { key } of command.fields) {
    if (clean(values[key]) === (before[key] ?? "")) continue;
    if (key[0] === "a") {
      changes.args = body.args;
      continue;
    }
    const name = key.slice(2);
    const [from, to] = key[0] === "o" ? [body.options, options] : [body.inputs, inputs];
    (to as Record<string, unknown>)[name] = from[name] ?? null;
  }
  // An argument that was cut out and is still empty stays asked for.
  if (changes.args?.length === 0 && [...cut].some((field) => field.startsWith("args."))) {
    changes.args = undefined;
  }
  if (Object.keys(options).length > 0) changes.options = options;
  if (Object.keys(inputs).length > 0) changes.inputs = inputs;
  return changes;
}
