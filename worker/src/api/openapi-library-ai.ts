/** OpenAPI for the optional descriptions and tags an AI model writes for library files. */

import {
  AI_ACTIONS,
  AI_CONTENT,
  AI_ITEM_STATES,
  AI_JOB_REASONS,
  AI_JOB_STATES,
  AI_LANGUAGES,
  AI_MODELS,
  AI_PROVIDERS,
  AI_SKIPS,
  AI_WORKS,
  DEFAULT_AI_SETTINGS,
  MAX_AI_BATCH,
  MAX_AI_BUDGET_USD,
} from "../library/ai-types.js";
import { AI_BLOCKERS } from "../library/library-ai.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import { FILTER_PARAMS } from "./openapi-library-filters.js";
import { UNAVAILABLE, error, nullable, pathId } from "./openapi-library-parts.js";

const time = { type: "string", format: "date-time" };
const count = (description: string): Json => ({ type: "integer", description });
const usd = (description: string): Json => ({ ...nullable("number"), description });
const counts = (names: readonly string[], description: string): Json => ({
  type: "object",
  description,
  properties: Object.fromEntries(names.map((name) => [name, { type: "integer" }])),
});

const settingFields: Json = {
  enabled: {
    type: "boolean",
    default: DEFAULT_AI_SETTINGS.enabled,
    description: "While false, nothing is sent and jobs under way stop",
  },
  semantic_search: {
    type: "boolean",
    default: DEFAULT_AI_SETTINGS.semanticSearch,
    description:
      "Search by meaning, while `enabled` is true as well. Setting either to false, or no longer allowing `details` or `prompt`, deletes what was prepared for it",
  },
  embedding_model: {
    type: "string",
    enum: AI_MODELS.filter(({ work }) => work === "embed").map(({ model }) => model),
    default: DEFAULT_AI_SETTINGS.embeddingModel,
    description:
      "Model that prepares files and reads searches. Another one deletes what was prepared, so files have to be prepared again",
  },
  provider: { type: "string", enum: Object.keys(AI_PROVIDERS) },
  model: { type: "string", description: "One of `models` of the status, whose price is known" },
  content: {
    type: "array",
    minItems: 1,
    items: { type: "string", enum: [...AI_CONTENT] },
    description:
      "What may be sent. `details`: name, type, length, project and your tags. `prompt`: the prompt the file was made with. `image`: the picture itself, for images",
  },
  language: { type: "string", enum: [...AI_LANGUAGES], description: "Of what is written" },
  monthly_budget_usd: {
    type: "number",
    exclusiveMinimum: 0,
    maximum: MAX_AI_BUDGET_USD,
    description: "The most that may be spent in a calendar month (UTC), over all jobs together",
  },
  batch_size: {
    type: "integer",
    minimum: 1,
    maximum: MAX_AI_BATCH,
    description: "The most files one job may take",
  },
  exclude_projects: {
    type: "array",
    items: { type: "string" },
    description: "Ids of projects whose files are never sent",
  },
};

/** The filters of the file list, as fields of a body. */
const filterFields: Json = Object.fromEntries(
  FILTER_PARAMS.map(({ name, schema, description }) => [
    name as string,
    { ...(schema as Json), description },
  ]),
);
const planFields: Json = {
  work: {
    type: "string",
    enum: [...AI_WORKS],
    default: "describe",
    description:
      "`describe` writes a description and tags. `embed` prepares files for search by meaning; it sends the same details as text, with the description and all tags, and never a picture",
  },
  ids: {
    type: "array",
    maxItems: MAX_AI_BATCH,
    items: { type: "string" },
    description: "These files (ids or references); not together with filters",
  },
  limit: {
    type: "integer",
    minimum: 1,
    maximum: MAX_AI_BATCH,
    description: "The most files to take, newest first; never more than `batch_size`",
  },
  again: {
    type: "boolean",
    default: false,
    description:
      "Also files this model has done already, and those without a known outcome. They cost again",
  },
  prompts: {
    type: "boolean",
    default: false,
    description:
      "With `work: embed`: entries of the prompt library instead of files, for `POST /prompts/search`. Takes no ids or filters",
  },
  ...filterFields,
};
const JOB_ERRORS: Json = {
  "404": error("`ai_job_not_found`: no such job"),
  "409": error(
    "`ai_job_finished`: it has ended. `ai_off`: turned off, or the settings no longer allow what it was started with",
  ),
};

export const AI_PATHS: Record<string, Json> = {
  "/library/ai": {
    get: {
      summary: "AI descriptions: settings, budget and jobs",
      description:
        "Off until you turn it on; until then nothing is ever sent to a model. Reading this sends nothing.",
      operationId: "getLibraryAi",
      responses: { ...ok("Status", ref("LibraryAi")), ...ERRORS, ...UNAVAILABLE },
    },
    patch: {
      summary: "Change what is allowed",
      description:
        "Needs the `library:ai` and `usage:manage` scopes. What is left out stays. Jobs that were started under settings that allow more than the new ones pause.",
      operationId: "updateLibraryAiSettings",
      requestBody: jsonBody(
        {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: settingFields,
        },
        { enabled: true, content: ["details", "prompt"], monthly_budget_usd: 0.5 },
      ),
      responses: {
        ...ok("The settings", ref("LibraryAiSettings")),
        ...ERRORS,
        ...BODY_ERRORS,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/ai/preview": {
    post: {
      summary: "What a job would send, and what it can cost",
      description:
        "Free: sends nothing to a model and starts nothing. Works while the feature is off. Name files with `ids` or with the filters of the file list.",
      operationId: "previewLibraryAi",
      requestBody: jsonBody(
        { type: "object", additionalProperties: false, properties: planFields },
        { kind: "image", limit: 20 },
      ),
      responses: {
        ...ok("The preview", ref("LibraryAiPreview")),
        ...ERRORS,
        ...BODY_ERRORS,
        "404": error("`collection_not_found`: no such collection"),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/ai/jobs": {
    post: {
      summary: "Start a job",
      description:
        "Needs the `library:ai` scope. Spends money through your provider key, never more than `max_usd` or what is left of the monthly budget: before each request its highest price is held in the usage ledger, and a request that does not fit is not sent. A file version is done once per model, so repeating a request does not pay twice.",
      operationId: "startLibraryAiJob",
      requestBody: jsonBody(
        {
          type: "object",
          additionalProperties: false,
          required: ["max_usd"],
          properties: {
            max_usd: {
              type: "number",
              exclusiveMinimum: 0,
              maximum: MAX_AI_BUDGET_USD,
              description: "The most the job may cost, such as `estimate.highest_usd` of a preview",
            },
            ...planFields,
          },
        },
        { kind: "image", limit: 20, max_usd: 0.05 },
      ),
      responses: {
        ...ok("The job; it goes on by itself", ref("LibraryAiJob"), "202"),
        ...ERRORS,
        ...BODY_ERRORS,
        "404": error("`collection_not_found`: no such collection"),
        "409": error(
          "`ai_off`: not turned on. `ai_search_off`: `embed` needs search by meaning. `ai_key_missing`: no key saved for the provider. `ai_nothing_to_do`: every file is done or left out. `ai_price_unknown`: the model has no known price. `ai_over_limit`: more than `max_usd` or the monthly budget",
        ),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/ai/jobs/{id}": {
    get: {
      summary: "One job and its files that are not done",
      operationId: "getLibraryAiJob",
      parameters: [pathId("ai")],
      responses: {
        ...ok("The job", ref("LibraryAiJobDetails")),
        ...ERRORS,
        "404": JOB_ERRORS["404"],
        ...UNAVAILABLE,
      },
    },
  },
  "/library/ai/jobs/{id}/{action}": {
    post: {
      summary: "Pause, resume, cancel or retry a job",
      description:
        "Needs the `library:ai` scope. `retry` queues the files that failed, those without a known outcome and, in a job you canceled, those that were not sent. The ones without a known outcome may have been charged already. Files that another job has queued, or has sent since for the same version and model, are left out; `ai_nothing_to_do` when none is left.",
      operationId: "controlLibraryAiJob",
      parameters: [
        pathId("ai"),
        {
          name: "action",
          in: "path",
          required: true,
          schema: { type: "string", enum: [...AI_ACTIONS] },
        },
      ],
      responses: {
        ...ok("The job", ref("LibraryAiJobDetails")),
        ...ERRORS,
        ...JOB_ERRORS,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/ai/results": {
    delete: {
      summary: "Take back what models wrote",
      description:
        "Needs the `library:ai` scope. Removes every description and tag a model wrote, and what was prepared for search by meaning. What you wrote or edited stays, and so do the costs.",
      operationId: "clearLibraryAiResults",
      responses: {
        ...ok("Done", { type: "object", properties: { files: count("Files that had some") } }),
        ...ERRORS,
        ...UNAVAILABLE,
      },
    },
  },
};

const month: Json = {
  type: "object",
  properties: {
    limit_usd: { type: "number" },
    committed_usd: usd(
      "Spent this month, with what is held for requests under way or without a known outcome. null: this server keeps no usage records",
    ),
    remaining_usd: usd("null: not known"),
  },
};
const jobFields: Json = {
  id: { type: "string" },
  work: { type: "string", enum: [...AI_WORKS] },
  state: { type: "string", enum: [...AI_JOB_STATES] },
  reason: {
    type: ["string", "null"],
    enum: [...AI_JOB_REASONS, null],
    description: "Why it stands still or ended early; a job that paused itself needs `resume`",
  },
  detail: nullable("string"),
  provider: { type: "string" },
  model: { type: "string" },
  content: settingFields.content,
  max_usd: { type: "number" },
  files: { type: "integer" },
  counts: counts(
    AI_ITEM_STATES,
    "Files by state. `uncertain`: sent, but no answer came; it may have been charged and is not sent again by itself",
  ),
  retryable: { type: "integer", description: "Files that `retry` would send again" },
  created_at: time,
  updated_at: time,
  finished_at: nullable("string"),
};

export const AI_SCHEMAS: Record<string, Json> = {
  LibraryAiSettings: {
    type: "object",
    properties: { ...settingFields, updated_at: nullable("string") },
  },
  LibraryAi: {
    type: "object",
    required: ["settings", "month", "models", "search", "jobs"],
    properties: {
      settings: ref("LibraryAiSettings"),
      sends_to: { type: "string", description: "Host the content goes to" },
      key_saved: { type: "boolean", description: "The account has a key for the provider" },
      month,
      models: {
        type: "array",
        items: {
          type: "object",
          properties: {
            provider: { type: "string" },
            model: { type: "string" },
            image: { type: "boolean", description: "Pictures can be sent to it" },
          },
        },
      },
      search: {
        type: "object",
        description: "Search by meaning",
        properties: {
          enabled: { type: "boolean" },
          sends_to: { type: "string", description: "Host searches and prepared files go to" },
          key_saved: { type: "boolean" },
          prepared: count("Files it can find with the current model"),
          files: count("Files of the library, without the trash"),
          models: {
            type: "array",
            items: {
              type: "object",
              properties: { provider: { type: "string" }, model: { type: "string" } },
            },
          },
        },
      },
      jobs: { type: "array", description: "The newest first", items: ref("LibraryAiJob") },
    },
  },
  LibraryAiPreview: {
    type: "object",
    properties: {
      work: { type: "string", enum: [...AI_WORKS] },
      provider: { type: "string" },
      model: { type: "string" },
      sends_to: { type: "string" },
      content: settingFields.content,
      files: count("Files that would be sent"),
      images: count("Of those, with their picture"),
      image_support: { type: "boolean" },
      skipped: counts(AI_SKIPS, "Files that are left out, by reason"),
      more: { type: "boolean", description: "More files match than one job takes" },
      estimate: {
        type: "object",
        properties: {
          expected_usd: usd("null: the price is not known"),
          highest_usd: usd("The most it can cost. null: not known, so it cannot be started"),
          rate: {
            type: ["object", "null"],
            description: "Price list behind it",
            properties: {
              id: { type: "string" },
              source: { type: "string" },
              checked: { type: "string" },
            },
          },
          problem: nullable("string"),
        },
      },
      month,
      can_start: { type: "boolean" },
      blocked_by: { type: "array", items: { type: "string", enum: [...AI_BLOCKERS] } },
      sample: {
        type: ["object", "null"],
        description: "Exactly what is sent for the first file",
        properties: {
          id: { type: "string" },
          version: { type: "integer" },
          name: { type: "string" },
          text: { type: "string" },
          image: { type: "boolean" },
        },
      },
    },
  },
  LibraryAiJob: { type: "object", properties: jobFields },
  LibraryAiJobDetails: {
    type: "object",
    properties: {
      ...jobFields,
      items: {
        type: "array",
        description: "Files that are not done, those with a problem first",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            ref: { type: "string" },
            version: { type: "integer" },
            name: nullable("string"),
            state: { type: "string", enum: [...AI_ITEM_STATES] },
            error: nullable("string"),
          },
        },
      },
    },
  },
};
