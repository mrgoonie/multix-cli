/**
 * The fields of a run form and the request they make. Commands come from the
 * catalog clients see, workflows from the inputs their author declared, so a
 * form offers nothing a run would refuse by its name.
 */

import { ValidationError } from "../../../src/core/errors.js";
import type { MediaKind } from "../../../src/media-library/media-input-kinds.js";
import { mediaKindsOf } from "../../../src/media-library/media-input-kinds.js";
import { catalogPayload } from "../jobs/catalog-view.js";
import { CLI_CATALOG, normaliseCommand } from "../jobs/cli-catalog.js";
import { mediaInputsOf } from "../library/media-actions.js";
import type { ProviderKeys } from "../provider-secret-names.js";
import { ROUTE_STEP } from "../skills/workflow-graph.js";
import type { WorkflowInput, WorkflowStep } from "../skills/workflow-manifest.js";

export interface RunField {
  /** Name in the form; its first letter says where the value goes. */
  key: string;
  label: string;
  help: string;
  type: "text" | "long" | "number" | "flag" | "choice" | "file";
  required: boolean;
  /** One value per line. */
  multiple: boolean;
  /** Used when the field stays empty. */
  preset?: string;
  choices?: readonly string[];
  /** The kinds of file it takes. */
  kinds?: readonly MediaKind[];
  /** The name of the file the run makes. */
  output?: boolean;
  /** Worth showing before the other settings. */
  main: boolean;
}

export type FieldValues = Readonly<Record<string, string>>;

interface CatalogOption {
  name: string;
  description: string;
  required: boolean;
  takes_value: boolean;
  multiple: boolean;
  default?: unknown;
  input?: string;
  output?: string;
  forced?: unknown;
  allowed_values?: readonly string[];
}
interface CatalogCommand {
  command: string;
  description: string;
  positionals: { name: string; description: string; required: boolean; multiple: boolean }[];
  options: CatalogOption[];
}

export interface RunnableCommand {
  command: string;
  description: string;
  hasKeys: boolean;
  fields: RunField[];
}

const LONG_TEXT = /^(prompt|text|script|lyrics|instructions?|input)$/;
const textType = (name: string): RunField["type"] => (LONG_TEXT.test(name) ? "long" : "text");

/** `use` is an input to show first even when the command can do without it. */
export function commandFields(
  path: string,
  keys: ProviderKeys,
  use?: string,
): RunnableCommand | null {
  const name = normaliseCommand(path);
  const group = CLI_CATALOG.groups.find((g) => g.commands.some((c) => c.command === name));
  if (!group) return null;
  const catalog = catalogPayload(keys, group.group);
  const detail = (catalog.commands as CatalogCommand[]).find((c) => c.command === name);
  const listed = group.commands.find((c) => c.command === name);
  if (!detail || !listed) return null;
  const media = new Map(mediaInputsOf(listed).map((input) => [input.name, input]));
  const fields: RunField[] = [];
  for (const { name, description, required, multiple } of detail.positionals) {
    const file = media.get(name);
    fields.push({
      key: file ? `i.${name}` : `a.${name}`,
      label: name,
      help: description,
      type: file ? "file" : textType(name),
      required,
      multiple,
      ...(file ? { kinds: file.kinds } : {}),
      main: true,
    });
  }
  for (const option of detail.options) {
    if (option.forced !== undefined) continue;
    const { name, description, required, multiple } = option;
    const file = media.get(name);
    const preset =
      option.default === undefined || typeof option.default === "boolean"
        ? undefined
        : String(option.default);
    fields.push({
      key: `${file ? (file.field === "inputs" ? "i" : "o") : option.input ? "i" : "o"}.${name}`,
      label: name,
      help: description,
      type: file
        ? "file"
        : !option.takes_value
          ? "flag"
          : option.allowed_values
            ? "choice"
            : textType(name),
      required,
      multiple,
      ...(preset !== undefined ? { preset } : {}),
      ...(option.allowed_values ? { choices: option.allowed_values } : {}),
      ...(file ? { kinds: file.kinds } : {}),
      ...(option.output ? { output: true } : {}),
      main: required || name === use || name === "prompt",
    });
  }
  const order = (f: RunField) => (f.type === "file" ? 0 : 1);
  return {
    command: name,
    description: detail.description,
    hasKeys: catalog.has_keys === true,
    fields: fields.sort((a, b) => order(a) - order(b)),
  };
}

const linesOf = (value: string) =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** The body of `POST /api/v1/jobs` a filled form stands for. */
export function commandBody(
  { command, fields }: RunnableCommand,
  values: FieldValues,
): Record<string, unknown> {
  const args: string[] = [];
  const options: Record<string, unknown> = {};
  const inputs: Record<string, unknown> = {};
  let skipped: string | undefined;
  for (const field of fields) {
    // Forms send line breaks as CRLF.
    const raw = (values[field.key] ?? "").replace(/\r\n/g, "\n");
    const name = field.key.slice(2);
    const where = field.key[0];
    if (field.type === "flag") {
      if (raw) options[name] = true;
      continue;
    }
    const given = field.multiple ? linesOf(raw) : raw.trim() ? [raw] : [];
    if (given.length === 0) {
      if (where === "a") skipped ??= name;
      continue;
    }
    if (where === "a") {
      // Arguments go by position, so a gap would hand this one to the field before it.
      if (skipped) throw new ValidationError(`Fill in "${skipped}" to use "${name}"`);
      args.push(...given);
      continue;
    }
    const value = field.multiple ? given : field.type === "file" ? raw.trim() : raw;
    (where === "i" ? inputs : options)[name] = value;
  }
  return { command, args, options, inputs };
}

/** What a `url` input takes: what every command it is handed to takes. */
function kindsOfInput(name: string, steps: readonly WorkflowStep[]): MediaKind[] | undefined {
  const uses = new RegExp(`\\{\\{\\s*inputs\\.${name}\\s*\\}\\}`);
  // A route takes addresses only, so an input it reads takes no library file.
  const routed = steps.some(
    ({ command, inputs }) =>
      command === ROUTE_STEP && Object.values(inputs ?? {}).some((v) => uses.test(String(v))),
  );
  if (routed) return undefined;
  const found = steps.flatMap(({ command, options, inputs }) =>
    Object.entries({ ...options, ...inputs })
      .filter(([, value]) => [value].flat().some((v) => typeof v === "string" && uses.test(v)))
      .flatMap(([input]) => {
        const kinds = mediaKindsOf(command, input);
        return kinds ? [kinds] : [];
      }),
  );
  const [first, ...rest] = found;
  return first?.filter((kind) => rest.every((kinds) => kinds.includes(kind)));
}

export function workflowFields(
  inputs: Readonly<Record<string, WorkflowInput>>,
  steps: readonly WorkflowStep[],
): RunField[] {
  return Object.entries(inputs).map(([name, input]): RunField => {
    const kinds = input.type === "url" ? kindsOfInput(name, steps) : undefined;
    return {
      key: `w.${name}`,
      label: name,
      help: input.description ?? "",
      type: kinds
        ? "file"
        : input.enum || input.type === "boolean"
          ? "choice"
          : input.type === "string"
            ? "long"
            : input.type === "url"
              ? "text"
              : "number",
      required: input.required === true && input.default === undefined,
      multiple: false,
      ...(input.default !== undefined ? { preset: String(input.default) } : {}),
      ...(input.enum ? { choices: input.enum.map(String) } : {}),
      ...(input.type === "boolean" ? { choices: ["true", "false"] } : {}),
      ...(kinds ? { kinds } : {}),
      main: true,
    };
  });
}

/** Typed values for a workflow run; a number that is none stays text, which the run refuses by name. */
export function workflowInputs(
  inputs: Readonly<Record<string, WorkflowInput>>,
  values: FieldValues,
): Record<string, unknown> {
  const typed: Record<string, unknown> = {};
  for (const [name, { type, enum: allowed }] of Object.entries(inputs)) {
    const raw = (values[`w.${name}`] ?? "").trim();
    if (!raw) continue;
    if (allowed) typed[name] = allowed.find((v) => String(v) === raw) ?? raw;
    else if (type === "boolean") typed[name] = raw === "true";
    else if (type === "integer" || type === "number") {
      typed[name] = Number.isFinite(Number(raw)) ? Number(raw) : raw;
    } else typed[name] = raw;
  }
  return typed;
}
