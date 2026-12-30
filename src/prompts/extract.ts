/**
 * One Gemini request that turns a resolved source into a PromptRecipe: no
 * tools, a response schema, and validation of what comes back.
 * Runtime-neutral: local files are turned into parts by the caller.
 */

import { tokenCost } from "../budget/text-model-prices.js";
import { ProviderError, ValidationError } from "../core/errors.js";
import type { FetchLike } from "../core/fetch-json.js";
import {
  type ContentPart,
  type GeminiUsage,
  extractText,
  generateContent,
  uploadFile,
} from "../providers/gemini/client.js";
import { EXTRACT_MAX_OUTPUT_TOKENS, EXTRACT_MODEL_DEFAULT } from "./limits.js";
import { parseRecipe } from "./normalize.js";
import { RECIPE_SCHEMA, defaultTargets, extractionPrompt } from "./schema.js";
import {
  PROMPT_FORMAT,
  type PromptRecipe,
  type ResolvedSource,
  type SourceMedia,
} from "./types.js";

/** Larger media goes through the Files API. */
export const INLINE_MEDIA_MAX_BYTES = 20 * 1024 * 1024;
/** Media of one request (a carousel); the rest is left out. */
export const MAX_MEDIA = 10;

export { EXTRACT_MAX_OUTPUT_TOKENS, EXTRACT_MODEL_DEFAULT, EXTRACT_MODELS } from "./limits.js";

const TIMEOUT_MS = 600_000;
const MIME_DEFAULTS = { image: "image/jpeg", video: "video/mp4", audio: "audio/mpeg" };

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

/** The part of a medium given as bytes or as a file URI. */
export async function mediaPart(media: SourceMedia, apiKey: string): Promise<ContentPart> {
  const mimeType = media.mime ?? MIME_DEFAULTS[media.kind];
  if (media.url) return { fileData: { mimeType, fileUri: media.url } };
  const { bytes } = media;
  if (!bytes) throw new ValidationError("This source cannot read local files");
  if (bytes.byteLength <= INLINE_MEDIA_MAX_BYTES) {
    return { inlineData: { mimeType, data: base64(bytes) } };
  }
  const file = await uploadFile(
    {
      blob: new Blob([bytes as Uint8Array<ArrayBuffer>]),
      displayName: `prompt-${media.kind}`,
      mimeType,
    },
    { apiKey },
  );
  return { fileData: { mimeType: file.mimeType, fileUri: file.uri } };
}

export interface ExtractOptions {
  source: ResolvedSource;
  apiKey: string;
  model?: string;
  /** Models to write their own prompt for; by default chosen from the medium. */
  targets?: string[];
  /** Language of the descriptions. */
  language?: string;
  /** Turns one medium into a part; the CLI reads local files here. */
  toPart?: (media: SourceMedia, apiKey: string) => Promise<ContentPart>;
  fetch?: FetchLike;
  now?: Date;
}

export async function extractRecipe(
  options: ExtractOptions,
): Promise<{ recipe: PromptRecipe; usage?: GeminiUsage }> {
  const { source, apiKey, model = EXTRACT_MODEL_DEFAULT, language = "en" } = options;
  if (source.media.length === 0 && !source.text?.trim() && !source.source_prompt?.trim()) {
    throw new ValidationError("The source holds no media and no text to analyze");
  }
  const targets = [
    ...new Set(options.targets?.length ? options.targets : defaultTargets(source)),
  ].filter((t) => t !== "generic");
  const toPart = options.toPart ?? mediaPart;
  const parts: ContentPart[] = [];
  for (const media of source.media.slice(0, MAX_MEDIA)) parts.push(await toPart(media, apiKey));
  parts.push({ text: extractionPrompt(source, targets, language) });
  const response = await generateContent(
    {
      model,
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseMimeType: "application/json",
        responseJsonSchema: RECIPE_SCHEMA,
        maxOutputTokens: EXTRACT_MAX_OUTPUT_TOKENS,
      },
    },
    { apiKey, timeoutMs: TIMEOUT_MS, fetch: options.fetch },
  );
  const at = options.now ?? new Date();
  const usage = response.usageMetadata;
  const cost = usage
    ? tokenCost(
        "gemini",
        model,
        {
          input_text_tokens: usage.promptTokenCount ?? 0,
          output_text_tokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
        },
        at,
      )
    : null;
  return {
    recipe: recipeFromAnswer(extractText(response), {
      source,
      model,
      targets,
      language,
      at,
      ...(cost === null ? {} : { cost }),
    }),
    ...(usage ? { usage } : {}),
  };
}

/** The model's answer with what only we know (source, models) put in. */
export function recipeFromAnswer(
  text: string,
  context: {
    source: ResolvedSource;
    model: string;
    targets: string[];
    language: string;
    at: Date;
    cost?: number;
  },
): PromptRecipe {
  let answer: Record<string, unknown>;
  try {
    answer = JSON.parse(text) as Record<string, unknown>;
  } catch (cause) {
    throw new ProviderError("The model did not answer with JSON", "gemini", { cause });
  }
  const allowed = new Set(["generic", ...context.targets]);
  const prompts = (Array.isArray(answer?.prompts) ? answer.prompts : []).filter((p) =>
    allowed.has((p as { target?: unknown } | null)?.target as string),
  ) as { target: string }[];
  try {
    return parseRecipe({
      ...answer,
      format: PROMPT_FORMAT,
      prompts,
      models: prompts.map((p) => p.target).filter((t) => t !== "generic"),
      language: context.language,
      source: context.source.source,
      // Verbatim from the source, never the model's retelling.
      source_prompt: context.source.source_prompt,
      generation: {
        model: context.model,
        at: context.at.toISOString(),
        cost_usd: context.cost,
      },
    });
  } catch (error) {
    throw new ProviderError(
      `The model's answer is not a usable recipe: ${(error as Error).message}`,
      "gemini",
      { cause: error },
    );
  }
}
