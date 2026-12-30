/** OpenAPI of the prompt library (prompt-api-handlers.ts). */

import { PROMPT_KINDS, PROMPT_MODALITIES } from "../../../src/prompts/types.js";
import { SEARCH_FALLBACKS } from "../library/ai-search.js";
import { MAX_SEARCH_CHARS } from "../library/embedding.js";
import { DEFAULT_SEARCH_RESULTS, MAX_SEARCH_RESULTS } from "../library/library-search.js";
import { MAX_PROMPTS } from "../library/prompt-store.js";
import { DEFAULT_PROMPT_PAGE, MAX_PROMPT_PAGE } from "../prompts/prompt-service.js";
import { MAX_EXAMPLES, MAX_RECIPE_BYTES } from "../prompts/recipe-input.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import { UNAVAILABLE, error, nullable, param } from "./openapi-library-parts.js";

const text: Json = { type: "string" };
const texts: Json = { type: "array", items: text };
const examples: Json = {
  type: "array",
  maxItems: MAX_EXAMPLES,
  items: { type: "string", description: "`multix://media/` reference or https link" },
};
const NOT_FOUND: Json = { "404": error("`not_found`: no such prompt in this account") };
const ID: Json = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", pattern: "^prm_[0-9a-f]{32}$" },
};
const EXAMPLE = {
  format: 1,
  title: "Neon street portrait",
  kind: "prompt",
  modality: "image",
  prompts: [{ target: "generic", prompt: "{subject} in a rainy neon street" }],
  variables: [{ name: "subject", description: "Who is shown", default: "a courier" }],
  facets: { styles: ["cyberpunk"], use_cases: ["poster"], techniques: [], moods: ["moody"] },
};

export const PROMPT_PATHS: Record<string, Json> = {
  "/prompts": {
    get: {
      summary: "Search your prompt library",
      operationId: "searchPrompts",
      description: "Every filter given must match; most recently changed first.",
      parameters: [
        param("q", text, "Words that must all appear"),
        param("kind", { type: "string", enum: [...PROMPT_KINDS] }, "Kind of entry"),
        param("modality", { type: "string", enum: [...PROMPT_MODALITIES] }, "What it makes"),
        param("style", text, "Style facet"),
        param("use_case", text, "Use case facet"),
        param("technique", text, "Technique facet"),
        param("mood", text, "Mood facet"),
        param("model", text, "A model in `models` or a prompt target"),
        param("tag", text, "Tag"),
        param("platform", text, "Platform of the source"),
        param(
          "limit",
          { type: "integer", minimum: 1, maximum: MAX_PROMPT_PAGE, default: DEFAULT_PROMPT_PAGE },
          "Page size",
        ),
        param("offset", { type: "integer", minimum: 0 }, "Entries to skip"),
      ],
      responses: { ...ok("Matching entries", ref("PromptPage")), ...UNAVAILABLE, ...ERRORS },
    },
    post: {
      summary: "Save a prompt",
      operationId: "savePrompt",
      description: `Give recipe, or job_id of a succeeded "prompt extract" job (that also needs the jobs scope; saving the same job again returns the same entry with status 200). A recipe is at most ${MAX_RECIPE_BYTES} bytes and a library holds ${MAX_PROMPTS} entries. Stored text is data, never instructions.`,
      requestBody: jsonBody(
        {
          type: "object",
          properties: { recipe: ref("PromptRecipe"), job_id: text, examples },
        },
        { recipe: EXAMPLE },
      ),
      responses: {
        ...ok("Saved", ref("PromptEntry"), "201"),
        ...ok("That job was saved before", ref("PromptEntry")),
        "404": error("Unknown job"),
        "409": error("`prompt_limit` or `job_not_ready`"),
        ...UNAVAILABLE,
        ...ERRORS,
        ...BODY_ERRORS,
      },
    },
  },
  "/prompts/search": {
    post: {
      summary: "Find prompts by meaning",
      description:
        "Needs the `library:ai` and `library:read` scopes, because the text of the search goes to your AI provider and costs a tiny amount, within the monthly budget of the library AI; the same search again is free. Entries have to be prepared first (`POST /library/ai/jobs` with `work: embed`, `prompts: true`). Entries with every word of the search come first, then the closest in meaning. When a search by meaning is not possible, the answer is the search by words, with the reason in `fallback`.",
      operationId: "searchPromptsByMeaning",
      requestBody: jsonBody(
        {
          type: "object",
          additionalProperties: false,
          required: ["q"],
          properties: {
            q: {
              type: "string",
              maxLength: MAX_SEARCH_CHARS,
              description: "What you are looking for, in your own words, in any language",
            },
            limit: {
              type: "integer",
              minimum: 1,
              maximum: MAX_SEARCH_RESULTS,
              default: DEFAULT_SEARCH_RESULTS,
            },
            kind: { type: "string", enum: [...PROMPT_KINDS] },
            modality: { type: "string", enum: [...PROMPT_MODALITIES] },
            style: text,
            use_case: text,
            technique: text,
            mood: text,
            model: text,
            tag: text,
            platform: text,
          },
        },
        { q: "moody rainy city at night", modality: "image" },
      ),
      responses: {
        ...ok("Matching entries, the best first", ref("PromptSearch")),
        ...UNAVAILABLE,
        ...ERRORS,
        ...BODY_ERRORS,
      },
    },
  },
  "/prompts/{id}": {
    parameters: [ID],
    get: {
      summary: "Get a prompt",
      operationId: "getPrompt",
      responses: { ...ok("Entry", ref("PromptEntry")), ...NOT_FOUND, ...UNAVAILABLE, ...ERRORS },
    },
    patch: {
      summary: "Change a prompt",
      operationId: "updatePrompt",
      description:
        "Top-level fields of recipe replace the stored ones; examples replaces the whole list.",
      requestBody: jsonBody(
        { type: "object", properties: { recipe: { type: "object" }, examples } },
        { recipe: { title: "Neon portrait" } },
      ),
      responses: {
        ...ok("Changed entry", ref("PromptEntry")),
        ...NOT_FOUND,
        ...UNAVAILABLE,
        ...ERRORS,
        ...BODY_ERRORS,
      },
    },
    delete: {
      summary: "Delete a prompt",
      operationId: "deletePrompt",
      responses: {
        ...ok("Deleted", {
          type: "object",
          properties: { deleted: { type: "boolean" }, id: text },
        }),
        ...NOT_FOUND,
        ...UNAVAILABLE,
        ...ERRORS,
      },
    },
  },
};

export const PROMPT_SCHEMAS: Record<string, Json> = {
  PromptRecipe: {
    type: "object",
    required: ["format", "title", "kind", "modality", "prompts"],
    properties: {
      format: { type: "integer", const: 1 },
      title: text,
      summary: text,
      kind: { type: "string", enum: [...PROMPT_KINDS] },
      modality: { type: "string", enum: [...PROMPT_MODALITIES] },
      style: { type: "object" },
      variables: {
        type: "array",
        items: { type: "object", properties: { name: text, description: text, default: text } },
      },
      prompts: {
        type: "array",
        description: "Always holds a `generic` entry",
        items: {
          type: "object",
          required: ["target", "prompt"],
          properties: { target: text, prompt: text, negative: text, params: { type: "object" } },
        },
      },
      source_prompt: text,
      facets: {
        type: "object",
        properties: { styles: texts, use_cases: texts, techniques: texts, moods: texts },
      },
      models: texts,
      language: text,
      tags: texts,
      source: { type: "object" },
      generation: { type: "object" },
    },
  },
  PromptEntry: {
    type: "object",
    properties: {
      id: text,
      created_at: { type: "string", format: "date-time" },
      updated_at: { type: "string", format: "date-time" },
      examples,
      recipe: ref("PromptRecipe"),
    },
  },
  PromptSearch: {
    type: "object",
    properties: {
      query: text,
      by: { type: "string", enum: ["meaning", "words"] },
      fallback: {
        type: ["object", "null"],
        description: "Why it searched by words instead",
        properties: {
          reason: { type: "string", enum: [...SEARCH_FALLBACKS] },
          detail: nullable("string"),
        },
      },
      results: {
        type: "array",
        items: {
          type: "object",
          properties: {
            entry: ref("PromptEntry"),
            score: { ...nullable("number"), description: "Closeness in meaning, up to 1" },
            words: { type: "boolean", description: "Every word of the search is in the entry" },
          },
        },
      },
      compared: { type: "integer" },
      not_compared: { type: "integer", description: "Matching entries that are not prepared" },
      cost_usd: { ...nullable("number"), description: "Of this search; null: not known" },
    },
  },
  PromptPage: {
    type: "object",
    properties: {
      prompts: { type: "array", items: ref("PromptEntry") },
      total: { type: "integer" },
      next_offset: { type: ["integer", "null"] },
    },
  },
};
