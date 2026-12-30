/** OpenAPI for what videos show second by second. */

import { ISSUE_TYPES, VERDICTS } from "../../../src/video-analysis/analysis-document.js";
import { MAX_SEGMENT_PAGE } from "../library/library-analyses.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import {
  ASSET_ID,
  NOT_FOUND,
  UNAVAILABLE,
  VERSION,
  filterText,
  nullable,
  param,
} from "./openapi-library-parts.js";

const verdict: Json = {
  type: "string",
  enum: [...VERDICTS],
  description: "pass: use as is; minor: usable after a trim or with a small flaw; fail: do not use",
};

const segment: Json = {
  start_s: { type: "number", minimum: 0 },
  end_s: { type: "number", minimum: 0 },
  description: { type: "string" },
  tags: { type: "array", items: { type: "string" } },
  verdict,
  issues: {
    type: "array",
    items: {
      type: "object",
      required: ["type", "note"],
      properties: {
        type: { type: "string", enum: [...ISSUE_TYPES] },
        at_s: nullable("number"),
        note: { type: "string" },
      },
    },
  },
};

export const ANALYSIS_SCHEMAS: Record<string, Json> = {
  VideoQaRun: {
    type: "object",
    required: [
      "format",
      "key",
      "sha256",
      "model",
      "preset",
      "rubric_version",
      "created_at",
      "duration_s",
      "fps",
      "adaptive",
      "ranges",
      "usage",
    ],
    properties: {
      format: { const: "multix.qa/v1" },
      model: { const: "gemini-decision-2" },
      key: { type: "string", pattern: "^[a-f0-9]{64}$" },
      sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
      preset: { type: "string" },
      rubric_version: { type: "string" },
      created_at: { type: "string", format: "date-time" },
      duration_s: { type: "number" },
      fps: { type: "number" },
      adaptive: { type: "boolean" },
      refinement_error: { enum: ["sampling", "request_size", "provider"] },
      action: { type: "string" },
      ranges: {
        type: "array",
        minItems: 1,
        maxItems: 128,
        items: {
          type: "object",
          required: ["start_s", "end_s", "score", "decision", "scores", "defects"],
          properties: {
            start_s: { type: "number" },
            end_s: { type: "number" },
            score: { type: "number", minimum: 0, maximum: 10 },
            decision: { enum: ["keep", "trim", "reject", "review"] },
            scores: { type: "object" },
            defects: { type: "array", items: { type: "object" } },
            verified: { type: "boolean" },
            sample_times_s: { type: "array", items: { type: "number" } },
          },
        },
      },
      usage: {
        type: "object",
        required: ["requests", "input_tokens", "output_tokens", "cost_usd"],
      },
    },
  },
  VideoAnalysis: {
    type: "object",
    required: ["segments", "analyzer"],
    properties: {
      format: { type: "string", const: "multix.video-analysis/v1" },
      summary: { type: "string" },
      segments: {
        type: "array",
        minItems: 1,
        maxItems: 300,
        items: {
          type: "object",
          required: ["start_s", "end_s", "verdict"],
          properties: segment,
        },
      },
      generation: {
        type: "object",
        description: "How the video was made; signed link queries are removed",
        properties: {
          provider: nullable("string"),
          model: nullable("string"),
          prompt: nullable("string"),
          params: { type: "object", additionalProperties: true },
          job_id: nullable("string"),
        },
      },
      analyzer: {
        type: "object",
        required: ["model"],
        properties: {
          model: { type: "string" },
          fps: nullable("number"),
          analyzed_at: { type: "string", format: "date-time" },
          input_tokens: nullable("integer"),
          output_tokens: nullable("integer"),
        },
      },
    },
  },
};

export const ANALYSIS_PATHS: Record<string, Json> = {
  "/library/assets/{id}/qa": {
    get: {
      summary: "Read independent QA history for one video version",
      operationId: "getVideoQaHistory",
      parameters: [
        ASSET_ID,
        VERSION,
        param("key", filterText, "Run key"),
        param("limit", { type: "integer", minimum: 1, maximum: 20 }, "Runs"),
        param(
          "detail",
          { enum: ["compact", "standard", "full"] },
          "Use full to retrieve the complete VideoQaRun",
        ),
      ],
      responses: {
        ...ok("Version and runs", { type: "object" }),
        ...ERRORS,
        ...NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
    put: {
      summary: "Save a complete, versioned QA report",
      operationId: "saveVideoQa",
      parameters: [ASSET_ID, VERSION],
      requestBody: {
        required: true,
        content: { "application/json": { schema: ref("VideoQaRun") } },
      },
      responses: {
        ...ok("Video id, version and key", { type: "object" }),
        ...ERRORS,
        ...NOT_FOUND,
        ...UNAVAILABLE,
        ...BODY_ERRORS,
      },
    },
  },
  "/library/video-qa": {
    get: {
      summary: "Rank, salvage or find observed actions in scored footage",
      operationId: "selectVideoQa",
      parameters: [
        param("op", { enum: ["rank", "salvage", "search"] }, "Selection operation"),
        ...["id", "action", "preset", "project", "key", "cursor"].map((key) =>
          param(key, filterText, key),
        ),
        VERSION,
        ...["top", "limit", "handle_frames"].map((key) =>
          param(key, { type: "integer", minimum: 0 }, key),
        ),
        param("min_seconds", { type: "number", minimum: 0 }, "Minimum continuous usable time"),
        param("planner", { type: "boolean" }, "Include planner takes"),
      ],
      responses: {
        ...ok("Usable spans and next cursor", { type: "object" }),
        ...ERRORS,
        ...NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/assets/{id}/analysis": {
    get: {
      summary: "Read what a video shows second by second",
      operationId: "getLibraryAssetAnalysis",
      parameters: [ASSET_ID, VERSION],
      responses: {
        ...ok("The analysis, with `id`, `version`, `ref` and `name`", ref("VideoAnalysis")),
        ...ERRORS,
        ...NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
    put: {
      summary: "Keep the analysis of a video",
      description:
        "Replaces what that version had. `multix video analyze --save` sends it. Needs the `library:write` scope.",
      operationId: "saveLibraryAssetAnalysis",
      parameters: [ASSET_ID, VERSION],
      requestBody: jsonBody(ref("VideoAnalysis"), {
        summary: "Two shots",
        segments: [
          {
            start_s: 0,
            end_s: 2.5,
            description: "A door bolt slams home",
            tags: ["door", "close-up"],
            verdict: "pass",
            issues: [],
          },
        ],
        generation: { provider: "kling", model: "kling-video", prompt: "A door locks" },
        analyzer: { model: "gemini-helium", fps: 12 },
      }),
      responses: {
        ...ok("Saved", {
          type: "object",
          required: ["id", "version", "segments"],
          properties: {
            id: { type: "string" },
            version: { type: "integer" },
            segments: { type: "integer" },
          },
        }),
        ...BODY_ERRORS,
        ...ERRORS,
        ...NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/segments": {
    get: {
      summary: "Search time ranges of analyzed videos",
      description:
        "Ranges of current versions of videos that are not in the trash, newest analysis first. Every word of `q` has to be in what the range shows, its issues, the file name or the prompt; accents do not matter.",
      operationId: "searchLibrarySegments",
      parameters: [
        param("q", { type: "string", maxLength: 200 }, "Words to find"),
        param("verdict", { type: "string" }, "Verdicts, separated by commas: pass, minor, fail"),
        param("min_seconds", { type: "number", minimum: 0 }, "Ranges at least this long"),
        param("provider", filterText, "Provider that made the video"),
        param("model", filterText, "Model that made the video"),
        param("project", filterText, "Project id or name"),
        param("id", filterText, "Only ranges of this file"),
        param("limit", { type: "integer", minimum: 1, maximum: MAX_SEGMENT_PAGE }, "Ranges"),
        param("cursor", { type: "string" }, "`next_cursor` of the previous page"),
      ],
      responses: {
        ...ok("Ranges", {
          type: "object",
          required: ["segments", "next_cursor"],
          properties: {
            segments: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  asset_id: { type: "string" },
                  version: { type: "integer" },
                  ref: { type: "string" },
                  name: { type: "string" },
                  project: nullable("string"),
                  provider: nullable("string"),
                  model: nullable("string"),
                  position: { type: "integer" },
                  ...segment,
                },
              },
            },
            next_cursor: nullable("string"),
          },
        }),
        ...ERRORS,
        ...UNAVAILABLE,
      },
    },
  },
};
