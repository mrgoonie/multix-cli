/** OpenAPI for how library files were made: runs, versions, comparison, reruns and reuse. */

import { MEDIA_KINDS } from "../library/library-types.js";
import { DEFAULT_LINEAGE_DEPTH, MAX_LINEAGE_DEPTH, MAX_USES } from "../library/lineage-reader.js";
import { REUSE_MISSES } from "../library/lineage-types.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import {
  ASSET_ID,
  NOT_FOUND,
  UNAVAILABLE,
  VERSION,
  error,
  nullable,
  param,
} from "./openapi-library-parts.js";
import { REFERENCE_ERRORS } from "./openapi-library-references.js";

const FILE_REF = "File id, `multix://media/med_…`, one version of it (`@2`) or `@project/alias`";
const VERSION_NOT_FOUND: Json = {
  "404": error("`not_found`: no such file. `version_not_found`: the file has no such version"),
};
const file: Json = {
  type: ["object", "null"],
  description: "null: not in the library (any more)",
  properties: {
    asset_id: { type: "string" },
    version: { type: "integer" },
    ref: { type: "string", description: "`multix://media/med_…@2`: names this version for good" },
    name: { type: "string" },
    kind: { type: "string", enum: [...MEDIA_KINDS] },
    current: { type: "boolean", description: "The version the file shows now" },
  },
};
const values = (description: string): Json => ({ type: ["object", "null"], description });

/** Fields that reuse a result or repeat a request, in runs and reruns alike. */
export const REPEAT_FIELDS: Json = {
  reuse: {
    type: "boolean",
    default: false,
    description:
      "Hand out the stored result of an earlier run when command, provider, model, every setting, arguments and the content of all inputs are the same and its files are still in the bucket. Nothing is sent to the provider then and nothing new is paid. Without it every request makes its own result. Needs the `library:read` scope",
  },
  idempotency_key: {
    type: "string",
    pattern: "^[!-~]{1,200}$",
    description:
      "Repeats of a request with the same key answer with the job the first one started (`replayed`), whatever became of it, for at least 7 days. Another request with the key is refused. May be sent as the `Idempotency-Key` header instead. It does not look for equal results of other requests; that is `reuse`",
  },
};

/** What the answer to a run says about them. */
export const REPEAT_ANSWERS: Json = {
  replayed: {
    type: "boolean",
    const: true,
    description: "This is the job an earlier request with the same idempotency key started",
  },
  reuse: {
    type: "object",
    description: "Present when `reuse` was asked for",
    required: ["hit", "reason"],
    properties: {
      hit: {
        type: "boolean",
        description: "True: no job was started; `job_id` is the earlier run",
      },
      reason: { type: "string", enum: ["same_request", ...REUSE_MISSES] },
      run_id: { type: "string", description: "Record of this request in the library" },
      from_run_id: { type: "string" },
      new_cost_usd: { type: "number", const: 0 },
      original_cost_usd: {
        ...nullable("number"),
        description: "Paid once, for the earlier run. null: unknown",
      },
      original_cost_estimated: nullable("boolean"),
    },
  },
};

export const RUN_CONFLICTS: Json = {
  "409": error(
    `${(REFERENCE_ERRORS["409"] as { description: string }).description}. \`idempotency_conflict\`: the idempotency key was used for another request`,
  ),
};

const RERUN_BODY: Json = {
  type: "object",
  properties: {
    version: { type: "integer", minimum: 1, description: "Repeat the run of this version" },
    options: {
      type: "object",
      description: "Options to change, by long name; null leaves one out",
      additionalProperties: true,
    },
    args: { type: "array", maxItems: 20, items: { type: "string" }, description: "Replaces all" },
    inputs: {
      type: "object",
      description: "Files to use instead, by input: references or https URLs; null leaves one out",
      additionalProperties: true,
    },
    project: { type: "string", description: "Label for usage reports and budgets" },
    max_cost_usd: { type: "number", minimum: 0 },
    cost_policy: { type: "string", enum: ["strict", "estimate"] },
    wait_seconds: { type: "integer", minimum: 0 },
    ...REPEAT_FIELDS,
  },
};

export const LINEAGE_PATHS: Record<string, Json> = {
  "/library/assets/{id}/versions": {
    get: {
      summary: "List the versions of a file",
      description:
        "Newest first. A version never changes; `PATCH /library/assets/{id}` with `version` makes another one the current one.",
      operationId: "listLibraryAssetVersions",
      parameters: [ASSET_ID],
      responses: {
        ...ok("Versions", {
          type: "object",
          required: ["id", "current_version", "versions"],
          properties: {
            id: { type: "string" },
            current_version: { type: "integer" },
            versions: { type: "array", items: ref("LibraryAsset") },
          },
        }),
        ...ERRORS,
        ...NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/assets/{id}/lineage": {
    get: {
      summary: "Trace how a file was made and used",
      description:
        "Runs with a negative `distance` led to the file, those with a positive one went on with it. An input used by several of them has the same file id in each.",
      operationId: "getLibraryAssetLineage",
      parameters: [
        ASSET_ID,
        VERSION,
        param(
          "depth",
          {
            type: "integer",
            minimum: 1,
            maximum: MAX_LINEAGE_DEPTH,
            default: DEFAULT_LINEAGE_DEPTH,
          },
          "Runs to follow in each direction",
        ),
      ],
      responses: {
        ...ok("Runs around the file", {
          type: "object",
          required: ["file", "runs", "truncated"],
          properties: {
            file: ref("LibraryAsset"),
            runs: {
              type: "array",
              items: {
                allOf: [
                  ref("LibraryRun"),
                  {
                    type: "object",
                    properties: {
                      distance: { type: "integer", description: "-1 made the file, 1 read it" },
                    },
                  },
                ],
              },
            },
            truncated: { type: "boolean", description: "There are more runs than shown" },
          },
        }),
        ...ERRORS,
        ...VERSION_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/assets/{id}/uses": {
    get: {
      summary: "List the runs that read a file",
      operationId: "listLibraryAssetUses",
      parameters: [
        ASSET_ID,
        param("version", { type: "integer", minimum: 1 }, "Only runs that read this version"),
        param("limit", { type: "integer", minimum: 1, maximum: MAX_USES, default: 50 }, "Runs"),
      ],
      responses: {
        ...ok("Newest first", {
          type: "object",
          required: ["id", "version", "last_used_at", "runs", "limited"],
          properties: {
            id: { type: "string" },
            version: nullable("integer"),
            last_used_at: { ...nullable("string"), format: "date-time" },
            runs: { type: "array", items: ref("LibraryRun") },
            limited: { type: "boolean", description: "There may be more" },
          },
        }),
        ...ERRORS,
        ...VERSION_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/assets/{id}/rerun-preview": {
    post: {
      summary: "Show what making a file again would send and cost",
      description:
        "Starts nothing. Whatever cannot be repeated as it was is a problem: parameters nobody recorded, values that were not kept, inputs that are gone, a retired model. Blocking ones are never filled in: pass the value to use in `options`, `args` or `inputs`.",
      operationId: "previewLibraryRerun",
      parameters: [ASSET_ID],
      requestBody: jsonBody(RERUN_BODY, { options: { seed: 8 } }),
      responses: {
        ...ok("Preview", ref("LibraryRerunPreview")),
        ...ERRORS,
        ...BODY_ERRORS,
        ...VERSION_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/assets/{id}/rerun": {
    post: {
      summary: "Make a file again",
      description:
        "Runs the same request with your changes, like POST /jobs, with its price checks and budgets. The output in the same place and of the same type becomes a new version of the file. Needs the `jobs`, `library:read` and `library:write` scopes.",
      operationId: "rerunLibraryAsset",
      parameters: [ASSET_ID],
      requestBody: jsonBody(RERUN_BODY, { options: { seed: 8 }, max_cost_usd: 0.1 }),
      responses: {
        ...ok("Job ended", ref("Job")),
        ...ok("Job still running", ref("Job"), "202"),
        ...ERRORS,
        ...BODY_ERRORS,
        ...REFERENCE_ERRORS,
        ...VERSION_NOT_FOUND,
        "409": error(
          "`rerun_blocked`: a problem of the preview is not settled; nothing was started. `idempotency_conflict`: the idempotency key was used for another request. `storage_not_configured`, `storage_disconnected`: a bucket is not connected",
        ),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/compare": {
    get: {
      summary: "Compare two files or versions",
      operationId: "compareLibraryAssets",
      parameters: [
        { ...param("a", { type: "string", maxLength: 512 }, FILE_REF), required: true },
        { ...param("b", { type: "string", maxLength: 512 }, FILE_REF), required: true },
      ],
      responses: {
        ...ok("Both sides and what differs", ref("LibraryComparison")),
        ...ERRORS,
        ...VERSION_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/runs/{id}": {
    get: {
      summary: "Read how one run made its files",
      operationId: "getLibraryRun",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string", maxLength: 128 },
          description: "`origin.run_id` of a file, or a job id",
        },
      ],
      responses: {
        ...ok("Run", ref("LibraryRun")),
        ...ERRORS,
        "404": error("`run_not_found`: no such run in this account's library"),
        ...UNAVAILABLE,
      },
    },
  },
};

const side: Json = {
  type: "object",
  properties: {
    asset: ref("LibraryAsset"),
    run: { anyOf: [ref("LibraryRun"), { type: "null" }] },
  },
};

export const LINEAGE_SCHEMAS: Record<string, Json> = {
  LibraryRun: {
    type: "object",
    description:
      "What a run was asked for, read and made. Keys, signed links and overlong text are cut out and named in `redacted`; what nobody recorded is null",
    required: ["id", "parameters_known", "inputs", "outputs"],
    properties: {
      id: { type: "string", description: "Job id; `cli_…` for a run of the CLI on a computer" },
      command: nullable("string"),
      provider: nullable("string"),
      model: nullable("string"),
      status: { ...nullable("string"), description: "null: still running, or not reported" },
      created_at: { type: "string", format: "date-time" },
      finished_at: { ...nullable("string"), format: "date-time" },
      project: nullable("string"),
      workflow: {
        type: ["object", "null"],
        properties: { run_id: { type: "string" }, step: nullable("string") },
      },
      prompt: { description: "null: none, or unknown when `parameters_known` is false" },
      negative_prompt: {},
      seed: {},
      parameters_known: {
        type: "boolean",
        description:
          "False: the run is older than these records, or ran on a computer; its parameters are unknown",
      },
      args: { type: ["array", "null"], items: { type: "string" } },
      options: values("As asked for"),
      applied: values("Defaults and server caps that applied without being asked for"),
      redacted: { type: "array", items: { type: "string" }, description: "Such as `inputs.ref`" },
      cli_version: nullable("string"),
      receipt_ids: {
        type: "array",
        items: { type: "string" },
        description: "Ids the provider gave the run",
      },
      cost_usd: { ...nullable("number"), description: "null: unknown, not free" },
      cost_estimated: nullable("boolean"),
      rerun_of: { ...nullable("string"), description: "Id of the run it repeated" },
      reused_from: {
        ...nullable("string"),
        description: "Id of the run whose result was handed out instead of starting this one",
      },
      reuse: { type: ["string", "null"], enum: ["hit", ...REUSE_MISSES, null] },
      inputs: {
        type: "array",
        items: {
          type: "object",
          properties: {
            position: { type: "integer" },
            input: { type: "string", description: "Option or positional" },
            file,
            source: {
              type: ["object", "null"],
              description: "An output of another run that is not in the library",
              properties: { run_id: { type: "string" }, name: { type: "string" } },
            },
            url: { ...nullable("string"), description: "An address outside the library" },
          },
        },
      },
      outputs: {
        type: "array",
        items: {
          type: "object",
          properties: {
            position: { type: "integer" },
            name: { type: "string" },
            state: { ...nullable("string"), description: "`stored`, or why it is not" },
            file,
          },
        },
      },
    },
  },
  LibraryRerunPreview: {
    type: "object",
    required: ["file", "run", "request", "problems", "ready", "estimate"],
    properties: {
      file: {
        type: "object",
        properties: {
          id: { type: "string" },
          ref: { type: "string" },
          name: { type: "string" },
          version: { type: "integer" },
        },
      },
      run: { anyOf: [ref("LibraryRun"), { type: "null" }] },
      request: values("What would be sent, as for POST /jobs; null when the command cannot run"),
      problems: {
        type: "array",
        items: {
          type: "object",
          required: ["code", "message", "blocking"],
          properties: {
            code: {
              type: "string",
              enum: [
                "origin_unknown",
                "parameters_unknown",
                "parameter_redacted",
                "input_unavailable",
                "command_unavailable",
                "key_missing",
                "model_unknown",
                "model_retired",
                "budget_required",
                "request_refused",
                "model_deprecated",
                "settings_unknown",
                "setting_kept",
                "setting_added",
              ],
            },
            field: { type: "string", description: "Such as `options.model`" },
            message: { type: "string" },
            blocking: {
              type: "boolean",
              description: "The rerun does not start until it is settled",
            },
          },
        },
      },
      ready: { type: "boolean" },
      estimate: { description: "As for a run with a price estimate; null: not worked out" },
      budget: { type: "object", description: "Whether the price fits `max_cost_usd`" },
    },
  },
  LibraryComparison: {
    type: "object",
    required: ["a", "b", "same_content", "differences"],
    properties: {
      a: side,
      b: side,
      same_content: { ...nullable("boolean"), description: "null: a checksum is missing" },
      differences: {
        type: "array",
        items: {
          type: "object",
          properties: {
            field: { type: "string", description: "Such as `options.seed`" },
            a: { description: "null: not set or unknown" },
            b: { description: "null: not set or unknown" },
          },
        },
      },
    },
  },
};
