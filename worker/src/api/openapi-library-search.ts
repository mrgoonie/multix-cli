/** OpenAPI for finding library files by meaning, and files like another one. */

import { SEARCH_FALLBACKS } from "../library/ai-search.js";
import { MAX_SEARCH_CHARS } from "../library/embedding.js";
import { DEFAULT_SEARCH_RESULTS, MAX_SEARCH_RESULTS } from "../library/library-search.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import { FILTER_PARAMS } from "./openapi-library-filters.js";
import { UNAVAILABLE, error, nullable, pathId } from "./openapi-library-parts.js";

const limit: Json = {
  type: "integer",
  minimum: 1,
  maximum: MAX_SEARCH_RESULTS,
  default: DEFAULT_SEARCH_RESULTS,
};
const score: Json = {
  type: ["number", "null"],
  description:
    "How close it is in meaning, up to 1. Compare it only with the others of the same answer. null: not compared",
};
const filterFields: Json = Object.fromEntries(
  FILTER_PARAMS.filter(({ name }) => name !== "q").map(({ name, schema, description }) => [
    name as string,
    { ...(schema as Json), description },
  ]),
);

export const SEARCH_PATHS: Record<string, Json> = {
  "/library/search": {
    post: {
      summary: "Find files by meaning",
      description:
        "Needs the `library:ai` scope, because the text of the search goes to your AI provider and costs a tiny amount, within the monthly budget; the same search again is free. Files with every word of the search come first, then the closest in meaning. When a search by meaning is not possible, the answer is the search by words of the file list, with the reason in `fallback`. The file list itself never sends anything.",
      operationId: "searchLibrary",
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
            limit: { ...limit, description: "The most files in the answer" },
            ...filterFields,
          },
        },
        { q: "a calm evening by the sea", kind: "image" },
      ),
      responses: {
        ...ok("The files", ref("LibrarySearch")),
        ...ERRORS,
        ...BODY_ERRORS,
        "404": error("`collection_not_found`: no such collection"),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/assets/{id}/similar": {
    get: {
      summary: "Files like this one",
      description:
        "Free: compares what was prepared for search by meaning and sends nothing. `similar` is a guess about what files are about; `copies` have the very same content.",
      operationId: "listSimilarLibraryAssets",
      parameters: [
        pathId("med"),
        {
          name: "limit",
          in: "query",
          schema: limit,
          description: "The most similar files in the answer",
        },
      ],
      responses: {
        ...ok("Similar files and copies", ref("LibrarySimilar")),
        ...ERRORS,
        "404": error("`not_found`: no such file"),
        ...UNAVAILABLE,
      },
    },
  },
};

export const SEARCH_SCHEMAS: Record<string, Json> = {
  LibrarySearch: {
    type: "object",
    properties: {
      query: { type: "string" },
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
        description: "The best first",
        items: {
          type: "object",
          properties: {
            asset: ref("LibraryAsset"),
            score,
            words: {
              type: "boolean",
              description: "Every word of the search is in what is known about the file",
            },
          },
        },
      },
      compared: { type: "integer", description: "Files compared in meaning" },
      not_compared: {
        type: "integer",
        description:
          "Files the filters allow that were not compared: not prepared, or beyond the newest 5,000",
      },
      cost_usd: {
        ...nullable("number"),
        description:
          "Of this search, also when words answered it; 0 when nothing was sent or the provider refused. null: not known, because no answer came or it did not say",
      },
    },
  },
  LibrarySimilar: {
    type: "object",
    properties: {
      id: { type: "string" },
      problem: {
        type: ["string", "null"],
        enum: ["off", "not_prepared", null],
        description:
          "Why nothing could be compared: search by meaning is off, or this file is not prepared",
      },
      similar: {
        type: "array",
        items: { type: "object", properties: { asset: ref("LibraryAsset"), score } },
      },
      copies: { type: "array", items: ref("LibraryAsset") },
    },
  },
};
