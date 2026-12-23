/**
 * The parts every workflow manifest is made of, whatever its version: typed
 * inputs, template references, and one step. workflow-manifest.ts reads a
 * list of steps (version 1), workflow-graph.ts a graph of them (version 2).
 */

import { ValidationError } from "../../../src/core/errors.js";
import { MEDIA_KINDS, type MediaKind } from "../../../src/media-library/media-input-kinds.js";
import {
  looksLikeReference,
  parseMediaReference,
} from "../../../src/media-library/media-reference.js";
import { type CatalogIndex, normaliseCommand } from "../jobs/cli-catalog.js";
import { MAX_VALUE_CHARS, type RunOptionValue } from "../jobs/run-argv-builder.js";
import { MAX_INPUT_FILES } from "../jobs/run-input-files.js";
import { assertPublicHttpsUrl } from "../url-guard.js";

export const WORKFLOW_FILE = "multix.workflow.json";
export const MAX_WORKFLOW_BYTES = 64 * 1024;
export const MAX_WORKFLOW_STEPS = 10;
export const MAX_WORKFLOW_INPUTS = 20;
const MAX_ARGS = 20;
const MAX_OPTIONS = 40;
export const MAX_LIST = 20;
const MAX_ENUM = 50;
export const MAX_DESCRIPTION = 500;
/** Highest output index a step may reference. */
const MAX_OUTPUT_INDEX = 99;

export const ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const OPTION_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/i;
export const TEMPLATE_RE = /\{\{([^{}]*)\}\}/g;
export const WHOLE_TEMPLATE_RE = /^\{\{([^{}]*)\}\}$/;
const INPUT_REF_RE = /^inputs\.([a-z][a-z0-9_-]{0,31})$/;
/** `.1` after a step id names one copy of a step with a matrix; only the server writes it. */
const OUTPUT_REF_RE =
  /^steps\.([a-z][a-z0-9_-]{0,31}(?:\.\d{1,2})?)\.(outputs|[a-z]+)\[(\d{1,2})\]$/;
const MATRIX_REF_RE = /^matrix\.([a-z][a-z0-9_-]{0,31})$/;

export const INPUT_TYPES = ["string", "integer", "number", "boolean", "url"] as const;
export type InputType = (typeof INPUT_TYPES)[number];
export type InputValue = string | number | boolean;

export interface WorkflowInput {
  type: InputType;
  description?: string;
  required?: boolean;
  default?: InputValue;
  /** string and url: most characters (MAX_VALUE_CHARS when absent). */
  max_length?: number;
  /** integer and number: inclusive bounds. */
  min?: number;
  max?: number;
  /** string, integer and number: the allowed values. */
  enum?: (string | number)[];
}

export interface WorkflowStep {
  id: string;
  /** Command path from the CLI catalog, e.g. `elevenlabs tts`. */
  command: string;
  args?: string[];
  options?: Record<string, RunOptionValue>;
  inputs?: Record<string, string | string[]>;
}

/** A manifest, run input or rendered step that is not valid; the message is safe to show. */
export class WorkflowManifestError extends ValidationError {}

export function fail(message: string): never {
  throw new WorkflowManifestError(message);
}

export const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

export function onlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
) {
  const extra = Object.keys(value).find((k) => !allowed.includes(k));
  if (extra !== undefined) fail(`${where}: unknown field "${extra.slice(0, 40)}"`);
}

/** A template reference: an input name, a step output (the n-th, or the n-th of a kind) or a matrix value. */
export type Ref =
  | { input: string }
  | { step: string; index: number; kind?: MediaKind }
  | { matrix: string };

/** What the values of a step may refer to. */
export interface RefScope {
  inputs: Record<string, WorkflowInput>;
  /** Steps whose outputs may be used, and what to say about any other one. */
  steps: ReadonlySet<string>;
  otherStep: string;
  /** Version 2 only: outputs by kind, and the matrix values of the step. */
  graph?: { matrix: ReadonlySet<string> };
}

export function parseRef(raw: string, where: string, graph = true): Ref {
  const ref = raw.trim();
  const input = INPUT_REF_RE.exec(ref);
  if (input) return { input: input[1] as string };
  const output = OUTPUT_REF_RE.exec(ref);
  const kind = output?.[2] as MediaKind | "outputs" | undefined;
  if (output && kind && (kind === "outputs" || (graph && MEDIA_KINDS.includes(kind)))) {
    const index = Number(output[3]);
    if (index > MAX_OUTPUT_INDEX) fail(`${where}: output index above ${MAX_OUTPUT_INDEX}`);
    return { step: output[1] as string, index, ...(kind === "outputs" ? {} : { kind }) };
  }
  const matrix = graph ? MATRIX_REF_RE.exec(ref) : null;
  if (matrix) return { matrix: matrix[1] as string };
  return fail(
    `${where}: "{{${ref.slice(0, 60)}}}" is not {{inputs.<name>}} or {{steps.<id>.outputs[<n>]}}${graph ? ", {{steps.<id>.<kind>[<n>]}} or {{matrix.<name>}}" : ""}`,
  );
}

/** Every reference in a text. */
export const refsIn = (text: string, where: string): Ref[] =>
  [...text.matchAll(TEMPLATE_RE)].map((m) => parseRef(m[1] as string, where));

function checkValueText(text: string, where: string, scope: RefScope): void {
  if (text.length > MAX_VALUE_CHARS) fail(`${where}: longer than ${MAX_VALUE_CHARS} characters`);
  for (const match of text.matchAll(TEMPLATE_RE)) {
    const ref = parseRef(match[1] as string, where, scope.graph !== undefined);
    if ("input" in ref && !Object.hasOwn(scope.inputs, ref.input)) {
      fail(`${where}: input "${ref.input}" is not declared`);
    }
    if ("step" in ref && !scope.steps.has(ref.step)) {
      fail(`${where}: step "${ref.step}" is not ${scope.otherStep}`);
    }
    if ("matrix" in ref && !scope.graph?.matrix.has(ref.matrix)) {
      fail(`${where}: "${ref.matrix}" is not in the matrix of this step`);
    }
  }
}

export function checkTyped(value: unknown, input: WorkflowInput, where: string): InputValue {
  switch (input.type) {
    case "string":
    case "url": {
      if (typeof value !== "string") fail(`${where} must be a string`);
      const max = input.max_length ?? MAX_VALUE_CHARS;
      if (value.length > max) fail(`${where} must be at most ${max} characters`);
      if (input.type === "url" && !parseMediaReference(value)) {
        if (looksLikeReference(value)) {
          fail(`${where} must be an https URL, multix://media/<id> or @project/alias`);
        }
        assertPublicHttpsUrl(value, where);
      }
      break;
    }
    case "integer":
      if (typeof value !== "number" || !Number.isSafeInteger(value)) {
        fail(`${where} must be an integer`);
      }
      break;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) fail(`${where} must be a number`);
      break;
    case "boolean":
      if (typeof value !== "boolean") fail(`${where} must be true or false`);
      break;
  }
  const typed = value as InputValue;
  if (typeof typed === "number") {
    if (input.min !== undefined && typed < input.min)
      fail(`${where} must be at least ${input.min}`);
    if (input.max !== undefined && typed > input.max) fail(`${where} must be at most ${input.max}`);
  }
  if (input.enum && !input.enum.includes(typed as string | number)) {
    fail(`${where} must be one of: ${input.enum.join(", ").slice(0, 300)}`);
  }
  return typed;
}

export function parseInput(name: string, raw: unknown): WorkflowInput {
  const where = `inputs.${name}`;
  if (!ID_RE.test(name)) fail(`${where.slice(0, 60)}: input names are lowercase ids`);
  if (!isObject(raw)) fail(`${where} must be an object`);
  onlyKeys(
    raw,
    ["type", "description", "required", "default", "max_length", "min", "max", "enum"],
    where,
  );
  const type = raw.type;
  if (!INPUT_TYPES.includes(type as InputType)) {
    fail(`${where}.type must be one of ${INPUT_TYPES.join(", ")}`);
  }
  const input: WorkflowInput = { type: type as InputType };
  if (raw.description !== undefined) {
    if (typeof raw.description !== "string" || raw.description.length > MAX_DESCRIPTION) {
      fail(`${where}.description must be a string of at most ${MAX_DESCRIPTION} characters`);
    }
    input.description = raw.description;
  }
  if (raw.required !== undefined) {
    if (typeof raw.required !== "boolean") fail(`${where}.required must be true or false`);
    input.required = raw.required;
  }
  const textual = input.type === "string" || input.type === "url";
  const numeric = input.type === "integer" || input.type === "number";
  if (raw.max_length !== undefined) {
    const n = raw.max_length;
    if (!textual || typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_VALUE_CHARS) {
      fail(`${where}.max_length must be 1 to ${MAX_VALUE_CHARS} on a string or url input`);
    }
    input.max_length = n;
  }
  for (const bound of ["min", "max"] as const) {
    const n = raw[bound];
    if (n === undefined) continue;
    if (!numeric || typeof n !== "number" || !Number.isFinite(n)) {
      fail(`${where}.${bound} must be a number on an integer or number input`);
    }
    input[bound] = n;
  }
  if (input.min !== undefined && input.max !== undefined && input.min > input.max) {
    fail(`${where}: min is above max`);
  }
  if (raw.enum !== undefined) {
    const values = raw.enum;
    if (
      input.type === "boolean" ||
      input.type === "url" ||
      !Array.isArray(values) ||
      values.length === 0 ||
      values.length > MAX_ENUM
    ) {
      fail(`${where}.enum must list 1 to ${MAX_ENUM} values of a string or number input`);
    }
    input.enum = [];
    for (const [i, value] of values.entries()) {
      input.enum.push(checkTyped(value, { type: input.type }, `${where}.enum[${i}]`) as string);
    }
  }
  if (raw.default !== undefined) {
    input.default = checkTyped(raw.default, input, `${where}.default`);
  }
  return input;
}

/** The id of a step; `taken` holds the ids used before it. */
export function parseStepId(raw: unknown, where: string, taken: ReadonlySet<string>): string {
  if (typeof raw !== "string" || !ID_RE.test(raw)) {
    fail(`${where}.id must be a lowercase id (a-z, 0-9, _ and -, at most 32 characters)`);
  }
  if (taken.has(raw)) fail(`${where}: step id "${raw}" is used twice`);
  return raw;
}

/** A command path this server runs. */
export function parseCommand(raw: unknown, where: string, index: CatalogIndex): string {
  if (typeof raw !== "string" || raw.length > 100) {
    fail(`${where}.command must be a command path such as "elevenlabs tts"`);
  }
  const command = normaliseCommand(raw);
  if (!index.isRunnable(command)) {
    fail(`${where}.command "${command.slice(0, 100)}" is not a command this server runs`);
  }
  return command;
}

/** The values a step gives its command: `args`, `options` and `inputs`. */
export function parseStepValues(
  raw: Record<string, unknown>,
  { id, command }: Pick<WorkflowStep, "id" | "command">,
  where: string,
  scope: RefScope,
): WorkflowStep {
  const { inputs } = scope;
  const step: WorkflowStep = { id, command };
  const text = (value: unknown, at: string): string => {
    if (typeof value !== "string") fail(`${at} must be a string`);
    checkValueText(value, at, scope);
    return value;
  };
  const list = (value: unknown, at: string, max: number): string[] => {
    if (!Array.isArray(value) || value.length > max) {
      fail(`${at} must be an array of at most ${max} strings`);
    }
    return value.map((v, n) => text(v, `${at}[${n}]`));
  };
  if (raw.args !== undefined) {
    step.args = list(raw.args, `${where}.args`, MAX_ARGS);
    // A left-out positional would shift the ones after it into its place.
    step.args.forEach((arg, n) => {
      const whole = WHOLE_TEMPLATE_RE.exec(arg);
      const ref = whole ? parseRef(whole[1] as string, `${where}.args[${n}]`) : null;
      const input = ref && "input" in ref ? inputs[ref.input] : undefined;
      if (input && !input.required && input.default === undefined) {
        fail(
          `${where}.args[${n}]: positional "${arg}" needs a required input or one with a default`,
        );
      }
    });
  }
  if (raw.options !== undefined) {
    if (!isObject(raw.options) || Object.keys(raw.options).length > MAX_OPTIONS) {
      fail(`${where}.options must be an object of at most ${MAX_OPTIONS} options`);
    }
    step.options = {};
    for (const [name, value] of Object.entries(raw.options)) {
      const at = `${where}.options.${name.slice(0, 64)}`;
      if (!OPTION_NAME_RE.test(name)) fail(`${at}: not a valid option name`);
      if (typeof value === "number" || typeof value === "boolean") {
        if (typeof value === "number" && !Number.isFinite(value)) fail(`${at} must be finite`);
        step.options[name] = value;
      } else if (Array.isArray(value)) {
        step.options[name] = list(value, at, MAX_LIST);
      } else {
        step.options[name] = text(value, at);
      }
    }
  }
  if (raw.inputs !== undefined) {
    if (!isObject(raw.inputs) || Object.keys(raw.inputs).length > MAX_OPTIONS) {
      fail(`${where}.inputs must be an object of at most ${MAX_OPTIONS} entries`);
    }
    step.inputs = {};
    for (const [name, value] of Object.entries(raw.inputs)) {
      const at = `${where}.inputs.${name.slice(0, 64)}`;
      if (!OPTION_NAME_RE.test(name)) fail(`${at}: not a valid option name`);
      step.inputs[name] = Array.isArray(value) ? list(value, at, MAX_INPUT_FILES) : text(value, at);
    }
  }
  return step;
}
