/**
 * Search by meaning: the text about a file that is turned into numbers, the
 * same for a search, and how alike two of them are. The numbers of one model
 * mean nothing to another, so each is kept with the identity of what made it.
 */

import {
  type TokenPrice,
  likelyTokensOf,
  mostTokensOf,
  tokenPrice,
} from "../../../src/budget/text-model-prices.js";
import type { PromptRecipe } from "../../../src/prompts/types.js";
import { sha256Hex } from "../usage/sha256-sync.js";
import { MAX_DESCRIPTION_CHARS, clip } from "./ai-request.js";
import { AI_MODELS, type AiContent, type AiProvider } from "./ai-types.js";
import type { Asset } from "./library-types.js";

/** Change it with the texts below: files are then sent again instead of compared with old ones. */
const TEXT_FORMAT = 1;
const MAX_NAME_CHARS = 200;
const MAX_TAG_CHARS = 400;
const MAX_PROMPT_CHARS = 2_000;
/** The longest search that is understood; it is cut off there. */
export const MAX_SEARCH_CHARS = 500;

export const dimensionsOf = (provider: AiProvider, model: string): number | null =>
  AI_MODELS.find((m) => m.work === "embed" && m.provider === provider && m.model === model)
    ?.dimensions ?? null;

/** What two sets of numbers must share to be compared. */
export const identityOf = (provider: AiProvider, model: string): string =>
  `${provider}/${model}/${dimensionsOf(provider, model)}/${TEXT_FORMAT}`;

/** The text about a file; empty when nothing the owner allows is known. */
export function embeddingText(
  asset: Asset,
  prompt: string | null,
  content: AiContent[],
  provider: AiProvider,
): string {
  const details = content.includes("details");
  const title = details ? clip(asset.name, MAX_NAME_CHARS) : "";
  const lines = [
    ...(details
      ? [
          asset.description && clip(asset.description.text, MAX_DESCRIPTION_CHARS),
          clip(asset.tags.join(", "), MAX_TAG_CHARS),
          asset.kind,
          asset.projectName && clip(asset.projectName, MAX_NAME_CHARS),
        ]
      : []),
    content.includes("prompt") && prompt ? clip(prompt, MAX_PROMPT_CHARS) : null,
  ].filter(Boolean);
  return textToFind(title, lines, provider);
}

function textToFind(title: string, lines: unknown[], provider: AiProvider): string {
  if (!title && lines.length === 0) return "";
  // The form Google documents for texts to be found; other models take them as they are.
  if (provider === "gemini") return `title: ${title || "none"} | text: ${lines.join("\n")}`;
  return [title, ...lines].filter(Boolean).join("\n");
}

const MAX_STYLE_CHARS = 1_000;

/**
 * The text about an entry of the prompt library. What describes it is `details`;
 * the prompts themselves are sent only when the owner allows `prompt`.
 */
export function promptEmbeddingText(
  recipe: PromptRecipe,
  content: AiContent[],
  provider: AiProvider,
): string {
  const details = content.includes("details");
  const title = details ? clip(recipe.title, MAX_NAME_CHARS) : "";
  const { styles, use_cases, techniques, moods } = recipe.facets;
  const generic = recipe.prompts.find((p) => p.target === "generic")?.prompt;
  const lines = [
    ...(details
      ? [
          recipe.summary && clip(recipe.summary, MAX_DESCRIPTION_CHARS),
          clip(
            [...recipe.tags, ...styles, ...use_cases, ...techniques, ...moods].join(", "),
            MAX_TAG_CHARS,
          ),
          clip(Object.values(recipe.style).flat().join(", "), MAX_STYLE_CHARS),
          `${recipe.modality} ${recipe.kind}`,
        ]
      : []),
    content.includes("prompt")
      ? clip([generic, recipe.source_prompt].filter(Boolean).join("\n"), MAX_PROMPT_CHARS)
      : null,
  ].filter(Boolean);
  return textToFind(title, lines, provider);
}

/** A search as people type it, without what makes no difference. */
export const searchText = (query: string): string => clip(query.normalize("NFC"), MAX_SEARCH_CHARS);

export const searchPrompt = (query: string, provider: AiProvider): string =>
  provider === "gemini" ? `task: search result | query: ${query}` : query;

export function embeddingPrice(
  provider: AiProvider,
  model: string,
  text: string,
  at: Date,
): TokenPrice {
  const units = (tokens: number) => ({ input_text_tokens: tokens });
  return tokenPrice(provider, model, units(likelyTokensOf(text)), units(mostTokensOf(text)), at);
}

/** Tells whether the text about a file is still the one its numbers were made from. */
export const textMark = (text: string): string => sha256Hex(text).slice(0, 32);

/**
 * Numbers as one byte each, scaled to the largest of them. Only the direction
 * matters when they are compared, and this keeps it well enough at an eighth
 * of the room.
 */
export function packVector(values: number[]): string {
  const largest = values.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  if (!(largest > 0)) throw new Error("The model answered without a direction");
  let binary = "";
  for (const value of values) {
    binary += String.fromCharCode(Math.round((value / largest) * 127) & 0xff);
  }
  return btoa(binary);
}

/** The same numbers, scaled to length 1. */
export function unpackVector(packed: string): Float32Array {
  const binary = atob(packed);
  const vector = new Float32Array(binary.length);
  let squares = 0;
  for (let i = 0; i < binary.length; i++) {
    const value = (binary.charCodeAt(i) << 24) >> 24;
    vector[i] = value;
    squares += value * value;
  }
  const length = Math.sqrt(squares) || 1;
  for (let i = 0; i < vector.length; i++) vector[i] = (vector[i] as number) / length;
  return vector;
}

/** The cosine of the angle between a vector of length 1 and a packed one, without unpacking it. */
export function likeness(to: Float32Array, packed: string): number {
  const binary = atob(packed);
  if (binary.length !== to.length) return 0;
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < to.length; i++) {
    const value = (binary.charCodeAt(i) << 24) >> 24;
    sum += (to[i] as number) * value;
    squares += value * value;
  }
  return sum / (Math.sqrt(squares) || 1);
}
