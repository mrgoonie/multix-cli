/**
 * OpenAPI paths and schemas of the usage ledger (usage-api-handlers.ts):
 * usage, budgets, activities and balances. openapi-document.ts merges them
 * into the served document.
 */

import { TASKS } from "../../../src/capabilities/capability-types.js";
import { MAX_ACTIVITY_PAGE } from "../usage/activity-log.js";
import { MAX_BUDGETS } from "../usage/budget-engine.js";
import { MAX_IMPORT_ENTRIES } from "../usage/usage-import.js";
import { MAX_EVENT_PAGE, MAX_EXPORT_ROWS } from "../usage/usage-queries.js";
import { MAX_RUN_PAGE } from "../usage/usage-runs.js";
import { USAGE_SOURCES, USAGE_STATUSES } from "../usage/usage-types.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import { DELETE_CONFIRMATION, MAX_IMPORT_BODY_BYTES } from "./usage-api-handlers.js";

const nullable = (type: string): Json => ({ type: [type, "null"] });

/** Extra error of these operations when the server keeps no usage ledger. */
const USAGE_ERRORS: Json = { "503": { $ref: "#/components/responses/Unavailable" } };

const TIME_PARAM = (name: string): Json => ({
  name,
  in: "query",
  required: false,
  schema: { type: "string" },
  description: "ISO date or time, or epoch milliseconds",
});

const FILTER_VALUE = { type: "string", pattern: "^[A-Za-z0-9._:/ -]{1,128}$" };

/** Filters shared by the usage summary, event list and export. */
const USAGE_FILTERS: Json[] = [
  {
    ...TIME_PARAM("from"),
    description: "Start (inclusive): ISO date or time, or epoch ms. Default: 30 days before `to`",
  },
  {
    ...TIME_PARAM("to"),
    description:
      "End (exclusive): ISO date or time, or epoch ms; a date-only value includes that day. Default: now",
  },
  ...["provider", "model", "project", "client", "command", "task", "scene"].map((name) => ({
    name,
    in: "query",
    required: false,
    schema: FILTER_VALUE,
  })),
  {
    name: "source",
    in: "query",
    required: false,
    schema: { type: "string", enum: [...USAGE_SOURCES] },
  },
  {
    name: "status",
    in: "query",
    required: false,
    schema: { type: "string", enum: [...USAGE_STATUSES] },
  },
  {
    name: "q",
    in: "query",
    required: false,
    schema: { type: "string", maxLength: 100 },
    description:
      "Substring of command, model, provider or error code, or an exact run, trace, job, operation or history id",
  },
];

const TZ_PARAM: Json = {
  name: "tz",
  in: "query",
  required: false,
  schema: { type: "integer", minimum: -840, maximum: 840, default: 0 },
  description:
    "Offset from UTC in minutes for date-only `from` and `to` and for day and week buckets, e.g. 420 for UTC+7",
};

const USAGE_EVENT_ID = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string" },
  description: "Usage event id: the job id, or `cli_<history id>` for imported runs",
};

const BUDGET_ID = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string" },
  description: "Budget id returned by POST /api/v1/budgets",
};

export const USAGE_PATHS: Record<string, Json> = {
  "/usage/summary": {
    get: {
      summary: "Usage summary",
      description:
        "KPIs, a time series (hour, day or week buckets picked from the range) and breakdowns by provider, model, task, scene, command, source, client, project and status, plus `ingestion`: whether finished jobs reach the ledger. An operation is counted once however many runs submitted, polled or downloaded it. A cost nobody measured counts in `unknownCostRuns`, never as $0. Default range: the last 30 days.",
      operationId: "getUsageSummary",
      parameters: [...USAGE_FILTERS, TZ_PARAM],
      responses: { ...ok("Summary", ref("UsageSummary")), ...ERRORS, ...USAGE_ERRORS },
    },
  },
  "/usage/events": {
    get: {
      summary: "List usage events",
      description: `Newest first, at most ${MAX_EVENT_PAGE} per page. Pass \`next\` back as \`cursor\` for the following page.`,
      operationId: "listUsageEvents",
      parameters: [
        ...USAGE_FILTERS,
        { name: "cursor", in: "query", required: false, schema: { type: "string" } },
        {
          name: "limit",
          in: "query",
          required: false,
          schema: { type: "integer", minimum: 1, maximum: MAX_EVENT_PAGE, default: 50 },
        },
      ],
      responses: {
        ...ok("Events", {
          type: "object",
          properties: {
            items: { type: "array", items: ref("UsageEvent") },
            next: { type: ["string", "null"] },
          },
        }),
        ...ERRORS,
        ...USAGE_ERRORS,
      },
    },
  },
  "/usage/events/{id}": {
    parameters: [USAGE_EVENT_ID],
    get: {
      summary: "Get a usage event",
      operationId: "getUsageEvent",
      responses: {
        ...ok("Event with its adjustments", ref("UsageEventDetail")),
        "404": { $ref: "#/components/responses/NotFound" },
        ...ERRORS,
        ...USAGE_ERRORS,
      },
    },
  },
  "/usage/events/{id}/adjustments": {
    parameters: [USAGE_EVENT_ID],
    post: {
      summary: "Adjust the cost of a usage event",
      description:
        "`refund` (positive, subtracted), `correction` (signed) or `billed` (what the provider actually charged; replaces the reported or estimated cost, 0 means not charged).",
      operationId: "adjustUsageEvent",
      requestBody: jsonBody(ref("AdjustmentInput"), {
        kind: "refund",
        amountUsd: 0.12,
        reason: "Provider refunded a failed render",
      }),
      responses: {
        ...ok("Recorded", ref("Adjustment"), "201"),
        "404": { $ref: "#/components/responses/NotFound" },
        ...ERRORS,
        ...BODY_ERRORS,
        ...USAGE_ERRORS,
      },
    },
  },
  "/usage/export": {
    get: {
      summary: "Export usage events",
      description: `CSV (default) or JSON, newest first, at most ${MAX_EXPORT_ROWS} rows. When more rows match, the response has \`x-multix-truncated: true\` (and \`truncated\` in JSON): narrow the range. CSV cells that a spreadsheet would run as a formula are prefixed with \`'\`.`,
      operationId: "exportUsage",
      parameters: [
        ...USAGE_FILTERS,
        {
          name: "format",
          in: "query",
          required: false,
          schema: { type: "string", enum: ["csv", "json"], default: "csv" },
        },
      ],
      responses: {
        "200": {
          description: "Export",
          headers: {
            "x-multix-truncated": {
              description: "Present when more rows matched than were exported",
              schema: { type: "string", enum: ["true"] },
            },
          },
          content: {
            "text/csv": { schema: { type: "string" } },
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  items: { type: "array", items: ref("UsageEvent") },
                  truncated: { type: "boolean" },
                },
              },
            },
          },
        },
        ...ERRORS,
        ...USAGE_ERRORS,
      },
    },
  },
  "/usage/import": {
    post: {
      summary: "Import CLI history",
      description: `What \`multix history sync\` sends: at most ${MAX_IMPORT_ENTRIES} entries and ${MAX_IMPORT_BODY_BYTES / 1024} KiB per request. Entries are keyed by their history id, so re-sending one counts it in \`duplicates\` instead of importing it twice. Invalid entries are listed in \`rejected\`; the rest are imported.`,
      operationId: "importUsage",
      requestBody: jsonBody(ref("UsageImportInput"), {
        project: "website",
        entries: [
          {
            id: "h_01J0000000000000000000000",
            ts: "2026-10-01T09:30:00.000Z",
            duration_ms: 8200,
            command: "gemini image",
            provider: "gemini",
            model: "gemini-2.5-flash-image",
            ok: true,
            exit_code: 0,
            outputs: [{ ext: "png", bytes: 524288 }],
            usage: { cost_usd: 0.039 },
          },
        ],
      }),
      responses: {
        ...ok("Import result", ref("UsageImportResult")),
        ...ERRORS,
        ...BODY_ERRORS,
        ...USAGE_ERRORS,
      },
    },
  },
  "/usage": {
    delete: {
      summary: "Delete all usage records",
      description:
        "Deletes every usage event, adjustment, reservation and stored balance of the account. Budgets and the activity log stay. Requires `confirm=delete-all-usage`.",
      operationId: "deleteUsage",
      parameters: [
        {
          name: "confirm",
          in: "query",
          required: true,
          schema: { type: "string", enum: [DELETE_CONFIRMATION] },
        },
      ],
      responses: {
        ...ok("Deleted", { type: "object", properties: { deleted: { type: "integer" } } }),
        ...ERRORS,
        ...USAGE_ERRORS,
      },
    },
  },
  "/budgets": {
    get: {
      summary: "List budgets",
      description:
        "Each budget with its current window, actual, estimated and held USD, percent used and a linear forecast (a projection, not a bill).",
      operationId: "listBudgets",
      responses: {
        ...ok("Budgets", {
          type: "object",
          properties: { budgets: { type: "array", items: ref("BudgetStatus") } },
        }),
        ...ERRORS,
        ...USAGE_ERRORS,
      },
    },
    post: {
      summary: "Create a budget",
      description: `At most ${MAX_BUDGETS} per account. A \`block\` budget refuses a new remote job when its limit, minus what is spent and held, cannot cover the job's estimated high price; the check and the hold are one atomic step. It is a ceiling only for jobs whose quoted high end is \`proven\`, and it cannot stop spending outside this server (local CLI runs count once imported). \`alert\` only records threshold crossings in the activity log.`,
      operationId: "createBudget",
      requestBody: jsonBody(ref("BudgetInput"), {
        name: "Monthly cap",
        scope: "account",
        period: "month",
        limitUsd: 50,
        mode: "block",
        unknownPrice: "block",
        thresholds: [50, 80, 100],
      }),
      responses: {
        ...ok("Created", ref("Budget"), "201"),
        ...ERRORS,
        ...BODY_ERRORS,
        ...USAGE_ERRORS,
      },
    },
  },
  "/budgets/{id}": {
    parameters: [BUDGET_ID],
    patch: {
      summary: "Change a budget",
      description: "Fields not sent keep their current value.",
      operationId: "updateBudget",
      requestBody: jsonBody({ ...ref("BudgetInput"), required: [] }, { limitUsd: 80 }),
      responses: {
        ...ok("Updated", ref("Budget")),
        "404": { $ref: "#/components/responses/NotFound" },
        ...ERRORS,
        ...BODY_ERRORS,
        ...USAGE_ERRORS,
      },
    },
    delete: {
      summary: "Delete a budget",
      operationId: "deleteBudget",
      responses: {
        "204": { description: "Deleted" },
        "404": { $ref: "#/components/responses/NotFound" },
        ...ERRORS,
        ...USAGE_ERRORS,
      },
    },
  },
  "/activities": {
    get: {
      summary: "Account activity log",
      description:
        "Key, storage, subscription and budget changes, imports, exports and deletions, newest first. Entries carry names and ids, never key values. Pass `next` back as `before` for the following page.",
      operationId: "listActivities",
      parameters: [
        {
          name: "kind",
          in: "query",
          required: false,
          schema: { type: "string" },
          description: "Exact kind, or a prefix ending in `.` such as `budget.`",
        },
        { name: "q", in: "query", required: false, schema: { type: "string" } },
        TIME_PARAM("from"),
        TIME_PARAM("to"),
        { name: "before", in: "query", required: false, schema: { type: "integer" } },
        {
          name: "limit",
          in: "query",
          required: false,
          schema: { type: "integer", minimum: 1, maximum: MAX_ACTIVITY_PAGE, default: 50 },
        },
      ],
      responses: {
        ...ok("Activities", {
          type: "object",
          properties: {
            items: { type: "array", items: ref("Activity") },
            next: { type: ["integer", "null"] },
          },
        }),
        ...ERRORS,
        ...USAGE_ERRORS,
      },
    },
  },
  "/activities/verify": {
    get: {
      summary: "Verify the activity log",
      description:
        "Recomputes the hash chain; `brokenAtSeq` names the first entry that was edited or removed.",
      operationId: "verifyActivities",
      responses: {
        ...ok("Verification", {
          type: "object",
          properties: {
            ok: { type: "boolean" },
            checked: { type: "integer" },
            brokenAtSeq: { type: ["integer", "null"] },
          },
        }),
        ...ERRORS,
        ...USAGE_ERRORS,
      },
    },
  },
  "/usage/runs": {
    get: {
      summary: "Runs for the catalogue's usage count",
      description:
        "The account's runs that sent something, newest first, in the reduced form `multix catalog usage --remote` adds to the local run ledger. No prompts, arguments, paths or URLs.",
      operationId: "listUsageRuns",
      parameters: [
        {
          name: "since",
          in: "query",
          required: false,
          description: "Only runs started at or after this date or epoch milliseconds",
          schema: { type: "string" },
        },
        { name: "provider", in: "query", required: false, schema: { type: "string" } },
        { name: "cursor", in: "query", required: false, schema: { type: "string" } },
        {
          name: "limit",
          in: "query",
          required: false,
          schema: { type: "integer", minimum: 1, maximum: MAX_RUN_PAGE, default: MAX_RUN_PAGE },
        },
      ],
      responses: { ...ok("Runs", ref("UsageRunPage")), ...ERRORS, ...USAGE_ERRORS },
    },
  },
  "/usage/balances": {
    get: {
      summary: "Provider balances",
      description:
        "The last known balance per provider, with the time it was read. The server reads them again hourly while the account has runs, daily otherwise, and on refresh. A failed check changes `status` and `checkedAt` and keeps the last amounts with their `observedAt`.",
      operationId: "listBalances",
      responses: { ...ok("Balances", ref("BalanceList")), ...ERRORS, ...USAGE_ERRORS },
    },
  },
  "/usage/balances/refresh": {
    post: {
      summary: "Refresh provider balances",
      description:
        "Reads live balances with your saved keys and stores them: ElevenLabs, fal, Fish Audio, HeyGen, OpenRouter, Runway, Sume, TopView, VieNeu and WaveSpeed. Other providers you have a key for are listed as `unsupported`; a refused key is `forbidden`.",
      operationId: "refreshBalances",
      responses: { ...ok("Balances", ref("BalanceList")), ...ERRORS, ...USAGE_ERRORS },
    },
  },
};

export const USAGE_SCHEMAS: Json = {
  UsageEvent: {
    type: "object",
    description:
      "One run. Costs are USD; a cost nobody measured is null, never 0. `provenance` says where a cost came from, `chargeState` whether the provider may have charged.",
    properties: {
      id: { type: "string" },
      source: { type: "string", enum: [...USAGE_SOURCES] },
      clientId: nullable("string"),
      project: nullable("string"),
      traceId: { type: "string", description: "The job, or the workflow run it belongs to" },
      jobId: nullable("string"),
      historyId: nullable("string"),
      operationId: {
        ...nullable("string"),
        description: "Runs with the same id are one provider operation, counted once",
      },
      attempt: { type: "integer" },
      command: { type: "string" },
      task: { type: ["string", "null"], enum: [...TASKS, null] },
      scene: {
        ...nullable("string"),
        description: "The scene a `scene render` run worked on, when it was only one",
      },
      provider: { type: "string" },
      modelRequested: nullable("string"),
      modelResolved: nullable("string"),
      status: { type: "string", enum: [...USAGE_STATUSES] },
      errorCode: nullable("string"),
      startedAt: { type: "integer", description: "Epoch ms" },
      finishedAt: nullable("integer"),
      durationMs: nullable("integer"),
      outputCount: nullable("integer"),
      outputBytes: nullable("integer"),
      outputs: { type: "array", items: { type: "object" } },
      tokensInput: nullable("integer"),
      tokensOutput: nullable("integer"),
      credits: nullable("number"),
      creditsUnit: {
        ...nullable("string"),
        description: "Whose credits: units differ per provider",
      },
      quote: {
        type: ["object", "null"],
        description: "Price quoted before the run",
        properties: {
          expectedUsd: { type: "number" },
          highUsd: { type: "number" },
          proven: { type: "boolean", description: "Whether highUsd is a ceiling" },
        },
      },
      countedElsewhere: {
        type: "boolean",
        description: "The cost this run reported is counted on another run of the same operation",
      },
      estimatedCostUsd: nullable("number"),
      actualCostUsd: nullable("number"),
      adjustmentUsd: { type: "number" },
      currency: { type: "string", enum: ["USD"] },
      rateSource: nullable("string"),
      rateVersion: nullable("string"),
      rateEffective: nullable("string"),
      provenance: {
        type: "string",
        enum: ["provider_reported", "estimated", "billed", "unknown"],
      },
      chargeState: { type: "string", enum: ["charged", "uncertain", "no_charge", "pending"] },
      spans: {
        type: "array",
        description:
          "Timeline: queue, inputs, cli, upload; inside cli, the provider phases submit, poll and download when the run timed them",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            start: { type: "integer", description: "Epoch ms" },
            end: { type: "integer", description: "Epoch ms" },
          },
        },
      },
    },
  },
  UsageEventDetail: {
    type: "object",
    properties: {
      event: ref("UsageEvent"),
      adjustments: { type: "array", items: ref("Adjustment") },
      hasDebugLog: { type: "boolean" },
    },
  },
  AdjustmentInput: {
    type: "object",
    required: ["kind", "amountUsd", "reason"],
    properties: {
      kind: { type: "string", enum: ["refund", "correction", "billed"] },
      amountUsd: { type: "number", minimum: -100000, maximum: 100000 },
      reason: { type: "string", minLength: 1, maxLength: 200 },
    },
  },
  Adjustment: {
    type: "object",
    properties: {
      id: { type: "string" },
      eventId: { type: "string" },
      kind: { type: "string", enum: ["refund", "correction", "billed"] },
      amountUsd: { type: "number", description: "Refunds are stored negative" },
      reason: { type: "string" },
      actor: { type: "string" },
      createdAt: { type: "integer" },
    },
  },
  UsageSummary: {
    type: "object",
    properties: {
      filter: { type: "object" },
      bucket: { type: "string", enum: ["hour", "day", "week"] },
      tzOffsetMinutes: { type: "integer" },
      kpis: {
        type: "object",
        description:
          "jobs, succeeded, failed, rejected, successRate, actualUsd, estimatedUsd, adjustmentsUsd, knownUsd, unknownCostRuns, uncertainRuns, retries, credits (per provider, units differ), outputs, outputBytes, costPerOutputUsd, costPerSucceededRunUsd, p50Ms, p95Ms, httpRequests, httpErrors, tokensInput and tokensOutput (null when no run reported tokens)",
      },
      ingestion: {
        type: "object",
        properties: {
          running: { type: "integer" },
          overdue: {
            type: "integer",
            description: "Jobs past their time limit that have not reported",
          },
          lastRecordedAt: nullable("integer"),
          maxLagMs: {
            ...nullable("integer"),
            description: "Longest time from a job's end to its record in the last 7 days",
          },
        },
      },
      series: { type: "array", items: { type: "object" } },
      breakdown: {
        type: "object",
        description:
          "Top rows by provider, model, task, scene, command, source, client, project and status",
      },
    },
  },
  UsageImportInput: {
    type: "object",
    required: ["entries"],
    properties: {
      entries: {
        type: "array",
        maxItems: MAX_IMPORT_ENTRIES,
        items: {
          type: "object",
          required: ["id", "ts", "duration_ms", "command", "provider", "ok", "exit_code"],
          properties: {
            id: { type: "string", pattern: "^h_[A-Za-z0-9_-]{1,64}$" },
            ts: { type: "string", format: "date-time" },
            duration_ms: { type: "integer" },
            version: { type: "string" },
            command: { type: "string" },
            provider: { type: "string" },
            model: { type: "string" },
            ok: { type: "boolean" },
            exit_code: { type: "integer" },
            error_code: { type: "string" },
            outputs: { type: "array", items: { type: "object" } },
            usage: { type: "object" },
            http: {
              type: "object",
              description:
                "requests, errors, ms and optional phases (submit, poll, download: [start, end] ms from the run's start)",
            },
            scene: { type: "string", description: "Id of the one scene a scene render worked on" },
            provider_ids: { type: "array", items: { type: "string" } },
            cost: {
              type: "object",
              description:
                "Compact cost receipt (multix.cost/v1): operation_id, role, status, amounts and rate",
            },
          },
        },
      },
      project: { type: "string", pattern: "^[A-Za-z0-9._-]{1,64}$" },
    },
  },
  UsageImportResult: {
    type: "object",
    properties: {
      accepted: { type: "integer" },
      duplicates: { type: "integer" },
      rejected: {
        type: "array",
        items: {
          type: "object",
          properties: { id: { type: "string" }, reason: { type: "string" } },
        },
      },
    },
  },
  BudgetInput: {
    type: "object",
    required: ["name", "scope", "period", "limitUsd"],
    properties: {
      name: { type: "string", minLength: 1, maxLength: 80 },
      scope: {
        type: "string",
        enum: ["account", "project", "provider", "model", "client", "task"],
      },
      scopeValue: { type: "string", description: "Required unless scope is account" },
      period: { type: "string", enum: ["day", "week", "month", "custom"] },
      windowStart: { type: "integer", description: "Epoch ms; custom period only" },
      windowEnd: { type: "integer", description: "Epoch ms; custom period only" },
      limitUsd: { type: "number", minimum: 0.01, maximum: 1000000 },
      mode: { type: "string", enum: ["alert", "block"], default: "alert" },
      reserveUsd: { type: ["number", "null"], minimum: 0, maximum: 10000 },
      unknownPrice: {
        type: "string",
        enum: ["allow", "block"],
        description:
          "What a `block` budget does with a job nobody can price: refuse it (default for `block`) or let it run and count it in `unknownRuns`",
      },
      thresholds: {
        type: "array",
        maxItems: 5,
        items: { type: "integer", minimum: 1, maximum: 1000 },
        default: [50, 80, 100],
      },
    },
  },
  Budget: {
    allOf: [
      ref("BudgetInput"),
      {
        type: "object",
        properties: {
          id: { type: "string" },
          createdAt: { type: "integer" },
          updatedAt: { type: "integer" },
        },
      },
    ],
  },
  BudgetStatus: {
    type: "object",
    properties: {
      budget: ref("Budget"),
      window: {
        type: "object",
        properties: { start: { type: "integer" }, end: { type: "integer" } },
      },
      actualUsd: { type: "number" },
      estimatedUsd: { type: "number" },
      heldUsd: { type: "number" },
      committedUsd: { type: "number" },
      unknownRuns: { type: "integer" },
      percent: { type: "number" },
      forecastUsd: nullable("number"),
      crossed: { type: "array", items: { type: "integer" } },
    },
  },
  Activity: {
    type: "object",
    properties: {
      seq: { type: "integer" },
      ts: { type: "integer" },
      actor: {
        type: "string",
        description: "`dashboard:<user>`, `api_key:<key id>`, `mcp:<client>` or `system`",
      },
      kind: { type: "string" },
      target: nullable("string"),
      meta: { type: "object" },
      hash: { type: "string" },
    },
  },
  UsageRunPage: {
    type: "object",
    properties: {
      schema: { type: "string", enum: ["multix.usage-runs/v1"] },
      runs: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "CLI history id, or the job id" },
            ts: { type: "string" },
            duration_ms: { type: "number" },
            command: { type: "string" },
            provider: { type: "string" },
            model: { type: "string", description: "Absent when the provider reported none" },
            ok: { type: "boolean" },
            error_code: { type: "string" },
            outputs: { type: "integer" },
            http_requests: { type: "integer" },
            provider_ids: { type: "array", items: { type: "string" } },
            job: {
              type: "object",
              properties: { id: { type: "string" }, attempt: { type: "integer" } },
            },
            cost_usd: { type: "number" },
            credits: { type: "number" },
            cost: {
              type: "object",
              description: "Cost receipt: operation id, role, status and amounts",
            },
          },
        },
      },
      next: nullable("string"),
    },
  },
  BalanceList: {
    type: "object",
    properties: {
      balances: {
        type: "array",
        items: {
          type: "object",
          properties: {
            provider: { type: "string" },
            status: {
              type: "string",
              enum: ["ok", "no_key", "unsupported", "forbidden", "error"],
            },
            checkedAt: { type: "integer" },
            kind: {
              type: ["string", "null"],
              enum: ["cash", "credits", "subscription_quota", null],
            },
            unit: nullable("string"),
            remaining: nullable("number"),
            used: nullable("number"),
            limit: nullable("number"),
            detail: nullable("string"),
            observedAt: {
              ...nullable("integer"),
              description: "When the amounts were read; null when no check has succeeded yet",
            },
            source: {
              ...nullable("string"),
              description: "The provider endpoint the amounts came from",
            },
            reconciliation: {
              type: ["object", "null"],
              description:
                "How far the balance went down in the last 30 days, next to the spend this ledger recorded in the same time. Null until two readings with the same key exist.",
              properties: {
                from: { type: "integer" },
                to: { type: "integer" },
                unit: { type: "string" },
                spent: { type: "number", description: "How much the balance went down" },
                recorded: nullable("number"),
                unattributed: {
                  ...nullable("number"),
                  description:
                    "`spent` minus `recorded`; null when the ledger does not record this unit. No usage event is changed.",
                },
                unknownRuns: { type: "integer" },
                topUps: {
                  type: "integer",
                  description: "Times left out because the balance went up",
                },
              },
            },
          },
        },
      },
    },
  },
};
