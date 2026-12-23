/**
 * Version 2 of the workflow manifest: a graph of steps.
 *
 *   {
 *     "version": 2,
 *     "inputs": { "subject": { "type": "string", "required": true } },
 *     "matrix": { "ratio": ["16:9", "9:16"] },
 *     "concurrency": 3,
 *     "on_failure": "stop",
 *     "steps": [
 *       { "id": "still", "command": "gemini generate", "matrix": ["ratio"],
 *         "options": { "prompt": "{{inputs.subject}}", "aspect-ratio": "{{matrix.ratio}}" } },
 *       { "id": "clip", "command": "fal run", "matrix": ["ratio"], "args": ["<model>"],
 *         "inputs": { "image": "{{steps.still.image[0]}}" } },
 *       { "id": "music", "command": "elevenlabs music", "options": { "prompt": "calm" } }
 *     ]
 *   }
 *
 * A step waits for the steps it refers to and for those in `needs`; nothing
 * else orders them. A step with a matrix runs once per combination of the
 * axes it names, as `still.1`, `still.2`; two steps with the same axis are
 * joined value by value. The whole graph is laid out, and refused when it has
 * a cycle or is too large, before anything runs.
 */

import { commandCapability } from "../../../src/capabilities/command-capabilities.js";
import { type MediaKind, mediaKindsOf } from "../../../src/media-library/media-input-kinds.js";
import { MAX_ATTEMPTS } from "../../../src/routing/route-gate.js";
import { PORTABLE_MODELS } from "../../../src/routing/route-models.js";
import {
  ROUTE_POLICIES,
  ROUTE_PROVIDERS,
  ROUTE_TASKS,
  type RoutePolicy,
  type RouteProvider,
  type RouteTask,
} from "../../../src/routing/route-types.js";
import type { CatalogIndex } from "../jobs/cli-catalog.js";
import type { RunOptionValue } from "../jobs/run-argv-builder.js";
import { MAX_INPUT_FILES } from "../jobs/run-input-files.js";
import {
  ID_RE,
  type InputValue,
  MAX_LIST,
  type Ref,
  TEMPLATE_RE,
  WHOLE_TEMPLATE_RE,
  type WorkflowInput,
  type WorkflowStep,
  fail,
  isObject,
  onlyKeys,
  parseCommand,
  parseRef,
  parseStepId,
  parseStepValues,
  refsIn,
} from "./workflow-step-parser.js";

/** Most steps after every matrix is laid out. */
export const MAX_EXPANDED_STEPS = 30;
export const MAX_CONCURRENCY = 4;
export const DEFAULT_CONCURRENCY = 2;
const MAX_AXES = 3;
const MAX_AXIS_VALUES = 10;
const MAX_AXIS_VALUE_CHARS = 200;
/** The command name of a step that chooses among provider routes. */
export const ROUTE_STEP = "route";
const ROUTE_OPTIONS = ["prompt", "duration", "resolution", "aspect-ratio", "audio", "region"];
const ROUTE_INPUTS = ["image", "end-image"];

export type FailurePolicy = "stop" | "continue";

/** One portable model on the providers the author approved, in order. */
export interface RouteChoice {
  task: RouteTask;
  model: string;
  providers: RouteProvider[];
  policy?: RoutePolicy;
  /** Try the next provider after a refusal that proves nothing was bought. */
  fallback?: boolean;
  max_attempts?: number;
}

export interface GraphStep extends WorkflowStep {
  /** Steps to wait for beyond those the values refer to. */
  needs?: string[];
  /** Axes of the manifest's matrix this step runs once per value of. */
  matrix?: string[];
  route?: RouteChoice;
}

export interface GraphManifest {
  version: 2;
  description?: string;
  inputs: Record<string, WorkflowInput>;
  matrix?: Record<string, InputValue[]>;
  concurrency: number;
  on_failure: FailurePolicy;
  steps: GraphStep[];
}

/** One step as it runs: a step, or its copy for one combination of matrix values. */
export interface GraphNode {
  /** `<step>`, or `<step>.<n>` for a copy. */
  id: string;
  step: string;
  matrix?: Record<string, InputValue>;
  /** Every node that has to succeed first. */
  needs: string[];
  definition: GraphStep;
}

function parseMatrix(raw: unknown): Record<string, InputValue[]> {
  if (!isObject(raw) || Object.keys(raw).length > MAX_AXES) {
    fail(`matrix must be an object of at most ${MAX_AXES} axes`);
  }
  const axes: Record<string, InputValue[]> = {};
  for (const [name, values] of Object.entries(raw)) {
    if (!ID_RE.test(name)) fail(`matrix.${name.slice(0, 40)}: axis names are lowercase ids`);
    if (!Array.isArray(values) || values.length === 0 || values.length > MAX_AXIS_VALUES) {
      fail(`matrix.${name} must list 1 to ${MAX_AXIS_VALUES} values`);
    }
    for (const value of values) {
      const ok =
        typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)) ||
        (typeof value === "string" &&
          value.length <= MAX_AXIS_VALUE_CHARS &&
          !value.includes("{{"));
      if (!ok) {
        fail(
          `matrix.${name}: values are numbers, true or false, or plain text of at most ${MAX_AXIS_VALUE_CHARS} characters`,
        );
      }
    }
    if (new Set(values).size !== values.length) fail(`matrix.${name} has a value twice`);
    axes[name] = values as InputValue[];
  }
  return axes;
}

function parseRoute(raw: unknown, where: string): RouteChoice {
  if (!isObject(raw)) fail(`${where} must be an object`);
  onlyKeys(raw, ["task", "model", "providers", "policy", "fallback", "max_attempts"], where);
  const { task, model, providers, policy, fallback, max_attempts: attempts } = raw;
  if (!ROUTE_TASKS.includes(task as RouteTask)) {
    fail(`${where}.task must be one of ${ROUTE_TASKS.join(", ")}`);
  }
  if (!PORTABLE_MODELS.some((m) => m.id === model)) {
    fail(`${where}.model must be one of ${PORTABLE_MODELS.map((m) => m.id).join(", ")}`);
  }
  if (
    !Array.isArray(providers) ||
    providers.length === 0 ||
    new Set(providers).size !== providers.length ||
    !providers.every((p) => ROUTE_PROVIDERS.includes(p))
  ) {
    fail(`${where}.providers must list the providers it may use: ${ROUTE_PROVIDERS.join(", ")}`);
  }
  if (policy !== undefined && !ROUTE_POLICIES.includes(policy as RoutePolicy)) {
    fail(`${where}.policy must be one of ${ROUTE_POLICIES.join(", ")}`);
  }
  if (fallback !== undefined && typeof fallback !== "boolean") {
    fail(`${where}.fallback must be true or false`);
  }
  if (attempts !== undefined) {
    if (!fallback) fail(`${where}.max_attempts needs fallback: true`);
    if (!Number.isInteger(attempts) || Number(attempts) < 1 || Number(attempts) > MAX_ATTEMPTS) {
      fail(`${where}.max_attempts must be 1 to ${MAX_ATTEMPTS}`);
    }
  }
  return {
    task: task as RouteTask,
    model: model as string,
    providers: providers as RouteProvider[],
    ...(policy !== undefined ? { policy: policy as RoutePolicy } : {}),
    ...(fallback !== undefined ? { fallback } : {}),
    ...(attempts !== undefined ? { max_attempts: Number(attempts) } : {}),
  };
}

/** A list of names without repetition, each one of `known`. */
function names(raw: unknown, where: string, known: ReadonlySet<string>, what: string): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || new Set(raw).size !== raw.length) {
    fail(`${where} must list each ${what} once`);
  }
  for (const name of raw) {
    if (typeof name !== "string" || !known.has(name)) {
      fail(`${where}: "${String(name).slice(0, 40)}" is not a ${what} of this manifest`);
    }
  }
  return raw as string[];
}

const KIND_OF_MODALITY: Readonly<Record<string, MediaKind>> = {
  image: "image",
  video: "video",
  audio: "audio",
  "3d": "model",
  text: "document",
};

/** The kinds of file a step makes; undefined when its command does not say. */
export function outputKindsOf(step: GraphStep): MediaKind[] | undefined {
  if (step.route) return [step.route.task === "3d" ? "model" : "video"];
  const outputs = commandCapability(step.command)?.outputs;
  return outputs?.flatMap((o) => KIND_OF_MODALITY[o] ?? []);
}

/** Every text value of a step, with the name of the input or option it is for. */
export function* textsOf(
  step: WorkflowStep,
): Generator<{ name: string; at: string; text: string }> {
  const { id } = step;
  for (const [i, text] of (step.args ?? []).entries()) {
    yield { name: String(i), at: `${id}.args[${i}]`, text };
  }
  for (const [field, values] of [
    ["options", step.options],
    ["inputs", step.inputs],
  ] as const) {
    for (const [name, raw] of Object.entries(values ?? {})) {
      for (const text of Array.isArray(raw) ? raw : [raw]) {
        if (typeof text === "string") yield { name, at: `${id}.${field}.${name}`, text };
      }
    }
  }
}

/** Refuse a reference by kind that the producer never makes or the input never takes. */
function checkKinds(step: GraphStep, byId: ReadonlyMap<string, GraphStep>): void {
  for (const { name, at, text } of textsOf(step)) {
    const takes = step.route
      ? (["image"] as const)
      : mediaKindsOf(step.command, name.replace(/^-+/, ""));
    for (const ref of refsIn(text, at)) {
      if (!("step" in ref) || !ref.kind) continue;
      const { kind } = ref;
      const makes = outputKindsOf(byId.get(ref.step) as GraphStep);
      if (makes && !makes.includes(kind)) {
        fail(`${at}: step "${ref.step}" makes ${makes.join(" or ")}, not ${kind}`);
      }
      if (takes && at.includes(".inputs.") && !(takes as readonly MediaKind[]).includes(kind)) {
        fail(`${at} takes ${takes.join(" or ")}, not ${kind}`);
      }
    }
  }
}

export function parseGraph(
  raw: Record<string, unknown>,
  inputs: Record<string, WorkflowInput>,
  index: CatalogIndex,
): Pick<GraphManifest, "matrix" | "concurrency" | "on_failure" | "steps"> {
  const matrix = raw.matrix === undefined ? undefined : parseMatrix(raw.matrix);
  const concurrency = raw.concurrency ?? DEFAULT_CONCURRENCY;
  if (
    typeof concurrency !== "number" ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > MAX_CONCURRENCY
  ) {
    fail(`concurrency must be 1 to ${MAX_CONCURRENCY}`);
  }
  const onFailure = raw.on_failure ?? "stop";
  if (onFailure !== "stop" && onFailure !== "continue") {
    fail("on_failure must be stop or continue");
  }
  const rows = (raw.steps as unknown[]).map((value, i) => {
    const where = `steps[${i}]`;
    if (!isObject(value)) fail(`${where} must be an object`);
    onlyKeys(
      value,
      ["id", "command", "route", "args", "options", "inputs", "needs", "matrix"],
      where,
    );
    return { value, where };
  });
  const ids = new Set<string>();
  for (const { value, where } of rows) ids.add(parseStepId(value.id, where, ids));
  const axes = new Set(Object.keys(matrix ?? {}));
  const steps = rows.map(({ value, where }): GraphStep => {
    const id = value.id as string;
    if ((value.route === undefined) === (value.command === undefined)) {
      fail(`${where} needs either a command or a route`);
    }
    const own =
      value.matrix === undefined
        ? undefined
        : names(value.matrix, `${where}.matrix`, axes, "matrix axis");
    const route = value.route === undefined ? undefined : parseRoute(value.route, `${where}.route`);
    if (route) {
      if (value.args !== undefined) fail(`${where}: a route takes no args`);
      onlyKeys((value.options ?? {}) as Record<string, unknown>, ROUTE_OPTIONS, `${where}.options`);
      onlyKeys((value.inputs ?? {}) as Record<string, unknown>, ROUTE_INPUTS, `${where}.inputs`);
    }
    const command = route ? ROUTE_STEP : parseCommand(value.command, where, index);
    const step = parseStepValues(value, { id, command }, where, {
      inputs,
      steps: ids,
      otherStep: "a step of this manifest",
      graph: { matrix: new Set(own || []) },
    });
    return {
      ...step,
      ...(value.needs === undefined
        ? {}
        : { needs: names(value.needs, `${where}.needs`, ids, "step") }),
      ...(own ? { matrix: own } : {}),
      ...(route ? { route } : {}),
    };
  });
  const byId = new Map(steps.map((s) => [s.id, s]));
  for (const step of steps) checkKinds(step, byId);
  const parsed = {
    ...(matrix ? { matrix } : {}),
    concurrency,
    on_failure: onFailure,
    steps,
  } as const;
  // Lay it out once, so a cycle or a graph that is too large is never published.
  expandGraph(parsed);
  return parsed;
}

/** Every combination of the values of `axes`, the last axis changing fastest. */
function combinations(
  axes: readonly string[],
  matrix: Record<string, InputValue[]>,
): Record<string, InputValue>[] {
  let rows: Record<string, InputValue>[] = [{}];
  for (const axis of axes) {
    rows = rows.flatMap((row) => (matrix[axis] ?? []).map((value) => ({ ...row, [axis]: value })));
  }
  return rows;
}

type Copy = Pick<GraphNode, "id" | "step" | "matrix">;

/** One copy of a step, with its matrix values filled in and its references naming other copies. */
function layOut(step: GraphStep, copy: Copy, copies: ReadonlyMap<string, Copy[]>): GraphNode {
  const needs = new Set<string>();
  const own = copy.matrix ?? {};
  /** The copies of a step this one is joined with: those with equal values on the axes both have. */
  const joined = (id: string): Copy[] => {
    const found = (copies.get(id) ?? []).filter((c) =>
      Object.entries(c.matrix ?? {}).every(
        ([axis, value]) => !Object.hasOwn(own, axis) || own[axis] === value,
      ),
    );
    for (const c of found) needs.add(c.id);
    return found;
  };
  const refText = (ref: Extract<Ref, { step: string }>, id: string) =>
    `{{steps.${id}.${ref.kind ?? "outputs"}[${ref.index}]}}`;
  const fill = (raw: string, where: string): InputValue => {
    const replace = (inner: string): InputValue => {
      const ref = parseRef(inner, where);
      if ("matrix" in ref) return copy.matrix?.[ref.matrix] as InputValue;
      if ("input" in ref) return `{{${inner}}}`;
      const from = joined(ref.step);
      if (from.length > 1) {
        fail(
          `${where}: step "${ref.step}" runs ${from.length} times here; use it in a list, or give this step the same matrix axis`,
        );
      }
      return refText(ref, (from[0] as Copy).id);
    };
    const whole = WHOLE_TEMPLATE_RE.exec(raw);
    if (whole) return replace(whole[1] as string);
    return raw.replace(TEMPLATE_RE, (_, inner: string) => String(replace(inner)));
  };
  const list = (raw: readonly string[], where: string, max: number): string[] => {
    const filled = raw.flatMap((item, i) => {
      const whole = WHOLE_TEMPLATE_RE.exec(item);
      const ref = whole ? parseRef(whole[1] as string, where) : undefined;
      // In a list, a step that runs several times gives one item per copy.
      if (ref && "step" in ref) return joined(ref.step).map((c) => refText(ref, c.id));
      return [String(fill(item, `${where}[${i}]`))];
    });
    if (filled.length > max) fail(`${where} has ${filled.length} values; at most ${max} are taken`);
    return filled;
  };

  const definition: GraphStep = { ...step, id: copy.id };
  if (step.args) {
    definition.args = step.args.map((arg, i) => String(fill(arg, `${step.id}.args[${i}]`)));
  }
  if (step.options) {
    definition.options = Object.fromEntries(
      Object.entries(step.options).map(([name, raw]): [string, RunOptionValue] => {
        const where = `${step.id}.options.${name}`;
        if (Array.isArray(raw)) return [name, list(raw, where, MAX_LIST)];
        return [name, typeof raw === "string" ? fill(raw, where) : raw];
      }),
    );
  }
  if (step.inputs) {
    definition.inputs = Object.fromEntries(
      Object.entries(step.inputs).map(([name, raw]) => {
        const where = `${step.id}.inputs.${name}`;
        return [
          name,
          Array.isArray(raw) ? list(raw, where, MAX_INPUT_FILES) : String(fill(raw, where)),
        ];
      }),
    );
  }
  for (const id of step.needs ?? []) joined(id);
  return { ...copy, needs: [...needs], definition };
}

/** Every step as it will run, each after the ones it waits for; refuses a cycle and too many steps. */
export function expandGraph(manifest: Pick<GraphManifest, "matrix" | "steps">): GraphNode[] {
  const copies = new Map<string, Copy[]>();
  let count = 0;
  for (const step of manifest.steps) {
    const rows = step.matrix ? combinations(step.matrix, manifest.matrix ?? {}) : [];
    count += Math.max(1, rows.length);
    copies.set(
      step.id,
      step.matrix
        ? rows.map((matrix, i) => ({ id: `${step.id}.${i + 1}`, step: step.id, matrix }))
        : [{ id: step.id, step: step.id }],
    );
  }
  if (count > MAX_EXPANDED_STEPS) {
    fail(`the matrix makes ${count} steps; at most ${MAX_EXPANDED_STEPS} can run`);
  }
  let left = manifest.steps.flatMap((step) =>
    (copies.get(step.id) as Copy[]).map((copy) => layOut(step, copy, copies)),
  );
  const ordered: GraphNode[] = [];
  const done = new Set<string>();
  while (left.length > 0) {
    const ready = left.filter((node) => node.needs.every((id) => done.has(id)));
    if (ready.length === 0) {
      const ring = [...new Set(left.map((node) => node.step))].slice(0, 5).join(", ");
      fail(`the steps wait for each other in a circle: ${ring}`);
    }
    for (const node of ready) done.add(node.id);
    ordered.push(...ready);
    left = left.filter((node) => !done.has(node.id));
  }
  return ordered;
}
