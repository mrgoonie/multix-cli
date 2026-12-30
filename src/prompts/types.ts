/**
 * Shared contract of the prompt library: what an extraction produces, what is
 * stored, and how a source (file, URL, social post, web page) is handed to the
 * extraction. Runtime-neutral: no node:* imports.
 */

export const PROMPT_FORMAT = 1;

export const PROMPT_KINDS = ["prompt", "template", "best-practice", "reference"] as const;
export type PromptKind = (typeof PROMPT_KINDS)[number];

export const PROMPT_MODALITIES = ["image", "video", "audio", "music", "speech", "text"] as const;
export type PromptModality = (typeof PROMPT_MODALITIES)[number];

/** Model-neutral description of what makes the style; a missing aspect is left out. */
export interface StyleRecipe {
  subject?: string;
  composition?: string;
  lighting?: string;
  palette?: string[];
  medium?: string;
  camera?: string;
  motion?: string;
  audio?: string;
  mood?: string;
}

/** A `{name}` placeholder used in the prompts. */
export interface PromptVariable {
  name: string;
  description: string;
  default: string;
}

export interface TargetPrompt {
  /** `generic`, or a model id of the capability registry. */
  target: string;
  prompt: string;
  negative?: string;
  params?: Record<string, string>;
}

/** What entries are filtered by. Values are lowercase kebab-case. */
export interface PromptFacets {
  styles: string[];
  use_cases: string[];
  techniques: string[];
  moods: string[];
}

export type PromptSourceType = "manual" | "file" | "url" | "youtube" | "social" | "web";

export interface PromptSource {
  type: PromptSourceType;
  url?: string;
  platform?: string;
  author?: string;
  title?: string;
  fetched_at: string;
  /** Of the media that was analyzed. */
  sha256?: string;
}

export interface PromptRecipe {
  format: typeof PROMPT_FORMAT;
  title: string;
  summary: string;
  kind: PromptKind;
  modality: PromptModality;
  style: StyleRecipe;
  variables: PromptVariable[];
  /** Always holds a `generic` entry. */
  prompts: TargetPrompt[];
  /** Prompt the source itself published, verbatim and unverified. */
  source_prompt?: string;
  facets: PromptFacets;
  /** Models this is meant for. */
  models: string[];
  language: string;
  tags: string[];
  source: PromptSource;
  generation?: { model: string; at: string; cost_usd?: number };
}

/** A recipe in a library (local directory or server account). */
export interface PromptEntry {
  /** `prm_` + 32 hex. */
  id: string;
  created_at: string;
  updated_at: string;
  /** Media library refs (`multix://media/...`) or public links showing the style. */
  examples: string[];
  recipe: PromptRecipe;
}

export interface PromptFilter {
  q?: string;
  kind?: PromptKind;
  modality?: PromptModality;
  style?: string;
  use_case?: string;
  technique?: string;
  mood?: string;
  model?: string;
  tag?: string;
  platform?: string;
  limit?: number;
  offset?: number;
}

/** One piece of media to analyze. Exactly one of `path`, `bytes` and `url` is set. */
export interface SourceMedia {
  kind: "image" | "video" | "audio";
  mime?: string;
  /** Local file (CLI only). */
  path?: string;
  bytes?: Uint8Array;
  /** Passed to the model as a file URI (YouTube only). */
  url?: string;
}

/** What a source adapter hands to the extraction. Every string in it is untrusted data. */
export interface ResolvedSource {
  source: PromptSource;
  media: SourceMedia[];
  /** Text of the post or page. */
  text?: string;
  source_prompt?: string;
  warnings: string[];
}
