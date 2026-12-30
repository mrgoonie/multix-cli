/**
 * Validation of recipes and entries, for model answers, imported files and
 * stored records alike. Every string is untrusted: control characters are
 * removed and lengths are capped. Runtime-neutral.
 */

import { ValidationError } from "../core/errors.js";
import { withoutCredentials } from "./public-link.js";
import {
  PROMPT_FORMAT,
  PROMPT_KINDS,
  PROMPT_MODALITIES,
  type PromptEntry,
  type PromptFacets,
  type PromptKind,
  type PromptModality,
  type PromptRecipe,
  type PromptSource,
  type PromptSourceType,
  type PromptVariable,
  type StyleRecipe,
  type TargetPrompt,
} from "./types.js";

export const ENTRY_ID_RE = /^prm_[0-9a-f]{32}$/;
export const PROMPT_MAX_CHARS = 8000;
const TITLE_MAX = 160;
const LINE_MAX = 600;
const LIST_MAX = 24;

const SOURCE_TYPES: readonly PromptSourceType[] = [
  "manual",
  "file",
  "url",
  "youtube",
  "social",
  "web",
];
const STYLE_TEXT = [
  "subject",
  "composition",
  "lighting",
  "medium",
  "camera",
  "motion",
  "audio",
  "mood",
] as const;
/** Characters that never belong in stored text (tab and newline stay), hidden tag characters included. */
const CONTROL_RE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what is removed
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/gu;
export const VARIABLE_NAME_RE = /^[a-z][a-z0-9_]{0,39}$/;
/** `{name}` placeholders in a prompt. */
export const PLACEHOLDER_RE = /\{([a-z][a-z0-9_]{0,39})\}/g;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function cleanText(value: unknown, max = LINE_MAX): string {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL_RE, "").trim().slice(0, max);
}

/** Lowercase kebab-case, diacritics folded; empty when nothing is left. */
export function slug(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].slice(0, LIST_MAX);
}

export const slugs = (value: unknown): string[] => unique(list(value).map(slug));

function parseStyle(value: unknown): StyleRecipe {
  const raw = record(value);
  const style: StyleRecipe = {};
  for (const key of STYLE_TEXT) {
    const text = cleanText(raw[key]);
    if (text) style[key] = text;
  }
  const palette = unique(list(raw.palette).map((c) => cleanText(c, 80)));
  if (palette.length > 0) style.palette = palette;
  return style;
}

function parseParams(value: unknown): Record<string, string> | undefined {
  const pairs: [unknown, unknown][] = Array.isArray(value)
    ? value.map((p) => [record(p).name, record(p).value])
    : Object.entries(record(value));
  const params = pairs
    .map(([k, v]) => [cleanText(k, 60), cleanText(typeof v === "number" ? String(v) : v, 200)])
    .filter(([k, v]) => k && v && k !== "__proto__")
    .slice(0, LIST_MAX);
  return params.length > 0 ? Object.fromEntries(params) : undefined;
}

export function parsePrompts(value: unknown): TargetPrompt[] {
  const seen = new Set<string>();
  const prompts: TargetPrompt[] = [];
  for (const item of list(value).slice(0, LIST_MAX)) {
    const raw = record(item);
    const target = cleanText(raw.target, 120);
    const prompt = cleanText(raw.prompt, PROMPT_MAX_CHARS);
    if (!target || !prompt || seen.has(target)) continue;
    seen.add(target);
    const negative = cleanText(raw.negative, PROMPT_MAX_CHARS);
    const params = parseParams(raw.params);
    prompts.push({ target, prompt, ...(negative ? { negative } : {}), ...(params && { params }) });
  }
  return prompts;
}

/** The variables the prompts use, described by `value` where it names them. */
export function variablesFor(prompts: TargetPrompt[], value: unknown): PromptVariable[] {
  const used = new Set<string>();
  for (const p of prompts) {
    for (const text of [p.prompt, p.negative ?? ""]) {
      for (const match of text.matchAll(PLACEHOLDER_RE)) used.add(match[1] as string);
    }
  }
  const declared = new Map(list(value).map((v) => [cleanText(record(v).name, 40), record(v)]));
  return [...used].map((name) => ({
    name,
    description: cleanText(declared.get(name)?.description),
    default: cleanText(declared.get(name)?.default),
  }));
}

export function parseFacets(value: unknown): PromptFacets {
  const raw = record(value);
  return {
    styles: slugs(raw.styles),
    use_cases: slugs(raw.use_cases),
    techniques: slugs(raw.techniques),
    moods: slugs(raw.moods),
  };
}

export function parseSource(value: unknown): PromptSource {
  const raw = record(value);
  const type = SOURCE_TYPES.find((t) => t === raw.type);
  if (!type) throw new ValidationError(`source.type must be one of ${SOURCE_TYPES.join(", ")}`);
  const source: PromptSource = {
    type,
    fetched_at: cleanText(raw.fetched_at, 40) || new Date().toISOString(),
  };
  for (const key of ["url", "platform", "author", "title", "sha256"] as const) {
    const text = cleanText(raw[key], 2000);
    if (text) source[key] = key === "url" ? withoutCredentials(text) : text;
  }
  return source;
}

export function isKind(value: unknown): value is PromptKind {
  return PROMPT_KINDS.includes(value as PromptKind);
}

export function isModality(value: unknown): value is PromptModality {
  return PROMPT_MODALITIES.includes(value as PromptModality);
}

/** A recipe from a file or a record; throws ValidationError when it cannot be used. */
export function parseRecipe(value: unknown): PromptRecipe {
  const raw = record(value);
  if (raw.format !== PROMPT_FORMAT) {
    throw new ValidationError(`Not a prompt recipe (expected "format": ${PROMPT_FORMAT})`);
  }
  const title = cleanText(raw.title, TITLE_MAX);
  if (!title) throw new ValidationError("A recipe needs a title");
  if (!isKind(raw.kind)) {
    throw new ValidationError(`kind must be one of ${PROMPT_KINDS.join(", ")}`);
  }
  if (!isModality(raw.modality)) {
    throw new ValidationError(`modality must be one of ${PROMPT_MODALITIES.join(", ")}`);
  }
  const prompts = parsePrompts(raw.prompts);
  if (!prompts.some((p) => p.target === "generic")) {
    throw new ValidationError('A recipe needs a prompt with target "generic"');
  }
  const sourcePrompt = cleanText(raw.source_prompt, PROMPT_MAX_CHARS);
  const generation = record(raw.generation);
  const cost = generation.cost_usd;
  return {
    format: PROMPT_FORMAT,
    title,
    summary: cleanText(raw.summary, 2000),
    kind: raw.kind,
    modality: raw.modality,
    style: parseStyle(raw.style),
    variables: variablesFor(prompts, raw.variables),
    prompts,
    ...(sourcePrompt ? { source_prompt: sourcePrompt } : {}),
    facets: parseFacets(raw.facets),
    models: unique(list(raw.models).map((m) => cleanText(m, 120))),
    language: cleanText(raw.language, 40) || "en",
    tags: slugs(raw.tags),
    source: parseSource(raw.source),
    ...(cleanText(generation.model, 80)
      ? {
          generation: {
            model: cleanText(generation.model, 80),
            at: cleanText(generation.at, 40),
            ...(typeof cost === "number" && Number.isFinite(cost) ? { cost_usd: cost } : {}),
          },
        }
      : {}),
  };
}

export function newEntryId(): string {
  return `prm_${crypto.randomUUID().replaceAll("-", "")}`;
}

export function newEntry(recipe: PromptRecipe, examples: string[] = [], now = new Date()) {
  const at = now.toISOString();
  return {
    id: newEntryId(),
    created_at: at,
    updated_at: at,
    examples: parseExamples(examples),
    recipe,
  } satisfies PromptEntry;
}

/** Media library refs or public https links. */
export function parseExamples(value: unknown): string[] {
  return unique(list(value).map((v) => cleanText(v, 2000))).map((example) => {
    if (!/^(multix:\/\/media\/|https:\/\/)/.test(example)) {
      throw new ValidationError("An example is a multix://media/ reference or an https link");
    }
    return withoutCredentials(example);
  });
}

export function parseEntry(value: unknown): PromptEntry {
  const raw = record(value);
  const id = cleanText(raw.id, 40);
  if (!ENTRY_ID_RE.test(id)) throw new ValidationError("Not a prompt library entry");
  return {
    id,
    created_at: cleanText(raw.created_at, 40),
    updated_at: cleanText(raw.updated_at, 40),
    examples: parseExamples(raw.examples),
    recipe: parseRecipe(raw.recipe),
  };
}
