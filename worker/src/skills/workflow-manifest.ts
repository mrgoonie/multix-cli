/**
 * A skill's workflow manifest (`multix.workflow.json`): a short, fixed list
 * of multix CLI steps with typed inputs. It describes what a run does; it
 * never runs anything by itself (see workflow-manager.ts for the authorized
 * runner).
 *
 *   {
 *     "version": 1,
 *     "description": "Draw a product shot, then restyle it",
 *     "inputs": { "subject": { "type": "string", "required": true, "max_length": 500 } },
 *     "steps": [
 *       { "id": "draw", "command": "gemini generate", "options": { "prompt": "{{inputs.subject}}" } },
 *       { "id": "restyle", "command": "gemini image-to-image",
 *         "options": { "prompt": "watercolor" }, "inputs": { "ref": "{{steps.draw.outputs[0]}}" } }
 *     ]
 *   }
 *
 * Version 2 describes a graph instead of a list (workflow-graph.ts): steps
 * without a dependency between them may run at the same time.
 *
 * Templates appear only in values (`args`, option values, `inputs` URLs),
 * never in command paths or option names, and every rendered value stays one
 * argv element, so a value cannot add a flag or an argument. A `url` input
 * also takes a file of the media library, by reference.
 */

import type { MediaKind } from "../../../src/media-library/media-input-kinds.js";
import { CatalogIndex } from "../jobs/cli-catalog.js";
import { MAX_VALUE_CHARS, type RunOptionValue, type RunRequest } from "../jobs/run-argv-builder.js";
import { type GraphManifest, parseGraph } from "./workflow-graph.js";
import {
  type InputValue,
  MAX_DESCRIPTION,
  MAX_WORKFLOW_BYTES,
  MAX_WORKFLOW_INPUTS,
  MAX_WORKFLOW_STEPS,
  TEMPLATE_RE,
  WHOLE_TEMPLATE_RE,
  WORKFLOW_FILE,
  type WorkflowInput,
  type WorkflowStep,
  checkTyped,
  fail,
  isObject,
  onlyKeys,
  parseCommand,
  parseInput,
  parseRef,
  parseStepId,
  parseStepValues,
  refsIn,
} from "./workflow-step-parser.js";

export {
  type InputValue,
  MAX_WORKFLOW_INPUTS,
  WORKFLOW_FILE,
  WorkflowManifestError,
  type WorkflowInput,
  type WorkflowStep,
} from "./workflow-step-parser.js";

/** A fixed list: each step starts when the one before it has succeeded. */
export interface ListManifest {
  version: 1;
  description?: string;
  inputs: Record<string, WorkflowInput>;
  steps: WorkflowStep[];
}

export type WorkflowManifest = ListManifest | GraphManifest;

/** Output URLs of finished steps, by step id (null: the output has no URL). */
export type StepOutputs = Record<string, (string | null)[]>;
/** The kind of each of those outputs, for references by kind. */
export type OutputKinds = Record<string, MediaKind[]>;

const defaultIndex = new CatalogIndex();

/**
 * Parse and validate a manifest. Commands must be ones this server runs;
 * option names and values are checked against the catalog again when each
 * step is rendered (prepareRun), with the run's real values.
 */
export function parseWorkflowManifest(
  text: string,
  index: CatalogIndex = defaultIndex,
): WorkflowManifest {
  if (new TextEncoder().encode(text).length > MAX_WORKFLOW_BYTES) {
    fail(`${WORKFLOW_FILE} must be at most ${MAX_WORKFLOW_BYTES} bytes`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    fail(`${WORKFLOW_FILE} is not valid JSON`);
  }
  if (!isObject(raw)) fail(`${WORKFLOW_FILE} must be a JSON object`);
  const graph = raw.version === 2;
  if (raw.version !== 1 && !graph) fail(`${WORKFLOW_FILE}: version must be 1 or 2`);
  onlyKeys(
    raw,
    [
      "version",
      "description",
      "inputs",
      "steps",
      ...(graph ? ["matrix", "concurrency", "on_failure"] : []),
    ],
    WORKFLOW_FILE,
  );
  if (
    raw.description !== undefined &&
    (typeof raw.description !== "string" || raw.description.length > MAX_DESCRIPTION)
  ) {
    fail(`description must be a string of at most ${MAX_DESCRIPTION} characters`);
  }
  const rawInputs = raw.inputs ?? {};
  if (!isObject(rawInputs) || Object.keys(rawInputs).length > MAX_WORKFLOW_INPUTS) {
    fail(`inputs must be an object of at most ${MAX_WORKFLOW_INPUTS} inputs`);
  }
  const inputs: Record<string, WorkflowInput> = {};
  for (const [name, value] of Object.entries(rawInputs)) inputs[name] = parseInput(name, value);
  if (
    !Array.isArray(raw.steps) ||
    raw.steps.length === 0 ||
    raw.steps.length > MAX_WORKFLOW_STEPS
  ) {
    fail(`steps must be an array of 1 to ${MAX_WORKFLOW_STEPS} steps`);
  }
  const description = typeof raw.description === "string" ? { description: raw.description } : {};
  if (graph) return { version: 2, ...description, inputs, ...parseGraph(raw, inputs, index) };
  const earlier = new Set<string>();
  const steps = raw.steps.map((value: unknown, i): WorkflowStep => {
    const where = `steps[${i}]`;
    if (!isObject(value)) fail(`${where} must be an object`);
    onlyKeys(value, ["id", "command", "args", "options", "inputs"], where);
    const id = parseStepId(value.id, where, earlier);
    const command = parseCommand(value.command, where, index);
    const step = parseStepValues({ ...value }, { id, command }, where, {
      inputs,
      steps: earlier,
      otherStep: "an earlier step",
    });
    earlier.add(id);
    return step;
  });
  return { version: 1, ...description, inputs, steps };
}

/**
 * Check a run's inputs against the manifest: no unknown names, every
 * required input present, types and bounds. Defaults fill absent inputs.
 */
export function validateRunInputs(
  manifest: WorkflowManifest,
  given: Record<string, unknown> = {},
): Record<string, InputValue> {
  const unknown = Object.keys(given).find((name) => !Object.hasOwn(manifest.inputs, name));
  if (unknown !== undefined) fail(`unknown input "${unknown.slice(0, 40)}"`);
  const values: Record<string, InputValue> = {};
  for (const [name, input] of Object.entries(manifest.inputs)) {
    const value = given[name];
    if (value === undefined || value === null) {
      if (input.default !== undefined) values[name] = input.default;
      else if (input.required) fail(`input "${name}" is required`);
      continue;
    }
    values[name] = checkTyped(value, input, `input "${name}"`);
  }
  return values;
}

/** A step without the values that wait for the output of an earlier one. */
export function knownBeforeRun(step: WorkflowStep): WorkflowStep {
  const waits = (raw: string) => refsIn(raw, step.id).some((ref) => "step" in ref);
  const known = <T>(values: Record<string, T> | undefined) =>
    Object.fromEntries(
      Object.entries(values ?? {}).flatMap(([name, raw]): [string, unknown][] => {
        if (Array.isArray(raw)) return [[name, raw.filter((v) => !waits(String(v)))]];
        return typeof raw === "string" && waits(raw) ? [] : [[name, raw]];
      }),
    ) as Record<string, T>;
  return {
    id: step.id,
    command: step.command,
    options: known(step.options),
    inputs: known(step.inputs),
  };
}

/**
 * Render one step into a multix_run request. A value that is exactly one
 * template takes the referenced value as is (a number stays a number); an
 * absent optional input leaves that value out; templates inside longer text
 * are replaced by their text.
 */
export function renderStep(
  step: WorkflowStep,
  inputs: Record<string, InputValue>,
  outputs: StepOutputs,
  kinds: OutputKinds = {},
): RunRequest {
  const resolve = (raw: string, where: string): InputValue | undefined => {
    const ref = parseRef(raw, where);
    if ("input" in ref) return Object.hasOwn(inputs, ref.input) ? inputs[ref.input] : undefined;
    if ("matrix" in ref) fail(`${where}: "${ref.matrix}" has no value`);
    const all = outputs[ref.step];
    if (!all) fail(`${where}: step "${ref.step}" has not finished`);
    const { kind } = ref;
    const urls = kind ? all.filter((_, i) => kinds[ref.step]?.[i] === kind) : all;
    if (kind && ref.index >= urls.length) {
      fail(
        `${where}: step "${ref.step}" produced ${urls.length} ${kind} output(s), not ${ref.index + 1}`,
      );
    }
    if (ref.index >= urls.length) {
      fail(`${where}: step "${ref.step}" produced ${urls.length} output(s), not ${ref.index + 1}`);
    }
    const url = urls[ref.index];
    if (!url) {
      fail(
        `${where}: output ${ref.index} of step "${ref.step}" has no URL (configure output storage in /dashboard)`,
      );
    }
    return url;
  };
  const value = (raw: string, where: string): InputValue | undefined => {
    const whole = WHOLE_TEMPLATE_RE.exec(raw);
    if (whole) return resolve(whole[1] as string, where);
    const text = raw.replace(TEMPLATE_RE, (_, ref: string) => String(resolve(ref, where) ?? ""));
    if (text.length > MAX_VALUE_CHARS) fail(`${where}: longer than ${MAX_VALUE_CHARS} characters`);
    return text;
  };
  const strings = (list: readonly string[], where: string): string[] =>
    list.flatMap((raw, i) => {
      const v = value(raw, `${where}[${i}]`);
      return v === undefined ? [] : [String(v)];
    });

  const request: RunRequest = { command: step.command };
  if (step.args) request.args = strings(step.args, `${step.id}.args`);
  if (step.options) {
    const options: Record<string, RunOptionValue> = {};
    for (const [name, raw] of Object.entries(step.options)) {
      const where = `${step.id}.options.${name}`;
      if (typeof raw === "string") {
        const v = value(raw, where);
        if (v !== undefined) options[name] = v;
      } else if (Array.isArray(raw)) {
        options[name] = strings(raw, where);
      } else {
        options[name] = raw;
      }
    }
    request.options = options;
  }
  if (step.inputs) {
    const files: Record<string, string | string[]> = {};
    for (const [name, raw] of Object.entries(step.inputs)) {
      const where = `${step.id}.inputs.${name}`;
      if (Array.isArray(raw)) {
        files[name] = strings(raw, where);
      } else {
        const v = value(raw, where);
        if (v !== undefined) files[name] = String(v);
      }
    }
    request.inputs = files;
  }
  return request;
}
