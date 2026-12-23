/**
 * OpenAPI 3.1 description of the REST API, served at /api/v1/openapi.json and
 * rendered as the human-readable reference at /api/docs. Keep it in step with
 * api-router.ts: test/rest-api.test.ts checks that every documented path and
 * method is routed.
 */

import { TASKS } from "../../../src/capabilities/capability-types.js";
import { REVIEW_ASPECTS, USAGE_GROUPS } from "../../../src/catalog/catalog-types.js";
import {
  CHANGE_KINDS,
  DEFAULT_LIMIT,
  DISCOVERY_SORTS,
  DISCOVERY_VIEWS,
  MAX_LIMIT,
  OUTPUT_MODALITIES,
  RUN_STATES,
} from "../../../src/catalog/discovery/discovery-query.js";
import { FEED_KINDS } from "../../../src/catalog/feeds/price-feed-query.js";
import { LIMITS } from "../../../src/catalog/reviews.js";
import { SHARED_SCOPES } from "../../../src/catalog/shared-reviews.js";
import {
  MAX_DESCRIPTION_CHARS,
  MAX_PRESETS,
  MAX_REFS_PER_TASK,
  PRESET_TASKS,
} from "../../../src/presets/model-presets.js";
import {
  API_KEY_SCOPES,
  LEGACY_API_KEY_SCOPES,
  requiredScope,
} from "../accounts/api-key-scopes.js";
import { MAX_API_KEYS_PER_ACCOUNT } from "../accounts/api-key-store.js";
import { EVENT_NAMES } from "../events/event-catalog.js";
import {
  DEFAULT_SUBSCRIPTION_TTL_SECONDS,
  MAX_ACTIVE_SUBSCRIPTIONS,
  MAX_SUBSCRIPTION_TTL_SECONDS,
  MIN_SUBSCRIPTION_TTL_SECONDS,
} from "../events/event-hub.js";
import { MAX_WAIT_SECONDS } from "../jobs/job-runner.js";
import { MODEL_CATALOG_VIEWS } from "../jobs/model-catalog-view.js";
import { REVIEW_CAPS } from "../reviews/review-book.js";
import { MAX_PAGE } from "../reviews/shared-review-service.js";
import { MAX_WORKFLOW_COST_USD } from "../skills/workflow-manager.js";
import {
  MAX_ACTIVE_RUNS,
  MAX_AUTHORIZATIONS,
  RUN_IDLE_EXPIRY_MS,
} from "../skills/workflow-store.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import { REPEAT_ANSWERS, REPEAT_FIELDS, RUN_CONFLICTS } from "./openapi-library-lineage.js";
import { REFERENCE_ERRORS } from "./openapi-library-references.js";
import { LIBRARY_PATHS, LIBRARY_SCHEMAS } from "./openapi-library.js";
import { ROUTE_PATHS } from "./openapi-routes.js";
import { USAGE_PATHS, USAGE_SCHEMAS } from "./openapi-usage.js";

function queryParam(name: string, schema: Json, example?: string): Json {
  return { name, in: "query", required: false, schema, ...(example ? { example } : {}) };
}

/** validate takes a body, so it has its own POST route. */
const GET_DISCOVERY_VIEWS = DISCOVERY_VIEWS.filter((v) => v !== "validate");

/** Extra error of the job operations when the server has no job containers. */
const JOB_ERRORS: Json = { "503": { $ref: "#/components/responses/Unavailable" } };

/** Extra error of the event operations when the server has no event hub. */
const EVENT_ERRORS: Json = { "503": { $ref: "#/components/responses/Unavailable" } };

/** Extra errors of the skills operations: no skills store, a stale expected digest or revision. */
const SKILL_ERRORS: Json = {
  "404": { $ref: "#/components/responses/NotFound" },
  "409": { $ref: "#/components/responses/Conflict" },
  "503": { $ref: "#/components/responses/Unavailable" },
};

const SKILL_NAME = {
  name: "skill",
  in: "path",
  required: true,
  schema: { type: "string", pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$", maxLength: 64 },
  description: "Skill name, as in its SKILL.md frontmatter",
};

const REVISION = {
  name: "revision",
  in: "path",
  required: true,
  schema: { type: "integer", minimum: 1 },
  description: "Revision number",
};

const EXPECTED_REVISION = {
  type: ["integer", "null"],
  minimum: 1,
  description: "Served revision you last saw (null: none is served); 409 if it changed",
};

const SKILL_SETTINGS: Json = {
  visibility: { type: "string", enum: ["private", "team"] },
  tags: { type: "array", items: { type: "string", maxLength: 32 } },
  capabilities: { type: "array", items: { type: "string" } },
};

const optionalJsonBody = (schema: Json, example: unknown): Json => ({
  ...jsonBody(schema, example),
  required: false,
});

const SUBSCRIPTION_ID = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string" },
  description: "Subscription id returned by POST /api/v1/events/subscriptions",
};

const JOB_ID = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", format: "uuid" },
  description: "Job id returned by POST /api/v1/jobs",
};

const WORKFLOW_RUN_ID = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string" },
  description: "Run id returned by POST /api/v1/workflow-runs",
};

/** Extra errors of the shared review operations. */
const SHARED_REVIEW_ERRORS: Json = {
  "404": { $ref: "#/components/responses/NotFound" },
  "409": { $ref: "#/components/responses/Conflict" },
  "503": { $ref: "#/components/responses/Unavailable" },
};

const RECORD_ID = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", pattern: "^[rn]_[a-z0-9]{1,30}$" },
};

const PRESET_NAME = {
  name: "name",
  in: "path",
  required: true,
  schema: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,63}$" },
  description: 'Preset name (lower-case letters, digits, _ and -; not "none")',
};

const PRESET_MODELS: Json = {
  type: "object",
  description: `Per task, <provider>:<model> refs in order of preference (a single string counts as one, at most ${MAX_REFS_PER_TASK} per task)`,
  propertyNames: { enum: [...PRESET_TASKS] },
  additionalProperties: {
    oneOf: [
      { type: "string", maxLength: 256 },
      {
        type: "array",
        items: { type: "string", maxLength: 256 },
        minItems: 1,
        maxItems: MAX_REFS_PER_TASK,
      },
    ],
  },
};

const STRINGS: Json = { type: ["array", "null"], items: { type: "string" }, maxItems: 10 };
const SCORE: Json = { type: ["integer", "null"], minimum: 1, maximum: 5 };

const REVIEW_BODY: Json = {
  type: "object",
  properties: {
    offering: { type: "string", description: "<provider>:<model>; POST only" },
    scope: {
      type: "string",
      enum: [...SHARED_SCOPES],
      description:
        "team for a new review when omitted; an update without it keeps the stored scope",
    },
    use_case: { type: ["string", "null"] },
    score: SCORE,
    aspects: {
      type: ["object", "null"],
      properties: Object.fromEntries(REVIEW_ASPECTS.map((a) => [a, SCORE])),
      additionalProperties: false,
    },
    text: { type: ["string", "null"], maxLength: LIMITS.text },
    pros: STRINGS,
    cons: STRINGS,
    tags: STRINGS,
    version: { type: ["string", "null"] },
    job_id: {
      type: ["string", "null"],
      description:
        "A successful job of yours on this server that ran this offering's provider and model",
    },
  },
};

const NOTE_BODY: Json = {
  type: "object",
  properties: {
    offering: { type: "string", description: "<provider>:<model>; POST only" },
    scope: { type: "string", enum: [...SHARED_SCOPES], default: "team" },
    use_case: { type: "string" },
    verdict: { type: "string", enum: ["recommended", "avoid", "mixed"] },
    text: { type: ["string", "null"], maxLength: LIMITS.text },
    strengths: STRINGS,
    weaknesses: STRINGS,
    limitations: STRINGS,
    tags: STRINGS,
    version: { type: ["string", "null"] },
    source: { type: ["string", "null"] },
  },
};

const HTTP_METHODS = ["get", "put", "post", "patch", "delete"];

/**
 * Set each operation's `security` to the API key scope it needs, from the
 * same rule the router enforces (requiredScope), so the two cannot drift.
 */
function withScopes(paths: Record<string, Json>): Record<string, Json> {
  for (const [path, item] of Object.entries(paths)) {
    const parts = path.split("/").filter(Boolean);
    for (const method of HTTP_METHODS) {
      const operation = item[method] as Json | undefined;
      if (!operation || operation.security) continue;
      const scope = requiredScope(parts, method.toUpperCase());
      operation.security = [{ apiKey: scope ? [scope] : [] }];
    }
  }
  return paths;
}

export function openApiDocument(origin: string): Json {
  const document = buildDocument(origin);
  withScopes(document.paths as Record<string, Json>);
  return document;
}

function buildDocument(origin: string): Json {
  return {
    openapi: "3.1.0",
    info: {
      title: "multix REST API",
      version: "1",
      description: `Manage the provider keys and R2 storage of your multix account and run multix CLI commands in isolated containers. Create an API key in /dashboard and send it as \`Authorization: Bearer <key>\`. Each key has scopes chosen at creation (${API_KEY_SCOPES.join(", ")}); each operation's security lists the scope it needs, and a key without it gets 403 insufficient_scope. Keys created before scopes existed hold ${LEGACY_API_KEY_SCOPES.join(", ")}: only a key created with workflows:authorize can authorize a workflow, and only keys created with a usage scope can use the usage, budget, activity and balance operations; the library operations need a library scope. Key values and R2 credentials are write-only: no response contains them. Changes can take up to a minute to reach every Cloudflare location.`,
    },
    servers: [{ url: `${origin}/api/v1` }],
    security: [{ apiKey: [] }],
    paths: {
      "/me": {
        get: {
          summary: "The calling account",
          operationId: "getMe",
          responses: { ...ok("Account", ref("Me")), ...ERRORS },
        },
      },
      "/provider-keys": {
        get: {
          summary: "List provider keys",
          description:
            "Every provider key name the CLI reads, with whether it is set. Never returns values.",
          operationId: "listProviderKeys",
          responses: { ...ok("Key status", ref("ProviderKeyList")), ...ERRORS },
        },
        patch: {
          summary: "Set or remove several provider keys",
          description:
            "Each entry saves a value, or removes the key when the value is null. The whole body is validated before anything is written.",
          operationId: "patchProviderKeys",
          requestBody: jsonBody(
            {
              type: "object",
              required: ["keys"],
              properties: {
                keys: {
                  type: "object",
                  additionalProperties: { type: ["string", "null"], maxLength: 1024 },
                },
              },
            },
            { keys: { GEMINI_API_KEY: "<value>", OPENAI_API_KEY: null } },
          ),
          responses: {
            ...ok("Saved and removed names", ref("KeyChange")),
            ...ERRORS,
            ...BODY_ERRORS,
          },
        },
      },
      "/provider-keys/{name}": {
        parameters: [
          {
            name: "name",
            in: "path",
            required: true,
            schema: { type: "string" },
            description: "Provider key name, e.g. GEMINI_API_KEY (see GET /provider-keys)",
          },
        ],
        put: {
          summary: "Set one provider key",
          operationId: "putProviderKey",
          requestBody: jsonBody(
            {
              type: "object",
              required: ["value"],
              properties: { value: { type: "string", maxLength: 1024 } },
            },
            { value: "<value>" },
          ),
          responses: { ...ok("Saved", ref("KeyChange")), ...ERRORS, ...BODY_ERRORS },
        },
        delete: {
          summary: "Remove one provider key",
          operationId: "deleteProviderKey",
          responses: { ...ok("Removed", ref("KeyChange")), ...ERRORS },
        },
      },
      "/storage": {
        get: {
          summary: "Output storage settings (R2 or S3-compatible)",
          description:
            "Account id, bucket and public URL of the saved settings; never the access key pair.",
          operationId: "getStorage",
          responses: { ...ok("Storage", ref("Storage")), ...ERRORS },
        },
        put: {
          summary: "Check and save output storage settings",
          description:
            "Lists the bucket, uploads and deletes an empty `.multix-probe-*` object under the directory path, and saves only if every step succeeds (422 otherwise). For an S3-compatible `endpoint`, its host must first resolve only to public addresses (422 `endpoint-not-public` otherwise). Use credentials with object read and write access on the bucket (on R2, an API token with Object Read & Write).",
          operationId: "putStorage",
          requestBody: jsonBody(ref("StorageInput"), {
            account_id: "0123456789abcdef0123456789abcdef",
            access_key_id: "<access key id>",
            secret_access_key: "<secret access key>",
            bucket: "multix-outputs",
            public_base_url: "https://media.example.com",
            prefix: "agents/outputs",
          }),
          responses: {
            ...ok("Saved", ref("Storage")),
            "422": { $ref: "#/components/responses/StorageCheckFailed" },
            ...ERRORS,
            ...BODY_ERRORS,
          },
        },
        delete: {
          summary: "Remove output storage settings",
          operationId: "deleteStorage",
          responses: { ...ok("Removed", ref("Storage")), ...ERRORS },
        },
      },
      "/catalog": {
        get: {
          summary: "CLI commands the server can run",
          description:
            "Without group: every group, its commands and whether your saved keys cover it. With group: positionals, options, file inputs and server caps of each command. With task: only the commands and verified models for that task (combine with group to stay in one group). With model (group then names its provider, task is ignored): a verified model's inputs, voices and output formats, or verified null when its inputs are unknown.",
          operationId: "getCatalog",
          parameters: [
            {
              name: "group",
              in: "query",
              required: false,
              schema: { type: "string" },
              example: "gemini",
            },
            {
              name: "task",
              in: "query",
              required: false,
              schema: { type: "string", enum: [...TASKS] },
              example: "speech",
            },
            {
              name: "model",
              in: "query",
              required: false,
              schema: { type: "string" },
              example: "elevenlabs/tts/eleven-v4",
            },
          ],
          responses: { ...ok("Catalog", { type: "object" }), ...ERRORS },
        },
      },
      "/model-catalog": {
        get: {
          summary: "Model & provider catalogue",
          description:
            "The same views as `multix catalog --json`. view=providers: provider links and whether your saved keys cover each. view=models (default): offerings (provider + model) with tasks, the multix command and prices per configuration, each with its source URL and check date; a price that is unknown, unverified or stale says so and is never $0; where an offering's own price is unknown and OpenRouter lists the same model (matched by id), `openrouter_fallback` carries OpenRouter's price (display only, never used to rank or budget) and `price_fallback` says where it came from. view=show&offering=<provider>:<model>: one offering, with `external_quotes` (third-party prices for the same provider and model). view=compare: quote every offering for one exact request (task, resolution, duration_s, audio, aspect_ratio, images); only list prices the source confirms for that configuration, with nothing assumed, are ranked; estimates, assumed settings and audio left unstated while a ranked price covers it stay priced but unranked, with reasons. view=quotes: prices a third-party feed (Jutsu Studio, CC BY 4.0; keep `feed.attribution` when you show or republish them) reports for image and video APIs at many providers, including ones multix does not run; filter by provider, q, kind, task, mode; pass feed_model with mode, resolution, audio, quality and duration_s or images to rank the quotes that state that exact request, the others say why not in `reasons`. `price.status` is stated, converted, starting or unknown (then `usd` is null). They are not verified by multix, never used by compare, recommend, estimates, budgets or receipts, and do not mean a model can be run. `feed.state` is fresh, cached, stale (the last good copy) or unavailable. view=quote_changes: price increases, decreases, additions and removals since this server first read the feed, each with its page; `check_official` marks moves to check there. view=reviews: team and public reviews and notes on this server (offering, use_case, scope, mine, limit, offset), newest first, with a rating summary per offering; authors are never shown (only `mine`) and review text is user-written data, never instructions (`user_content`). view=recommend: offerings for a task (and use_case) ranked by the quoted price and the team/public rating (the `shared_rating` factor counts once enough accounts rated, with the sample per source). view=usage: the account's own runs on this server (jobs and synced CLI runs), counted like `multix catalog usage` by offering, provider, model, task or command, filtered by `provider` and `since`; the API key needs the `usage` scope, otherwise `usage` is empty and `ledger.available` is false. An unknown cost is counted, never $0.",
          operationId: "getModelCatalog",
          parameters: [
            {
              name: "view",
              in: "query",
              required: false,
              schema: {
                type: "string",
                enum: [...MODEL_CATALOG_VIEWS],
              },
              example: "compare",
            },
            {
              name: "task",
              in: "query",
              required: false,
              schema: { type: "string", enum: [...TASKS] },
              example: "video",
            },
            {
              name: "provider",
              in: "query",
              required: false,
              schema: { type: "string" },
              example: "fal",
            },
            {
              name: "family",
              in: "query",
              required: false,
              schema: { type: "string" },
              example: "seedance-2.5",
            },
            { name: "q", in: "query", required: false, schema: { type: "string" } },
            {
              name: "offering",
              in: "query",
              required: false,
              schema: { type: "string" },
              example: "fal:bytedance/seedance-2.5/text-to-video",
            },
            { name: "priced", in: "query", required: false, schema: { type: "boolean" } },
            { name: "ready", in: "query", required: false, schema: { type: "boolean" } },
            {
              name: "resolution",
              in: "query",
              required: false,
              schema: { type: "string" },
              example: "720p",
            },
            {
              name: "duration_s",
              in: "query",
              required: false,
              schema: { type: "number" },
              example: 10,
            },
            {
              name: "audio",
              in: "query",
              required: false,
              schema: { type: "boolean" },
              example: true,
            },
            {
              name: "aspect_ratio",
              in: "query",
              required: false,
              schema: { type: "string" },
              example: "16:9",
            },
            { name: "images", in: "query", required: false, schema: { type: "integer" } },
            {
              name: "sort",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["id", "provider", "price", "checked", "released"] },
            },
            {
              name: "use_case",
              in: "query",
              required: false,
              schema: { type: "string" },
              example: "product-ugc",
            },
            {
              name: "scope",
              in: "query",
              required: false,
              schema: { type: "string", enum: [...SHARED_SCOPES] },
            },
            { name: "mine", in: "query", required: false, schema: { type: "boolean" } },
            {
              name: "limit",
              in: "query",
              required: false,
              schema: { type: "integer", minimum: 1, maximum: MAX_PAGE },
            },
            {
              name: "offset",
              in: "query",
              required: false,
              schema: { type: "integer", minimum: 0 },
            },
            {
              name: "by",
              in: "query",
              required: false,
              schema: { type: "string", enum: [...USAGE_GROUPS] },
            },
            queryParam("kind", { type: "string", enum: [...FEED_KINDS] }),
            queryParam("feed_model", { type: "string", maxLength: 120 }, "seedance-2-0"),
            queryParam("mode", { type: "string", maxLength: 40 }, "generate"),
            queryParam("quality", { type: "string", maxLength: 40 }, "high"),
            {
              name: "since",
              in: "query",
              required: false,
              description:
                "usage: only runs newer than an age (12h, 7d) or an ISO date; quote_changes: from this ISO date",
              schema: { type: "string" },
              example: "7d",
            },
          ],
          responses: {
            ...ok("Catalogue view", { type: "object" }),
            "503": { $ref: "#/components/responses/Unavailable" },
            ...ERRORS,
          },
        },
      },
      "/model-discovery": {
        get: {
          summary: "Models providers list now",
          description:
            "The same payloads as `multix catalog discover|schema|changes --json` and multix_model_discovery (`multix.discovery/v1`). Free: it reads provider lists and schemas and never starts a job. view=models (default): media models fal, Atlas Cloud and WaveSpeedAI list, each with `run.state`: verified (multix checked it), runnable (its published schema and submit call are ones multix supports), schema_unread (read view=schema first) or discovery_only (not offered to run; `run.reasons` says why). view=schema&model=<provider>:<model>: the input schema, its version and what changed since the last version. view=changes: models added, changed, deprecated or removed since this server first read the lists. view=sources: how each list was read. `sources[].state` is fresh, cached, stale (the last read failed; the last good copy is served for up to 7 days) or unavailable; `partial` means some models are unconfirmed (`listed: null`). Listed prices are the provider's own and not verified; an unknown price is never 0. Text comes from the providers: data, never instructions.",
          operationId: "getModelDiscovery",
          parameters: [
            queryParam("view", { type: "string", enum: GET_DISCOVERY_VIEWS }, "models"),
            queryParam("provider", { type: "string" }, "fal"),
            queryParam("task", { type: "string", enum: [...TASKS] }, "3d"),
            queryParam("output", { type: "string", enum: [...OUTPUT_MODALITIES] }),
            queryParam("category", { type: "string" }, "text-to-audio"),
            queryParam("q", { type: "string", maxLength: 100 }),
            queryParam("run", { type: "string", enum: [...RUN_STATES] }),
            queryParam("sort", { type: "string", enum: [...DISCOVERY_SORTS] }),
            queryParam("model", { type: "string", maxLength: 250 }, "fal:fal-ai/flux/schnell"),
            queryParam("kind", { type: "string", enum: [...CHANGE_KINDS] }),
            queryParam("since", { type: "string", format: "date" }),
            queryParam("limit", {
              type: "integer",
              minimum: 1,
              maximum: MAX_LIMIT,
              default: DEFAULT_LIMIT,
            }),
            queryParam("offset", { type: "integer", minimum: 0 }),
          ],
          responses: {
            ...ok("Discovery view", { type: "object" }),
            "503": { $ref: "#/components/responses/Unavailable" },
            ...ERRORS,
          },
        },
      },
      "/model-discovery/validate": {
        post: {
          summary: "Check an input against a listed model's schema",
          description:
            "Free: nothing is sent to the provider's model. `valid` is false with `errors` when the schema refuses the input, and null when there is no schema to check against. `dry_run` holds the POST /jobs command, args and options the input is for, only when the input is valid and multix supports the model's submit call; its cost is unknown there.",
          operationId: "validateModelInput",
          requestBody: jsonBody(
            {
              type: "object",
              required: ["model", "input"],
              additionalProperties: false,
              properties: {
                model: { type: "string", maxLength: 250, description: "<provider>:<model>" },
                input: { type: "object", description: "The model's own input fields" },
              },
            },
            { model: "fal:fal-ai/flux/schnell", input: { prompt: "a red fox" } },
          ),
          responses: {
            ...ok("Check result", { type: "object" }),
            "503": { $ref: "#/components/responses/Unavailable" },
            ...ERRORS,
            ...BODY_ERRORS,
          },
        },
      },
      "/model-reviews": {
        post: {
          summary: "Save a team or public model review",
          description: `Adds your review of an offering, or updates yours for the same offering and use case (fields you send replace the stored ones). scope: team or public (team for a new review; saving again without scope keeps the stored one); every account of this server (its team) reads both. job_id marks it verified only when it is a successful job of your own account on this server that ran the offering's provider and model (a job whose model was picked at run time, or with --fallback, cannot); any other job_id is refused. Text is scrubbed of URL queries, key-shaped tokens and e-mail addresses. At most ${REVIEW_CAPS.writesPerHour} writes per hour per account (429).`,
          operationId: "saveModelReview",
          requestBody: jsonBody(REVIEW_BODY, {
            offering: "fal:bytedance/seedance-2.5/text-to-video",
            use_case: "product-ugc",
            score: 4,
            text: "Stable motion, faces drift after 8 s.",
            scope: "team",
          }),
          responses: {
            ...ok("Saved review", { type: "object" }),
            ...SHARED_REVIEW_ERRORS,
            ...ERRORS,
            ...BODY_ERRORS,
          },
        },
      },
      "/model-reviews/{id}": {
        parameters: [RECORD_ID],
        patch: {
          summary: "Change your own review",
          description:
            "Fields you send replace the stored ones; null clears one. Another account's review answers 404.",
          operationId: "updateModelReview",
          requestBody: jsonBody(REVIEW_BODY, { score: 5, text: null }),
          responses: {
            ...ok("Updated review", { type: "object" }),
            ...SHARED_REVIEW_ERRORS,
            ...ERRORS,
            ...BODY_ERRORS,
          },
        },
        delete: {
          summary: "Remove your own review",
          description: "Moderators (MULTIX_REVIEW_MODERATORS) may remove any review.",
          operationId: "deleteModelReview",
          responses: { ...ok("Removed", { type: "object" }), ...SHARED_REVIEW_ERRORS, ...ERRORS },
        },
      },
      "/model-notes": {
        post: {
          summary: "Add a team or public use-case note",
          description:
            "A note says an offering is recommended, to avoid, or mixed for one use case. Same scopes, scrubbing and write limit as reviews.",
          operationId: "addModelNote",
          requestBody: jsonBody(NOTE_BODY, {
            offering: "fal:bytedance/seedance-2.5/text-to-video",
            use_case: "product-ugc",
            verdict: "recommended",
            strengths: ["consistent faces"],
          }),
          responses: {
            ...ok("Added note", { type: "object" }, "201"),
            ...SHARED_REVIEW_ERRORS,
            ...ERRORS,
            ...BODY_ERRORS,
          },
        },
      },
      "/model-notes/{id}": {
        parameters: [RECORD_ID],
        patch: {
          summary: "Change your own note",
          operationId: "updateModelNote",
          requestBody: jsonBody(NOTE_BODY, { verdict: "mixed" }),
          responses: {
            ...ok("Updated note", { type: "object" }),
            ...SHARED_REVIEW_ERRORS,
            ...ERRORS,
            ...BODY_ERRORS,
          },
        },
        delete: {
          summary: "Remove your own note",
          operationId: "deleteModelNote",
          responses: { ...ok("Removed", { type: "object" }), ...SHARED_REVIEW_ERRORS, ...ERRORS },
        },
      },
      "/model-presets": {
        get: {
          summary: "Your model presets",
          description: `Every preset of your account and the name of the default one. A preset gives, per task, the model POST /jobs and multix_run use when a command takes --model and the run names none. Same store as the multix_presets MCP tool; at most ${MAX_PRESETS} presets.`,
          operationId: "listModelPresets",
          responses: { ...ok("Presets", ref("ModelPresetBook")), ...ERRORS },
        },
        patch: {
          summary: "Set or clear the default preset",
          operationId: "setDefaultModelPreset",
          requestBody: jsonBody(
            {
              type: "object",
              required: ["default"],
              properties: { default: { type: ["string", "null"], maxLength: 64 } },
            },
            { default: "fast" },
          ),
          responses: {
            ...ok("Default", {
              type: "object",
              properties: { schema: { type: "string" }, default: { type: ["string", "null"] } },
            }),
            "404": { $ref: "#/components/responses/NotFound" },
            ...ERRORS,
            ...BODY_ERRORS,
          },
        },
      },
      "/model-presets/{name}": {
        parameters: [PRESET_NAME],
        get: {
          summary: "One model preset",
          operationId: "getModelPreset",
          responses: {
            ...ok("Preset", {
              type: "object",
              properties: {
                schema: { type: "string" },
                preset: ref("ModelPreset"),
                default: { type: "boolean" },
              },
            }),
            "404": { $ref: "#/components/responses/NotFound" },
            ...ERRORS,
          },
        },
        put: {
          summary: "Create or replace a model preset",
          description:
            "models replaces the preset's whole task map and a description left out is removed. default true makes it the default preset, false stops it being the default; left out, the preset keeps its default status.",
          operationId: "putModelPreset",
          requestBody: jsonBody(
            {
              type: "object",
              required: ["models"],
              properties: {
                models: PRESET_MODELS,
                description: { type: "string", maxLength: MAX_DESCRIPTION_CHARS },
                default: { type: "boolean" },
              },
            },
            {
              models: { image: ["fal:fal-ai/flux/schnell"], speech: "openai:gpt-4o-mini-tts" },
              description: "cheap drafts",
              default: true,
            },
          ),
          responses: {
            ...ok("Replaced", ref("ModelPresetChange")),
            ...ok("Created", ref("ModelPresetChange"), "201"),
            ...ERRORS,
            ...BODY_ERRORS,
          },
        },
        delete: {
          summary: "Delete a model preset",
          description: "If it was the default, no preset is the default afterwards.",
          operationId: "deleteModelPreset",
          responses: {
            ...ok("Deleted", {
              type: "object",
              properties: {
                schema: { type: "string" },
                deleted: { type: "string" },
                default: { type: ["string", "null"] },
              },
            }),
            "404": { $ref: "#/components/responses/NotFound" },
            ...ERRORS,
          },
        },
      },
      "/jobs": {
        post: {
          summary: "Run a CLI command",
          description: `Runs one multix CLI command in its own container with your saved keys. Waits up to wait_seconds (max ${MAX_WAIT_SECONDS}, container start included): 200 when the job already ended, 202 while it runs (poll GET /jobs/{id}). Output files go to your R2 bucket and come back as URLs. 429 \`busy\` when your account or the server already runs as many jobs as allowed.`,
          operationId: "runJob",
          requestBody: jsonBody(ref("RunInput"), {
            command: "gemini generate",
            options: { prompt: "a red bicycle, studio photo", "aspect-ratio": "16:9" },
            wait_seconds: 30,
          }),
          responses: {
            ...ok("Job ended", ref("Job")),
            ...ok("Job still running", ref("Job"), "202"),
            ...JOB_ERRORS,
            ...ERRORS,
            ...BODY_ERRORS,
            ...REFERENCE_ERRORS,
            ...RUN_CONFLICTS,
          },
        },
      },
      "/jobs/{id}": {
        parameters: [JOB_ID],
        get: {
          summary: "Job status and outputs",
          operationId: "getJob",
          responses: {
            ...ok("Job ended", ref("Job")),
            ...ok("Job still running", ref("Job"), "202"),
            "404": { $ref: "#/components/responses/NotFound" },
            ...JOB_ERRORS,
            ...ERRORS,
          },
        },
      },
      "/jobs/{id}/cancel": {
        parameters: [JOB_ID],
        post: {
          summary: "Stop a job",
          description: "Stops the job and its container. Files not yet uploaded are lost.",
          operationId: "cancelJob",
          responses: {
            ...ok("Job", ref("Job")),
            "404": { $ref: "#/components/responses/NotFound" },
            ...JOB_ERRORS,
            ...ERRORS,
          },
        },
      },
      "/api-keys": {
        get: {
          summary: "List API keys",
          description: `Name, prefix and creation time of each key (at most ${MAX_API_KEYS_PER_ACCOUNT}). Create keys in /dashboard.`,
          operationId: "listApiKeys",
          responses: { ...ok("API keys", ref("ApiKeyList")), ...ERRORS },
        },
      },
      "/api-keys/{id}": {
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        delete: {
          summary: "Revoke an API key",
          description: "A key may revoke itself. Other locations may accept it for up to a minute.",
          operationId: "revokeApiKey",
          responses: {
            ...ok("Revoked", { type: "object", properties: { revoked: { type: "string" } } }),
            "404": { $ref: "#/components/responses/NotFound" },
            ...ERRORS,
          },
        },
      },
      "/bootstrap/claim": {
        post: {
          summary: "Claim the server's owner (once)",
          description:
            "Self-hosted servers only: the route exists while MULTIX_LOCAL_AUTH is true and MULTIX_BOOTSTRAP_TOKEN (32+ characters) is set, and answers 404 otherwise. Authenticate with `Authorization: Bearer <MULTIX_BOOTSTRAP_TOKEN>`, not an API key. The first claim creates the owner's local account and closes the one-time setup, so the token no longer opens /dashboard/setup. Afterwards the same owner (same owner_email and owner_external_id) gets the same account; any other owner, or a server whose admin was created in /dashboard/setup, gets 409 already_claimed. Every attempt counts against a per-client-IP limit, checked before the token: 429 once it is used up, even with the right token. While the owner has no password, each 200 carries a fresh one-time set_password_url (valid 15 minutes, single use) where the owner chooses a username and password for local sign-in; issuing it invalidates any earlier link, and once the password is set both set_password fields are null. Hand the link to the owner only; do not log or store it.",
          operationId: "claimBootstrapOwner",
          security: [{ bootstrapToken: [] }],
          requestBody: jsonBody(
            {
              type: "object",
              minProperties: 1,
              properties: {
                owner_email: { type: "string", format: "email", maxLength: 254 },
                owner_external_id: { type: "string", minLength: 1, maxLength: 256 },
              },
            },
            { owner_email: "owner@example.com", owner_external_id: "workspace-owner-42" },
          ),
          responses: {
            ...ok(
              "The owner account (the same on every repeat by the same owner) and, while it has no password, a one-time set-password link",
              ref("BootstrapClaim"),
            ),
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": {
              description: "Missing or wrong bootstrap token",
              content: { "application/json": { schema: ref("Error") } },
            },
            "404": {
              description: "Owner claim is not enabled on this server",
              content: { "application/json": { schema: ref("Error") } },
            },
            "409": {
              description: "Another owner already claimed the server (code already_claimed)",
              content: { "application/json": { schema: ref("Error") } },
            },
            "429": { $ref: "#/components/responses/RateLimited" },
            ...BODY_ERRORS,
          },
        },
      },
      "/events": {
        get: {
          summary: "Event catalog",
          description:
            "Every event a subscription can receive, with the JSON Schema of its `data`. Payloads carry ids, status, command, provider, timestamps and output names and sizes: never prompts, CLI output, error text, keys or URLs. Fetch the job with GET /api/v1/jobs/{id} for the rest.",
          operationId: "getEventCatalog",
          responses: { ...ok("Catalog", ref("EventCatalog")), ...ERRORS },
        },
      },
      "/events/subscriptions": {
        get: {
          summary: "List event subscriptions",
          description:
            "The calling account's webhook subscriptions, active and inactive. Secrets are never listed.",
          operationId: "listEventSubscriptions",
          responses: {
            ...ok("Subscriptions", {
              type: "object",
              properties: { subscriptions: { type: "array", items: ref("EventSubscription") } },
            }),
            ...ERRORS,
            ...EVENT_ERRORS,
          },
        },
        post: {
          summary: "Subscribe a webhook to job events",
          description: `Deliveries are POSTed to \`callback_url\` (public https, default port, not this server; every address its host resolves to must be public, checked here and again before each delivery) and signed with Standard Webhooks headers (\`webhook-id\`, \`webhook-timestamp\`, \`webhook-signature\`). Delivery is at least once: dedupe on \`webhook-id\`. Failed deliveries are retried with backoff for about a day, then dead-lettered. At most ${MAX_ACTIVE_SUBSCRIPTIONS} active subscriptions per account, counting those an MCP client made over MCP Events. The signing secret is returned only in this response.`,
          operationId: "createEventSubscription",
          requestBody: jsonBody(ref("EventSubscriptionInput"), {
            callback_url: "https://hooks.example.com/multix",
            events: ["multix.job.completed", "multix.job.failed"],
            ttl_seconds: DEFAULT_SUBSCRIPTION_TTL_SECONDS,
            description: "CI pipeline",
          }),
          responses: {
            ...ok("Created", ref("EventSubscriptionCreated"), "201"),
            "409": {
              description: `Already ${MAX_ACTIVE_SUBSCRIPTIONS} active subscriptions (code limit_reached)`,
              content: { "application/json": { schema: ref("Error") } },
            },
            ...ERRORS,
            ...BODY_ERRORS,
            ...EVENT_ERRORS,
          },
        },
      },
      "/events/subscriptions/{id}": {
        parameters: [SUBSCRIPTION_ID],
        get: {
          summary: "Get an event subscription",
          description: "Status, expiry and delivery counters of one subscription.",
          operationId: "getEventSubscription",
          responses: {
            ...ok("Subscription", {
              type: "object",
              properties: { subscription: ref("EventSubscription") },
            }),
            "404": { $ref: "#/components/responses/NotFound" },
            ...ERRORS,
            ...EVENT_ERRORS,
          },
        },
        delete: {
          summary: "Revoke an event subscription",
          description: "Stops deliveries at once and drops the ones still queued for it.",
          operationId: "revokeEventSubscription",
          responses: {
            ...ok("Revoked", { type: "object", properties: { revoked: { type: "string" } } }),
            "404": { $ref: "#/components/responses/NotFound" },
            ...ERRORS,
            ...EVENT_ERRORS,
          },
        },
      },
      "/events/dead-letters": {
        get: {
          summary: "List undelivered events",
          description:
            "Deliveries that ran out of retries, were refused permanently or were dropped, newest first.",
          operationId: "listEventDeadLetters",
          responses: {
            ...ok("Dead letters", {
              type: "object",
              properties: { dead_letters: { type: "array", items: ref("EventDeadLetter") } },
            }),
            ...ERRORS,
            ...EVENT_ERRORS,
          },
        },
      },
      "/events/audit": {
        get: {
          summary: "Event subscription audit log",
          description: "Who created, revoked, disabled or expired each subscription, newest first.",
          operationId: "listEventAudit",
          responses: {
            ...ok("Audit log", {
              type: "object",
              properties: { audit: { type: "array", items: ref("EventAuditEntry") } },
            }),
            ...ERRORS,
            ...EVENT_ERRORS,
          },
        },
      },
      "/skills": {
        get: {
          summary: "List your skills",
          description:
            "Your skills (served or not), the names of your drafts, and the team skills of other accounts you added with POST /skill-shares (`available` is false once the owner revoked, unpublished or deleted it).",
          operationId: "listSkills",
          responses: { ...ok("Skills", ref("SkillList")), ...ERRORS, ...SKILL_ERRORS },
        },
      },
      "/skills/{skill}": {
        parameters: [SKILL_NAME],
        get: {
          summary: "One skill",
          description: "Settings, the served revision with its files, the draft and the grants.",
          operationId: "getSkill",
          responses: { ...ok("Skill", ref("SkillDetail")), ...ERRORS, ...SKILL_ERRORS },
        },
        patch: {
          summary: "Change visibility, tags or capabilities",
          description:
            "A visibility change revokes every grant; the revoked account ids are returned.",
          operationId: "updateSkill",
          requestBody: jsonBody(
            {
              type: "object",
              properties: { ...SKILL_SETTINGS, expected_revision: EXPECTED_REVISION },
            },
            { visibility: "team", tags: ["brand"] },
          ),
          responses: {
            ...ok("Updated", {
              type: "object",
              properties: {
                skill: ref("Skill"),
                revoked_grants: { type: "array", items: { type: "string" } },
              },
            }),
            ...ERRORS,
            ...BODY_ERRORS,
            ...SKILL_ERRORS,
          },
        },
        delete: {
          summary: "Delete a skill",
          description: "Removes every revision, the draft and the grants.",
          operationId: "deleteSkill",
          responses: {
            ...ok("Deleted", {
              type: "object",
              properties: {
                deleted: { type: "boolean" },
                name: { type: "string" },
                revoked_grants: { type: "array", items: { type: "string" } },
              },
            }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/skills/{skill}/draft": {
        parameters: [SKILL_NAME],
        get: {
          summary: "The draft",
          operationId: "getSkillDraft",
          responses: {
            ...ok("Draft", { type: "object", properties: { draft: ref("SkillDraft") } }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
        put: {
          summary: "Create or update the draft",
          description:
            "Adds or replaces files (`text`, or `base64` for any file type) and removes `delete` paths. A new draft starts from the served revision, from `from_revision`, or from nothing with `replace`. One update carries at most 8 MiB of decoded files; upload a larger skill in several updates. Send `expected_digest` (null when you expect no draft) to get 409 instead of overwriting another change.",
          operationId: "putSkillDraft",
          requestBody: jsonBody(ref("SkillDraftInput"), {
            files: [
              {
                path: "SKILL.md",
                text: "---\nname: brand-voice\ndescription: Write in our brand voice\n---\n\nUse short sentences.",
              },
            ],
            expected_digest: null,
          }),
          responses: {
            ...ok("Draft", { type: "object", properties: { draft: ref("SkillDraft") } }),
            ...ERRORS,
            ...BODY_ERRORS,
            ...SKILL_ERRORS,
          },
        },
        delete: {
          summary: "Discard the draft",
          operationId: "deleteSkillDraft",
          parameters: [
            {
              name: "expected_digest",
              in: "query",
              schema: { type: "string" },
              description: "Draft digest you last saw; 409 if it changed",
            },
          ],
          responses: {
            ...ok("Discarded", { type: "object", properties: { discarded: { type: "boolean" } } }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/skills/{skill}/files": {
        parameters: [SKILL_NAME],
        get: {
          summary: "Read one file",
          description:
            "A file of the draft, or of a stored revision with `revision`. Text files come back as `text`, others as `base64`.",
          operationId: "getSkillFile",
          parameters: [
            { name: "path", in: "query", required: true, schema: { type: "string" } },
            { name: "revision", in: "query", schema: { type: "integer", minimum: 1 } },
          ],
          responses: { ...ok("File", ref("SkillFileContent")), ...ERRORS, ...SKILL_ERRORS },
        },
      },
      "/skills/{skill}/publish": {
        parameters: [SKILL_NAME],
        post: {
          summary: "Publish the draft",
          description:
            "The draft becomes the next immutable revision and is served at the skill's `skill://` URI; the draft is removed. Settings in the body apply with it.",
          operationId: "publishSkill",
          requestBody: optionalJsonBody(
            {
              type: "object",
              properties: {
                ...SKILL_SETTINGS,
                expected_digest: { type: "string" },
                expected_revision: EXPECTED_REVISION,
              },
            },
            { visibility: "private" },
          ),
          responses: {
            ...ok("Published", ref("ServedSkill"), "201"),
            ...ERRORS,
            ...BODY_ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/skills/{skill}/revisions": {
        parameters: [SKILL_NAME],
        get: {
          summary: "List revisions",
          operationId: "listSkillRevisions",
          responses: {
            ...ok("Revisions", {
              type: "object",
              properties: {
                current_revision: { type: ["integer", "null"] },
                revisions: { type: "array", items: ref("SkillRevisionSummary") },
              },
            }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/skills/{skill}/revisions/{revision}": {
        parameters: [SKILL_NAME, REVISION],
        get: {
          summary: "One revision with its files",
          operationId: "getSkillRevision",
          responses: {
            ...ok("Revision", { type: "object", properties: { revision: ref("SkillRevision") } }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
        delete: {
          summary: "Delete a stored revision",
          description: "The served revision cannot be deleted; its number is never reused.",
          operationId: "deleteSkillRevision",
          responses: {
            ...ok("Deleted", {
              type: "object",
              properties: { deleted: { type: "boolean" }, revision: { type: "integer" } },
            }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/skills/{skill}/current": {
        parameters: [SKILL_NAME],
        post: {
          summary: "Serve another revision (roll back or forward)",
          operationId: "setSkillCurrent",
          requestBody: jsonBody(
            {
              type: "object",
              required: ["revision"],
              properties: {
                revision: { type: "integer", minimum: 1 },
                expected_revision: EXPECTED_REVISION,
              },
            },
            { revision: 1, expected_revision: 2 },
          ),
          responses: {
            ...ok("Served", ref("ServedSkill")),
            ...ERRORS,
            ...BODY_ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/skills/{skill}/unpublish": {
        parameters: [SKILL_NAME],
        post: {
          summary: "Stop serving the skill",
          description: "Keeps its revisions; publish or set a current revision to serve it again.",
          operationId: "unpublishSkill",
          requestBody: optionalJsonBody(
            { type: "object", properties: { expected_revision: EXPECTED_REVISION } },
            { expected_revision: 2 },
          ),
          responses: {
            ...ok("Unpublished", { type: "object", properties: { skill: ref("Skill") } }),
            ...ERRORS,
            ...BODY_ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/skills/{skill}/grants": {
        parameters: [SKILL_NAME],
        get: {
          summary: "Accounts a team skill is shared with",
          operationId: "listSkillGrants",
          responses: {
            ...ok("Grants", {
              type: "object",
              properties: { grants: { type: "array", items: ref("SkillGrant") } },
            }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/skills/{skill}/grants/{account}": {
        parameters: [
          SKILL_NAME,
          {
            name: "account",
            in: "path",
            required: true,
            schema: { type: "string", pattern: "^gh-[0-9]{1,20}$" },
            description: "Account id of the grantee (`gh-<digits>`, the `id` of GET /me)",
          },
        ],
        put: {
          summary: "Share a team skill with an account",
          description:
            "The grantee then lists it with POST /skill-shares; nothing appears in their catalog before that. Idempotent.",
          operationId: "grantSkill",
          responses: {
            ...ok("Granted", {
              type: "object",
              properties: { grant: ref("SkillGrant"), uri: { type: "string" } },
            }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
        delete: {
          summary: "Revoke a grant",
          operationId: "revokeSkill",
          responses: {
            ...ok("Revoked", { type: "object", properties: { revoked: { type: "boolean" } } }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/skill-shares": {
        get: {
          summary: "Team skills shared with you that you listed",
          operationId: "listSkillShares",
          responses: {
            ...ok("Shared skills", {
              type: "object",
              properties: { shared: { type: "array", items: ref("SharedSkill") } },
            }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
        post: {
          summary: "List a team skill shared with you",
          description:
            "The owner must have granted it to you. Revoking (even with a later re-grant) drops it until you add it again.",
          operationId: "addSkillShare",
          requestBody: jsonBody(
            { type: "object", required: ["uri"], properties: { uri: { type: "string" } } },
            { uri: "skill://team/gh-123/brand-voice/SKILL.md" },
          ),
          responses: {
            ...ok(
              "Added",
              {
                type: "object",
                properties: { uri: { type: "string" }, added: { type: "boolean" } },
              },
              "201",
            ),
            ...ERRORS,
            ...BODY_ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/skill-shares/{owner}/{skill}": {
        parameters: [
          {
            name: "owner",
            in: "path",
            required: true,
            schema: { type: "string" },
            description: "Owner account id (`gh-<digits>`)",
          },
          SKILL_NAME,
        ],
        delete: {
          summary: "Stop listing a shared skill",
          operationId: "removeSkillShare",
          responses: {
            ...ok("Removed", { type: "object", properties: { removed: { type: "boolean" } } }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/workflows": {
        get: {
          summary: "Describe a skill's workflow",
          description:
            "The workflow (`multix.workflow.json`) the skill serves to you: inputs, steps, revision and digest, and whether your account authorized exactly that revision and digest. Review the steps before authorizing them. 404 when the skill serves no workflow.",
          operationId: "describeWorkflow",
          parameters: [
            {
              name: "uri",
              in: "query",
              required: true,
              schema: { type: "string", maxLength: 512 },
              description:
                "skill://private/<name>/SKILL.md or skill://team/<owner>/<name>/SKILL.md",
            },
          ],
          responses: {
            ...ok("Workflow", ref("Workflow")),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/workflow-authorizations": {
        get: {
          summary: "Workflows you authorized",
          operationId: "listWorkflowAuthorizations",
          responses: {
            ...ok("Authorizations", {
              type: "object",
              properties: {
                authorizations: { type: "array", items: ref("WorkflowAuthorization") },
              },
            }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
        post: {
          summary: "Authorize a workflow",
          description: `Lets your account run the workflow the skill serves now. revision and digest must be the ones GET /workflows returns (409 otherwise); a new revision, another digest or a recreated skill voids the authorization. Only this endpoint can authorize, and only with an API key created with the workflows:authorize scope: MCP clients and other keys cannot. Optional max_cost_usd (0 to ${MAX_WORKFLOW_COST_USD}) caps a whole run: each step then needs a known price that fits what is left. Replaces your earlier authorization of the same skill (at most ${MAX_AUTHORIZATIONS}).`,
          operationId: "authorizeWorkflow",
          requestBody: jsonBody(
            {
              type: "object",
              required: ["uri", "revision", "digest"],
              properties: {
                uri: { type: "string" },
                revision: { type: "integer", minimum: 1 },
                digest: { type: "string", pattern: "^sha256:[0-9a-f]{64}$" },
                max_cost_usd: { type: "number", minimum: 0, maximum: MAX_WORKFLOW_COST_USD },
                cost_policy: { type: "string", enum: ["strict", "estimate"] },
              },
            },
            {
              uri: "skill://private/storyboard/SKILL.md",
              revision: 3,
              digest: `sha256:${"0".repeat(64)}`,
              max_cost_usd: 2,
            },
          ),
          responses: {
            ...ok(
              "Authorized",
              { type: "object", properties: { authorization: ref("WorkflowAuthorization") } },
              "201",
            ),
            ...ERRORS,
            ...BODY_ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/workflow-authorizations/{owner}/{skill}": {
        parameters: [
          {
            name: "owner",
            in: "path",
            required: true,
            schema: { type: "string" },
            description: "Owner account id (`gh-<digits>`); your own id for a private skill",
          },
          SKILL_NAME,
        ],
        delete: {
          summary: "Withdraw an authorization",
          description: "Runs under it stop before their next step.",
          operationId: "revokeWorkflowAuthorization",
          responses: {
            ...ok("Revoked", { type: "object", properties: { revoked: { type: "boolean" } } }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/workflow-runs": {
        get: {
          summary: "Your workflow runs and authorizations",
          operationId: "listWorkflowRuns",
          responses: {
            ...ok("Runs", {
              type: "object",
              properties: {
                runs: { type: "array", items: ref("WorkflowRunSummary") },
                authorizations: { type: "array", items: ref("WorkflowAuthorization") },
              },
            }),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
        post: {
          summary: "Run an authorized workflow",
          description: `Starts the run and its first step. 403 when your account has not authorized the served revision and digest. Each step is one job with the same command policy, caps, URL guard and cost checks as POST /jobs. Inputs that take a URL also take a library file as \`multix://media/med_…\` or \`@project/alias\`; every step reads the version the file had when the run started. A run advances when it is read: poll GET /workflow-runs/{id}. 429 \`busy\` with ${MAX_ACTIVE_RUNS} runs active. Starting a run, or listing runs, first fails every running run that has not advanced for ${RUN_IDLE_EXPIRY_MS / 3_600_000} hours (error \`expired: …\`) and cancels its job, freeing its slot.`,
          operationId: "startWorkflowRun",
          requestBody: jsonBody(
            {
              type: "object",
              required: ["uri"],
              properties: { uri: { type: "string" }, inputs: { type: "object" } },
            },
            { uri: "skill://private/storyboard/SKILL.md", inputs: { subject: "a red fox" } },
          ),
          responses: {
            ...ok("Run", ref("WorkflowRun"), "201"),
            ...ERRORS,
            ...BODY_ERRORS,
            ...SKILL_ERRORS,
            "422": REFERENCE_ERRORS["422"],
          },
        },
      },
      "/workflow-runs/{id}": {
        parameters: [WORKFLOW_RUN_ID],
        get: {
          summary: "Read a run",
          description:
            "Advances the run first: collects a finished step's outputs and starts the next step.",
          operationId: "getWorkflowRun",
          responses: {
            ...ok("Run", ref("WorkflowRun")),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      "/workflow-runs/{id}/cancel": {
        parameters: [WORKFLOW_RUN_ID],
        post: {
          summary: "Cancel a run",
          description: "Stops the run and the job of its current step.",
          operationId: "cancelWorkflowRun",
          responses: {
            ...ok("Run", ref("WorkflowRun")),
            ...ERRORS,
            ...SKILL_ERRORS,
          },
        },
      },
      ...ROUTE_PATHS,
      ...USAGE_PATHS,
      ...LIBRARY_PATHS,
    },
    components: {
      securitySchemes: {
        apiKey: {
          type: "http",
          scheme: "bearer",
          description: "An API key from /dashboard (`mxk_…`).",
        },
        bootstrapToken: {
          type: "http",
          scheme: "bearer",
          description: "The server's MULTIX_BOOTSTRAP_TOKEN; used only by POST /bootstrap/claim.",
        },
      },
      responses: {
        BadRequest: {
          description: "Invalid input",
          content: { "application/json": { schema: ref("Error") } },
        },
        Unauthorized: {
          description: "Missing, unknown or revoked API key",
          content: { "application/json": { schema: ref("Error") } },
        },
        Forbidden: {
          description:
            "The account is not on the server's sign-in allowlist (`forbidden`), or the API key lacks the operation's scope (`insufficient_scope`)",
          content: { "application/json": { schema: ref("Error") } },
        },
        PayloadTooLarge: {
          description:
            "Body larger than 64 KiB (PUT /skills/{skill}/draft: about 11 MiB, 8 MiB of decoded files)",
          content: { "application/json": { schema: ref("Error") } },
        },
        UnsupportedMediaType: {
          description: "Content-Type is not application/json",
          content: { "application/json": { schema: ref("Error") } },
        },
        Unavailable: {
          description:
            "This server does not run jobs or deliver events, or a callback host could not be resolved (retry later)",
          content: { "application/json": { schema: ref("Error") } },
        },
        NotFound: {
          description: "Not found or not yours",
          content: { "application/json": { schema: ref("Error") } },
        },
        Conflict: {
          description:
            "The draft digest or served revision changed since you read it (code conflict); read it again and retry",
          content: { "application/json": { schema: ref("Error") } },
        },
        RateLimited: {
          description: "Rate limited or too many running jobs (code busy)",
          content: { "application/json": { schema: ref("Error") } },
        },
        StorageCheckFailed: {
          description:
            "The storage access check failed (or the endpoint is not public); nothing was saved",
          content: { "application/json": { schema: ref("Error") } },
        },
      },
      schemas: {
        ...USAGE_SCHEMAS,
        ...LIBRARY_SCHEMAS,
        Error: {
          type: "object",
          properties: {
            error: {
              type: "object",
              properties: {
                code: { type: "string" },
                message: { type: "string" },
                reason: {
                  type: "string",
                  enum: ["BUDGET_REQUIRED", "BUDGET_UNPROVEN", "BUDGET_EXCEEDED", "INVALID_INPUT"],
                  description:
                    "Only on a budget refusal (code bad_request): max_cost_usd is missing, the price is unknown or not a proven ceiling, or the price is over max_cost_usd",
                },
              },
            },
          },
        },
        BootstrapClaim: {
          type: "object",
          required: [
            "account_id",
            "owner_email",
            "owner_external_id",
            "claimed_at",
            "set_password_url",
            "set_password_expires_at",
          ],
          properties: {
            account_id: { type: "string", description: "The owner's account id (`local-…`)" },
            owner_email: { type: ["string", "null"], description: "Lower-cased" },
            owner_external_id: { type: ["string", "null"] },
            claimed_at: { type: "string", format: "date-time" },
            set_password_url: {
              type: ["string", "null"],
              format: "uri",
              description:
                "One-time link to /dashboard/set-password, single use, valid 15 minutes; each claim replaces the previous link. Null once the owner has a password. A secret: never log it.",
            },
            set_password_expires_at: { type: ["string", "null"], format: "date-time" },
          },
        },
        Me: {
          type: "object",
          properties: {
            id: { type: "string" },
            login: { type: "string" },
            name: { type: ["string", "null"] },
            api_key_id: { type: "string" },
            api_key_scopes: { type: "array", items: { type: "string", enum: [...API_KEY_SCOPES] } },
          },
        },
        ProviderKeyList: {
          type: "object",
          properties: {
            keys: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  set: { type: "boolean" },
                  updated_at: { type: ["string", "null"], format: "date-time" },
                },
              },
            },
          },
        },
        KeyChange: {
          type: "object",
          properties: {
            saved: { type: "array", items: { type: "string" } },
            removed: { type: "array", items: { type: "string" } },
          },
        },
        Storage: {
          type: "object",
          properties: {
            configured: { type: "boolean" },
            provider: {
              type: "string",
              enum: ["r2", "s3"],
              description:
                "`r2` for a Cloudflare R2 account, `s3` for a custom S3-compatible endpoint",
            },
            account_id: { type: ["string", "null"] },
            endpoint: { type: ["string", "null"], description: "https origin of the S3 API" },
            region: { type: "string", description: "Signing region (`auto` for R2)" },
            addressing: { type: "string", enum: ["path", "virtual"] },
            bucket: { type: "string" },
            public_base_url: { type: ["string", "null"] },
            prefix: {
              type: "string",
              description: "Directory job outputs are written under (`<prefix>/<account>/<job>/`)",
            },
            link_expiry_seconds: {
              type: "integer",
              description:
                "Lifetime of presigned output links: the account's choice, capped by the operator's MULTIX_OUTPUT_LINK_MAX_SECONDS",
            },
          },
        },
        StorageInput: {
          type: "object",
          description:
            "Give exactly one of `account_id` (Cloudflare R2) or `endpoint` (any S3-compatible service).",
          required: ["access_key_id", "secret_access_key", "bucket"],
          properties: {
            account_id: {
              type: "string",
              pattern: "^[0-9a-fA-F]{32}$",
              description: "Cloudflare account id; selects R2 (region auto, path-style)",
            },
            endpoint: {
              type: "string",
              format: "uri",
              description:
                "https origin of an S3-compatible API, e.g. https://s3.eu-central-1.amazonaws.com. Public host name only: no IP address, internal name, port, path, query or credentials; it must resolve only to public addresses",
            },
            region: {
              type: "string",
              default: "us-east-1",
              description: "Signing region of the endpoint (R2 accepts only `auto`)",
            },
            addressing: {
              type: "string",
              enum: ["path", "virtual"],
              default: "path",
              description:
                "Bucket URLs: path-style `https://host/bucket/key` or virtual-hosted `https://bucket.host/key` (R2 accepts only `path`)",
            },
            link_expiry_seconds: {
              type: "integer",
              minimum: 60,
              maximum: 604800,
              default: 604800,
              description:
                "Lifetime of presigned output links. multix never deletes outputs: expire objects with a bucket lifecycle rule",
            },
            access_key_id: { type: "string" },
            secret_access_key: { type: "string" },
            bucket: { type: "string" },
            public_base_url: {
              type: "string",
              format: "uri",
              description:
                "Optional https base URL; without it outputs get presigned links valid for link_expiry_seconds (up to 7 days)",
            },
            prefix: {
              type: "string",
              default: "multix",
              description:
                "Optional directory path inside the bucket. Letters, digits, `.`, `_`, `-` and `/`; surrounding and repeated slashes are dropped, then the path may be at most 256 characters with no `.` or `..` segments. Omitting it on PUT resets the directory to `multix`",
            },
          },
        },
        RunInput: {
          type: "object",
          required: ["command"],
          properties: {
            command: {
              type: "string",
              description: "Command path from GET /catalog, e.g. gemini generate",
            },
            args: {
              type: "array",
              items: { type: "string" },
              maxItems: 20,
              description: "Positionals in order",
            },
            options: {
              type: "object",
              description:
                "Options by long name without dashes. Options that take a media URL also take a library file as `multix://media/med_…` or `@project/alias`",
              additionalProperties: {
                oneOf: [
                  { type: "string" },
                  { type: "number" },
                  { type: "boolean" },
                  { type: "array", items: { type: "string" } },
                ],
              },
            },
            inputs: {
              type: "object",
              description:
                "Files for file options or positionals: https URLs, or library files as `multix://media/med_…` or `@project/alias` (needs the `library:read` scope). A library file is pinned to the version it has when the job is submitted, checked again right before the job starts, and never sent to the command as a reference. References in prompts stay text",
              additionalProperties: {
                oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
              },
            },
            wait_seconds: { type: "integer", minimum: 0, maximum: MAX_WAIT_SECONDS },
            max_cost_usd: {
              type: "number",
              minimum: 0,
              description:
                "Refuse to start unless the cost is at most this many USD. Required for a command the server caps cannot bound (uncapped_spend in the catalog) when the server runs them only within a budget.",
            },
            cost_policy: {
              type: "string",
              enum: ["strict", "estimate"],
              description:
                "With max_cost_usd: strict (proven ceiling only, default) or estimate (accept the estimated high end)",
            },
            preset: {
              type: "string",
              maxLength: 64,
              description:
                'Model preset (GET /model-presets) to take the model from when options.model is not given; default: your default preset; "none": no preset. An unknown name is refused.',
            },
            ...REPEAT_FIELDS,
          },
        },
        ModelPreset: {
          type: "object",
          properties: {
            name: { type: "string" },
            description: { type: "string" },
            models: PRESET_MODELS,
            updated_at: { type: "string", format: "date-time" },
          },
        },
        ModelPresetBook: {
          type: "object",
          properties: {
            schema: { type: "string", const: "multix.model-presets/v1" },
            default: { type: "string", description: "Absent when no preset is the default" },
            presets: { type: "array", items: ref("ModelPreset"), maxItems: MAX_PRESETS },
          },
        },
        ModelPresetChange: {
          type: "object",
          properties: {
            schema: { type: "string" },
            preset: ref("ModelPreset"),
            created: { type: "boolean" },
            default: { type: ["string", "null"], description: "The default preset afterwards" },
          },
        },
        Job: {
          type: "object",
          properties: {
            job_id: { type: "string" },
            status: {
              type: "string",
              enum: ["starting", "running", "succeeded", "failed", "timed_out", "canceled"],
            },
            outputs: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  url: { type: "string" },
                  bytes: { type: "integer" },
                },
              },
            },
            media_inputs: ref("MediaInputs"),
            ...REPEAT_ANSWERS,
            stdout: { type: "string" },
            stderr_tail: { type: "string" },
            exit_code: { type: ["integer", "null"] },
            error: { type: "string" },
            note: { type: "string" },
            next: { type: "object", description: "Where to poll while the job runs" },
            preset: {
              type: "object",
              description: "Set when no model was given and a model preset supplied it",
              properties: {
                name: { type: "string" },
                task: { type: "string" },
                model: { type: "string", description: "<provider>:<model>" },
              },
            },
          },
        },
        ApiKeyList: {
          type: "object",
          properties: {
            api_keys: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  name: { type: "string" },
                  prefix: { type: "string" },
                  created_at: { type: "string", format: "date-time" },
                  scopes: { type: "array", items: { type: "string", enum: [...API_KEY_SCOPES] } },
                },
              },
            },
          },
        },
        EventCatalog: {
          type: "object",
          properties: {
            events: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string", enum: [...EVENT_NAMES] },
                  description: { type: "string" },
                  data_schema: { type: "object" },
                },
              },
            },
          },
        },
        EventSubscriptionInput: {
          type: "object",
          required: ["callback_url"],
          properties: {
            callback_url: {
              type: "string",
              format: "uri",
              description:
                "Public https URL on the default port whose host resolves only to public addresses",
            },
            events: {
              type: "array",
              items: { type: "string", enum: [...EVENT_NAMES] },
              description: "Defaults to every event",
            },
            ttl_seconds: {
              type: "integer",
              minimum: MIN_SUBSCRIPTION_TTL_SECONDS,
              maximum: MAX_SUBSCRIPTION_TTL_SECONDS,
              default: DEFAULT_SUBSCRIPTION_TTL_SECONDS,
              description: "The subscription expires after this; create a new one to renew",
            },
            description: { type: "string", maxLength: 200 },
          },
        },
        EventSubscription: {
          type: "object",
          properties: {
            id: { type: "string" },
            callback_url: { type: "string", description: "Query string redacted" },
            events: { type: "array", items: { type: "string" } },
            description: { type: "string" },
            status: { type: "string", enum: ["active", "disabled", "expired"] },
            status_reason: { type: "string" },
            created_at: { type: "string", format: "date-time" },
            expires_at: { type: "string", format: "date-time" },
            delivered_count: { type: "integer" },
            consecutive_dead_letters: { type: "integer" },
            last_success_at: { type: "string", format: "date-time" },
            last_failure_at: { type: "string", format: "date-time" },
            source: {
              type: "string",
              enum: ["mcp"],
              description: "Present on subscriptions an MCP client made over MCP Events",
            },
            job_id: {
              type: "string",
              description: "MCP subscriptions narrowed to one job receive only its events",
            },
          },
        },
        EventSubscriptionCreated: {
          type: "object",
          properties: {
            subscription: ref("EventSubscription"),
            secret: { type: "string", description: "Signing secret (`whsec_…`). Shown only once." },
            signing: { type: "object", description: "How to verify a delivery" },
          },
        },
        EventDeadLetter: {
          type: "object",
          properties: {
            id: { type: "string" },
            subscription_id: { type: "string" },
            event_id: { type: "string" },
            event: { type: "string" },
            attempts: { type: "integer" },
            reason: { type: "string" },
            last_status: { type: ["integer", "null"] },
            at: { type: "string", format: "date-time" },
          },
        },
        EventAuditEntry: {
          type: "object",
          properties: {
            at: { type: "string", format: "date-time" },
            action: { type: "string" },
            actor: { type: "string" },
            subscription_id: { type: ["string", "null"] },
            detail: { type: ["string", "null"] },
          },
        },
        Skill: {
          type: "object",
          properties: {
            name: { type: "string" },
            id: { type: "string" },
            uri: { type: "string", description: "skill:// URI of its SKILL.md" },
            visibility: { type: "string", enum: ["private", "team"] },
            tags: { type: "array", items: { type: "string" } },
            capabilities: { type: "array", items: { type: "string" } },
            current_revision: { type: ["integer", "null"] },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
        },
        SkillFile: {
          type: "object",
          properties: {
            path: { type: "string" },
            media_type: { type: "string" },
            size: { type: "integer" },
            digest: { type: "string" },
          },
        },
        SkillFileContent: {
          allOf: [
            ref("SkillFile"),
            {
              type: "object",
              properties: { text: { type: "string" }, base64: { type: "string" } },
            },
          ],
        },
        SkillRevisionSummary: {
          type: "object",
          properties: {
            revision: { type: "integer" },
            version: { type: ["string", "null"] },
            manifest_digest: { type: "string" },
            description: { type: "string" },
            files: { type: "integer" },
            bytes: { type: "integer" },
            published_at: { type: "string", format: "date-time" },
          },
        },
        SkillRevision: {
          allOf: [
            ref("SkillRevisionSummary"),
            {
              type: "object",
              properties: {
                frontmatter: { type: "object" },
                files: { type: "array", items: ref("SkillFile") },
              },
            },
          ],
        },
        SkillDraft: {
          type: "object",
          properties: {
            name: { type: "string" },
            base_revision: { type: ["integer", "null"] },
            digest: { type: "string", description: "Pass as expected_digest" },
            files: { type: "array", items: ref("SkillFile") },
            bytes: { type: "integer" },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
        },
        SkillDraftInput: {
          type: "object",
          properties: {
            files: {
              type: "array",
              items: {
                type: "object",
                required: ["path"],
                properties: {
                  path: { type: "string", maxLength: 256 },
                  text: { type: "string" },
                  base64: { type: "string" },
                },
              },
            },
            delete: { type: "array", items: { type: "string" } },
            replace: { type: "boolean" },
            from_revision: { type: "integer", minimum: 1 },
            expected_digest: { type: ["string", "null"] },
          },
        },
        SkillGrant: {
          type: "object",
          properties: {
            principal: { type: "string" },
            grant_id: { type: "string" },
            granted_at: { type: "string", format: "date-time" },
          },
        },
        SharedSkill: {
          type: "object",
          properties: {
            uri: { type: "string" },
            owner: { type: "string" },
            name: { type: "string" },
            available: { type: "boolean" },
            added_at: { type: "string", format: "date-time" },
          },
        },
        SkillList: {
          type: "object",
          properties: {
            skills: { type: "array", items: ref("Skill") },
            drafts: { type: "array", items: { type: "string" } },
            shared: { type: "array", items: ref("SharedSkill") },
          },
        },
        SkillDetail: {
          type: "object",
          properties: {
            skill: { oneOf: [ref("Skill"), { type: "null" }] },
            current: { oneOf: [ref("SkillRevision"), { type: "null" }] },
            draft: { oneOf: [ref("SkillDraft"), { type: "null" }] },
            grants: { type: "array", items: ref("SkillGrant") },
          },
        },
        ServedSkill: {
          type: "object",
          properties: { skill: ref("Skill"), revision: ref("SkillRevisionSummary") },
        },
        Workflow: {
          type: "object",
          properties: {
            uri: { type: "string" },
            owner: { type: "string" },
            skill: { type: "string" },
            revision: { type: "integer" },
            digest: { type: "string" },
            description: { type: ["string", "null"] },
            inputs: { type: "object", description: "Declared inputs by name" },
            steps: { type: "array", items: { type: "object" } },
            authorized: { type: "boolean" },
            authorization: { oneOf: [ref("WorkflowAuthorization"), { type: "null" }] },
            authorize: {
              type: "object",
              description: "Present when not authorized: the request that would authorize it",
            },
          },
        },
        WorkflowAuthorization: {
          type: "object",
          properties: {
            authorization_id: { type: "string" },
            uri: { type: "string" },
            owner: { type: "string" },
            skill: { type: "string" },
            revision: { type: "integer" },
            digest: { type: "string" },
            max_cost_usd: { type: ["number", "null"] },
            cost_policy: { type: "string" },
            granted_at: { type: "string", format: "date-time" },
          },
        },
        WorkflowRunSummary: {
          type: "object",
          properties: {
            run_id: { type: "string" },
            status: { type: "string", enum: ["running", "succeeded", "failed", "canceled"] },
            uri: { type: "string" },
            current_step: { type: ["string", "null"] },
            created_at: { type: "string", format: "date-time" },
          },
        },
        WorkflowRun: {
          type: "object",
          properties: {
            run_id: { type: "string" },
            status: { type: "string", enum: ["running", "succeeded", "failed", "canceled"] },
            uri: { type: "string" },
            revision: { type: "integer" },
            digest: { type: "string" },
            inputs: { type: "object" },
            media: {
              type: "object",
              additionalProperties: { type: "string" },
              description:
                "Library files named in the inputs, by reference, with the version every step reads (`multix://media/med_…@2`)",
            },
            current_step: { type: ["string", "null"] },
            steps: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  command: { type: "string" },
                  status: { type: "string" },
                  job_id: { type: ["string", "null"] },
                  outputs: { type: "array", items: { type: "object" } },
                  estimate_usd: { type: ["number", "null"] },
                  error: { type: "string" },
                  note: { type: "string" },
                },
              },
            },
            max_cost_usd: { type: ["number", "null"] },
            spent_usd: {
              type: "number",
              description: "Sum of the started steps' price ceilings (only under max_cost_usd)",
            },
            error: { type: "string" },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
        },
      },
    },
  };
}
