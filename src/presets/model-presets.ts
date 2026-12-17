/**
 * Model presets: named bundles of `task -> provider:model` refs that pick the
 * model a command uses when the caller names none. A user keeps several
 * presets and marks one as the default; an explicit model always wins.
 *
 * Runtime-neutral (no node:* imports): the CLI (~/.multix/presets.json) and
 * the MCP Worker (one record per account) share the shape, the validation and
 * the resolution below, so a preset picks the same model on both.
 */

import { TASKS, type Task } from "../capabilities/capability-types.js";
import { COMMAND_CAPABILITIES } from "../capabilities/command-capabilities.js";
import { ValidationError } from "../core/errors.js";

export const PRESET_SCHEMA = "multix.model-presets/v1";

/** Tasks a preset can set a model for (`any` names no task). */
export const PRESET_TASKS: readonly Task[] = TASKS.filter((t) => t !== "any");

export const MAX_PRESETS = 50;
export const MAX_REFS_PER_TASK = 8;
export const MAX_DESCRIPTION_CHARS = 200;
export const MAX_MODEL_REF_CHARS = 256;
/** Selects no preset for one run (`MULTIX_PRESET=none`, `preset: "none"`). */
export const NO_PRESET = "none";

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Printable ASCII without whitespace: every provider's model ids and refs fit. */
const MODEL_RE = /^[\x21-\x7e]+$/;

export interface ModelPreset {
  name: string;
  description?: string;
  /** Per task, `provider:model` refs in order of preference. */
  models: Partial<Record<Task, string[]>>;
  /** ISO 8601 time of the last change. */
  updated_at?: string;
}

export interface PresetBook {
  schema: typeof PRESET_SCHEMA;
  /** Name of the default preset; absent means no preset applies by default. */
  default?: string;
  presets: ModelPreset[];
}

/** A preset input or selection that cannot be used (classified VALIDATION_ERROR). */
export class PresetError extends ValidationError {}

export function emptyBook(): PresetBook {
  return { schema: PRESET_SCHEMA, presets: [] };
}

export function isPresetName(value: unknown): value is string {
  return typeof value === "string" && NAME_RE.test(value) && value !== NO_PRESET;
}

export function assertPresetName(value: unknown): string {
  if (!isPresetName(value)) {
    throw new PresetError(
      `Preset name must be 1-64 lower-case letters, digits, _ or -, starting with a letter or digit, and not "${NO_PRESET}"`,
    );
  }
  return value;
}

/** `provider:model` split at the first colon; model ids may contain more colons. */
export function parseModelRef(ref: string): { provider: string; model: string } {
  const colon = ref.indexOf(":");
  const provider = colon > 0 ? ref.slice(0, colon) : "";
  const model = colon > 0 ? ref.slice(colon + 1) : "";
  if (
    ref.length > MAX_MODEL_REF_CHARS ||
    !PROVIDER_RE.test(provider) ||
    !model ||
    !MODEL_RE.test(model)
  ) {
    throw new PresetError(
      `Model "${ref.slice(0, 80)}" must be <provider>:<model>, e.g. fal:fal-ai/flux/dev or gemini:gemini-3-pro-image (no spaces, at most ${MAX_MODEL_REF_CHARS} characters)`,
    );
  }
  return { provider, model };
}

function isTaskKey(value: string): value is Task {
  return (PRESET_TASKS as readonly string[]).includes(value);
}

/** Validate a `models` object: known tasks, 1-8 refs each (a single string counts as one). */
export function parsePresetModels(value: unknown): Partial<Record<Task, string[]>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PresetError('models must be an object such as {"image": ["fal:fal-ai/flux/dev"]}');
  }
  const out: Partial<Record<Task, string[]>> = {};
  for (const [task, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isTaskKey(task)) {
      throw new PresetError(`Unknown task "${task}". Valid: ${PRESET_TASKS.join(", ")}`);
    }
    const refs = typeof raw === "string" ? [raw] : raw;
    if (!Array.isArray(refs) || refs.length === 0 || refs.length > MAX_REFS_PER_TASK) {
      throw new PresetError(
        `models.${task} must be a model ref or a list of 1-${MAX_REFS_PER_TASK} refs`,
      );
    }
    const unique: string[] = [];
    for (const ref of refs) {
      if (typeof ref !== "string") throw new PresetError(`models.${task} must hold strings`);
      const trimmed = ref.trim();
      parseModelRef(trimmed);
      if (!unique.includes(trimmed)) unique.push(trimmed);
    }
    out[task] = unique;
  }
  return out;
}

export function parseDescription(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length > MAX_DESCRIPTION_CHARS || /[\0]/.test(value)) {
    throw new PresetError(
      `description must be text of at most ${MAX_DESCRIPTION_CHARS} characters`,
    );
  }
  return value.trim() || undefined;
}

/**
 * A stored book, checked entry by entry. Entries that no longer validate (a
 * task removed in a later version) are dropped instead of failing every run.
 */
export function readBook(value: unknown): PresetBook {
  if (!value || typeof value !== "object") return emptyBook();
  const raw = value as { default?: unknown; presets?: unknown };
  const presets: ModelPreset[] = [];
  for (const entry of Array.isArray(raw.presets) ? raw.presets : []) {
    try {
      const e = entry as Record<string, unknown>;
      const name = assertPresetName(e.name);
      if (presets.some((p) => p.name === name)) continue;
      const models: Partial<Record<Task, string[]>> = {};
      for (const [task, refs] of Object.entries((e.models as Record<string, unknown>) ?? {})) {
        try {
          Object.assign(models, parsePresetModels({ [task]: refs }));
        } catch {
          // Skip only this task.
        }
      }
      const description = parseDescription(e.description);
      presets.push({
        name,
        ...(description ? { description } : {}),
        models,
        ...(typeof e.updated_at === "string" ? { updated_at: e.updated_at } : {}),
      });
    } catch {
      // Skip an unreadable preset.
    }
    if (presets.length >= MAX_PRESETS) break;
  }
  const def =
    typeof raw.default === "string" && presets.some((p) => p.name === raw.default)
      ? raw.default
      : undefined;
  return { schema: PRESET_SCHEMA, ...(def ? { default: def } : {}), presets };
}

export interface PresetInput {
  description?: unknown;
  models?: unknown;
  /** Make it the default preset. */
  default?: unknown;
}

/**
 * Create or replace one preset. `merge` keeps tasks the input does not name
 * (CLI `presets set`); without it `models` replaces the preset's whole map.
 */
export function savePreset(
  book: PresetBook,
  nameValue: unknown,
  input: PresetInput,
  options: { merge?: boolean; clear?: readonly string[]; now?: Date } = {},
): { book: PresetBook; preset: ModelPreset; created: boolean } {
  const name = assertPresetName(nameValue);
  const existing = book.presets.find((p) => p.name === name);
  if (!existing && book.presets.length >= MAX_PRESETS) {
    throw new PresetError(`At most ${MAX_PRESETS} presets; delete one first`);
  }
  if (input.default !== undefined && typeof input.default !== "boolean") {
    throw new PresetError("default must be true or false");
  }
  const given = input.models === undefined ? undefined : parsePresetModels(input.models);
  const models: Partial<Record<Task, string[]>> = options.merge
    ? { ...(existing?.models ?? {}), ...(given ?? {}) }
    : (given ?? existing?.models ?? {});
  for (const task of options.clear ?? []) {
    if (!isTaskKey(task)) {
      throw new PresetError(`Unknown task "${task}". Valid: ${PRESET_TASKS.join(", ")}`);
    }
    delete models[task];
  }
  const description =
    input.description === undefined ? existing?.description : parseDescription(input.description);
  const preset: ModelPreset = {
    name,
    ...(description ? { description } : {}),
    models: sortedModels(models),
    updated_at: (options.now ?? new Date()).toISOString(),
  };
  const presets = existing
    ? book.presets.map((p) => (p.name === name ? preset : p))
    : [...book.presets, preset];
  let def = book.default;
  if (input.default === true) def = name;
  else if (input.default === false && def === name) def = undefined;
  return {
    book: { schema: PRESET_SCHEMA, ...(def ? { default: def } : {}), presets },
    preset,
    created: !existing,
  };
}

function sortedModels(models: Partial<Record<Task, string[]>>): Partial<Record<Task, string[]>> {
  const out: Partial<Record<Task, string[]>> = {};
  for (const task of PRESET_TASKS) if (models[task]?.length) out[task] = models[task];
  return out;
}

export function deletePreset(book: PresetBook, nameValue: unknown): PresetBook {
  const name = assertPresetName(nameValue);
  if (!book.presets.some((p) => p.name === name)) throw new PresetError(`No preset "${name}"`);
  return {
    schema: PRESET_SCHEMA,
    ...(book.default && book.default !== name ? { default: book.default } : {}),
    presets: book.presets.filter((p) => p.name !== name),
  };
}

/** Set (a name) or clear (null) the default preset. */
export function setDefaultPreset(book: PresetBook, nameValue: unknown): PresetBook {
  if (nameValue === null || nameValue === NO_PRESET) {
    return { schema: PRESET_SCHEMA, presets: book.presets };
  }
  const name = assertPresetName(nameValue);
  if (!book.presets.some((p) => p.name === name)) throw new PresetError(`No preset "${name}"`);
  return { schema: PRESET_SCHEMA, default: name, presets: book.presets };
}

/**
 * The preset a run uses: `selected` (a name, or "none" for no preset), else
 * the default. A named preset that does not exist is an error, so a typo never
 * silently falls back to another model.
 */
export function activePreset(book: PresetBook, selected?: string): ModelPreset | undefined {
  const wanted = selected?.trim();
  if (wanted === NO_PRESET) return undefined;
  if (wanted) {
    const found = book.presets.find((p) => p.name === wanted);
    if (!found) throw new PresetError(`No preset "${wanted}"`);
    return found;
  }
  return book.presets.find((p) => p.name === book.default);
}

/** What a preset sets for one run: option values plus where they came from. */
export interface PresetChoice {
  preset: string;
  task: Task;
  provider: string;
  model: string;
  /** Option values to set (long names without dashes). */
  options: Record<string, string>;
}

export interface PresetRunContext {
  /** Normalised command path, e.g. `gemini generate`. */
  command: string;
  /** `multix generate <task>`: the task positional. */
  task?: string;
  /** --provider when the caller gave one (generate, speech generate). */
  provider?: string;
  /** Long names (no dashes) of the options and file inputs the run gives. */
  given?: readonly string[];
}

/** Options that hand a command a source image (a first frame, a reference, a picture to edit). */
const IMAGE_INPUTS = new Set([
  "image",
  "image-url",
  "first-frame",
  "input-image",
  "start-image",
  "ref-image",
  "reference-image",
  "file",
]);
/**
 * Commands whose image option is not a first frame: `toapis video --image` is
 * a reference image for a text-to-video run; its first frame is --first-frame.
 */
const COMMAND_IMAGE_INPUTS: Readonly<Record<string, ReadonlySet<string>>> = {
  "toapis video": new Set(["first-frame"]),
};
/** Options that hand a command a source video. */
const VIDEO_INPUTS = new Set([
  "video",
  "video-url",
  "ref-video",
  "reference-video",
  "previous-video",
]);

/**
 * The task a run of a multi-task command performs, from the inputs it gives:
 * `fal video --image-url` is image-to-video, `fal video` alone text-to-video.
 * A preset model of another task would get the wrong kind of request, so a
 * run whose task cannot be told (`atlas audio` without input: speech or
 * music?) gets no preset model at all.
 */
export function runTasks(
  tasks: readonly Task[],
  given: readonly string[] = [],
  imageInputs: ReadonlySet<string> = IMAGE_INPUTS,
): Task[] {
  if (tasks.length <= 1) return [...tasks];
  const names = new Set(given);
  const hasImage = [...imageInputs].some((n) => names.has(n));
  const hasVideo = [...VIDEO_INPUTS].some((n) => names.has(n));
  const hasAudio = names.has("audio");
  const has = (task: Task) => tasks.includes(task);
  if (has("upscale")) return ["upscale"];
  // A face to animate (video or still image) plus the line it speaks.
  if (has("lipsync") && hasAudio && (hasVideo || hasImage)) return ["lipsync"];
  if (has("video-edit") && hasVideo) return ["video-edit"];
  if (has("image-to-video") && hasImage) return ["image-to-video"];
  if (has("image-edit") && hasImage) return ["image-edit"];
  if (has("transcription") && hasAudio) return ["transcription"];
  if (has("video")) return ["video"];
  if (has("image")) return ["image"];
  return [];
}

function firstRef(
  preset: ModelPreset,
  tasks: readonly Task[],
  provider: string | undefined,
): { task: Task; provider: string; model: string } | undefined {
  for (const task of tasks) {
    for (const ref of preset.models[task] ?? []) {
      const parsed = parseModelRef(ref);
      if (provider === undefined || parsed.provider === provider) return { task, ...parsed };
    }
  }
  return undefined;
}

/** Whether a preset can ever choose the model of `command` (no file is read for the rest). */
export function presetApplies(command: string): boolean {
  if (command === "generate" || command === "speech generate") return true;
  const capability = COMMAND_CAPABILITIES[command];
  return capability !== undefined && !capability.tasks.includes("any");
}

/**
 * The model option values `preset` gives a run that names no model, or
 * undefined when it has none for the command. The caller has already checked
 * that the command takes --model and that none was given.
 *
 * - `generate <task>`: the first ref for the task (of --provider's provider
 *   when given), passed as `--model provider:model`.
 * - `speech generate`: the first speech ref (of --provider when given); sets
 *   --provider too when it was not given.
 * - a provider command: the first ref whose provider is the command's group,
 *   for the task the run performs (runTasks). Commands that take any task
 *   (`fal run`) get nothing.
 */
export function presetChoice(preset: ModelPreset, ctx: PresetRunContext): PresetChoice | undefined {
  const { command } = ctx;
  if (command === "generate") {
    if (!ctx.task || !isTaskKey(ctx.task)) return undefined;
    // `generate video --image` is an image-to-video request, `generate image --image` an edit.
    const generic = ctx.task === "video" || ctx.task === "image";
    const tasks = generic
      ? runTasks([ctx.task, ctx.task === "video" ? "image-to-video" : "image-edit"], ctx.given)
      : [ctx.task];
    const hit = firstRef(preset, tasks, ctx.provider);
    if (!hit) return undefined;
    return { preset: preset.name, ...hit, options: { model: `${hit.provider}:${hit.model}` } };
  }
  if (command === "speech generate") {
    const hit = firstRef(preset, ["speech"], ctx.provider);
    if (!hit) return undefined;
    return {
      preset: preset.name,
      ...hit,
      options: { model: hit.model, ...(ctx.provider ? {} : { provider: hit.provider }) },
    };
  }
  const capability = COMMAND_CAPABILITIES[command];
  if (!capability || !presetApplies(command)) return undefined;
  const group = command.split(" ")[0] ?? "";
  const tasks = runTasks(capability.tasks, ctx.given, COMMAND_IMAGE_INPUTS[command]);
  const hit = firstRef(preset, tasks, group);
  if (!hit) return undefined;
  return { preset: preset.name, ...hit, options: { model: hit.model } };
}
