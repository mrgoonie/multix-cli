/** OpenAPI for what library files cost and take up, unused files and cost alerts. */

import { COST_STATES } from "../library/cost-allocation.js";
import {
  DEFAULT_COST_ROWS,
  DEFAULT_UNUSED_DAYS,
  MAX_COST_DAYS,
  MAX_COST_ROWS,
  MAX_UNUSED_FILES,
} from "../library/cost-input.js";
import { ALERT_METRICS, COST_GROUPS, COST_WORK, UNUSED_DOUBTS } from "../library/cost-types.js";
import { MEDIA_KINDS } from "../library/library-types.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import {
  ASSET_ID,
  NAME,
  NOT_FOUND,
  UNAVAILABLE,
  VERSION,
  error,
  nullable,
  param,
  pathId,
} from "./openapi-library-parts.js";

const PROJECT_ID = { type: "string", pattern: "^prj_[0-9a-f]{32}$" };
const PROJECT_NOT_FOUND: Json = { "404": error("`project_not_found`: no such project") };
const ALERT_NOT_FOUND: Json = {
  "404": error("`alert_not_found`: no such alert. `project_not_found`: no such project"),
};
const time = { type: "string", format: "date-time" };
const count = (description: string): Json => ({ type: "integer", description });
const amount = (description: string): Json => ({ type: "number", description });
const maybe = (description: string): Json => ({ ...nullable("number"), description });
const CURRENCY = { type: "string", const: "USD" };

const costFields: Json = {
  known_usd: maybe(
    "Settled, estimated and adjustments together. null: nobody knows the cost of any of these runs; it is not 0",
  ),
  settled_usd: amount("Reported by the provider, or entered as billed"),
  estimated_usd: amount("Worked out from price lists; see `prices`"),
  adjustments_usd: amount("Refunds and corrections"),
  status: {
    type: "string",
    enum: [...COST_STATES],
    description:
      "`partial`: the cost of some runs is not known, so the amounts are too low. `unknown`: none is known. `none`: no runs",
  },
  runs: count("Runs behind the amounts"),
  unknown_runs: count("Runs that may have cost something nobody knows"),
  pending_runs: count("Runs that did not end yet"),
  uncertain_runs: count("Runs the provider may or may not have charged"),
  retries: count("Further attempts at the same provider job; their cost is included"),
};

const alertBody = {
  name: NAME,
  metric: {
    type: "string",
    enum: [...ALERT_METRICS],
    description:
      "`spend_usd` and `unknown_runs`: of the runs of the last `days`. `storage_bytes`: kept now. `storage_usd`: estimated price of that for a month. `unused_bytes`: files with no use on record for `days`",
  },
  threshold: {
    type: "number",
    exclusiveMinimum: 0,
    description: "The alert is `crossed` from this value on",
  },
  days: {
    type: "integer",
    minimum: 1,
    maximum: MAX_COST_DAYS,
    default: DEFAULT_UNUSED_DAYS,
  },
  project_id: { ...nullable("string"), description: "Only this project; null: everything" },
};
const ALERT_EXAMPLE = {
  name: "Campaign spending",
  metric: "spend_usd",
  threshold: 50,
  days: 30,
};

export const COST_PATHS: Record<string, Json> = {
  "/library/costs": {
    get: {
      summary: "Costs by file, project, media type, provider or model",
      description:
        "Divides what the usage ledger counts between the files of the library: a run's cost is split evenly between its outputs, once, however often they are used later. Every amount adds up to the usage report of the same period. Storage is an estimate of its own and never part of the other amounts. Needs the `usage` scope as well.",
      operationId: "getLibraryCosts",
      parameters: [
        param("by", { type: "string", enum: [...COST_GROUPS], default: "project" }, "Grouping"),
        param("from", { type: "string" }, "First UTC date; default: 30 days ago"),
        param("to", { type: "string" }, "Last UTC date; default: now"),
        param("project", PROJECT_ID, "Only files and runs of this project"),
        param(
          "limit",
          { type: "integer", minimum: 1, maximum: MAX_COST_ROWS, default: DEFAULT_COST_ROWS },
          "Rows; what is beyond them is added up in `rest`",
        ),
      ],
      responses: {
        ...ok("Costs", ref("LibraryCosts")),
        ...ERRORS,
        ...PROJECT_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/assets/{id}/costs": {
    get: {
      summary: "What a file cost to make",
      operationId: "getLibraryAssetCosts",
      parameters: [ASSET_ID, VERSION],
      responses: {
        ...ok("Costs of the file", ref("LibraryAssetCosts")),
        ...ERRORS,
        ...NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/costs/unused": {
    get: {
      summary: "Files with no use on record",
      description:
        "A file is listed only when every use of the asked time was recorded and there was none. Files whose use cannot be told are counted in `not_known` instead. Nothing is deleted.",
      operationId: "listUnusedLibraryAssets",
      parameters: [
        param(
          "days",
          { type: "integer", minimum: 1, maximum: MAX_COST_DAYS, default: DEFAULT_UNUSED_DAYS },
          "Not opened, downloaded or read by a run for this many days",
        ),
        param("project", PROJECT_ID, "Only files of this project"),
        param(
          "limit",
          { type: "integer", minimum: 1, maximum: MAX_UNUSED_FILES, default: 50 },
          "Files listed, largest first",
        ),
      ],
      responses: { ...ok("Unused files", ref("LibraryUnused")), ...ERRORS, ...UNAVAILABLE },
    },
  },
  "/library/cost-alerts": {
    get: {
      summary: "Cost alerts and where they stand",
      description:
        "An alert only tells; it never stops a run (budgets do). The server also checks them by itself, about once an hour while runs are recorded, and notes in the activity log when a limit is passed. Needs the `usage` scope as well.",
      operationId: "listLibraryCostAlerts",
      responses: {
        ...ok("Alerts", {
          type: "object",
          required: ["alerts"],
          properties: { alerts: { type: "array", items: ref("LibraryCostAlert") } },
        }),
        ...ERRORS,
        ...UNAVAILABLE,
      },
    },
    post: {
      summary: "Create a cost alert",
      operationId: "createLibraryCostAlert",
      requestBody: jsonBody(
        { type: "object", required: ["name", "metric", "threshold"], properties: alertBody },
        ALERT_EXAMPLE,
      ),
      responses: {
        ...ok("The alert, without its present value", ref("LibraryCostAlert"), "201"),
        ...ERRORS,
        ...BODY_ERRORS,
        ...PROJECT_NOT_FOUND,
        "409": error("`limit_reached`: there are too many alerts"),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/cost-alerts/{id}": {
    patch: {
      summary: "Change a cost alert",
      operationId: "updateLibraryCostAlert",
      parameters: [pathId("alr")],
      requestBody: jsonBody({ type: "object", properties: alertBody }, { threshold: 80 }),
      responses: {
        ...ok("The alert, without its present value", ref("LibraryCostAlert")),
        ...ERRORS,
        ...BODY_ERRORS,
        ...ALERT_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
    delete: {
      summary: "Delete a cost alert",
      operationId: "deleteLibraryCostAlert",
      parameters: [pathId("alr")],
      responses: {
        ...ok("Deleted", {
          type: "object",
          properties: { deleted: { type: "boolean" }, id: { type: "string" } },
        }),
        ...ERRORS,
        ...ALERT_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/storage-rate": {
    put: {
      summary: "Set what storage costs in the connected bucket",
      description: "Used for the storage estimates only.",
      operationId: "setLibraryStorageRate",
      requestBody: jsonBody(
        {
          type: "object",
          required: ["usd_per_gb_month"],
          properties: {
            usd_per_gb_month: {
              ...nullable("number"),
              minimum: 0,
              maximum: 100,
              description: "null: back to the provider's list price, where one is known",
            },
          },
        },
        { usd_per_gb_month: 0.0185 },
      ),
      responses: {
        ...ok("The price used now", ref("LibraryStorageRate")),
        ...ERRORS,
        ...BODY_ERRORS,
        "409": error("`storage_not_configured`: no output storage is set up"),
        ...UNAVAILABLE,
      },
    },
  },
};

const file: Json = {
  type: "object",
  properties: {
    id: { type: "string" },
    ref: { type: "string" },
    name: { type: "string" },
    kind: { type: "string", enum: [...MEDIA_KINDS] },
    project_id: nullable("string"),
    versions: { type: "integer" },
    bytes: { type: "integer" },
    monthly_usd: maybe("Estimated price of its space for a month; null: price not known"),
    evidence: {
      type: "object",
      properties: {
        created_at: time,
        last_used_at: { ...nullable("string"), description: "The last use before that time" },
        uses_recorded: { type: "integer", const: 0 },
        no_use_since: time,
      },
    },
  },
};

export const COST_SCHEMAS: Record<string, Json> = {
  LibraryCost: { type: "object", required: Object.keys(costFields), properties: costFields },
  LibraryStorageCost: {
    type: "object",
    description: "Estimate. Free allowances and requests to the bucket are not in it",
    properties: {
      files: count("Files kept now"),
      bytes: count("Bytes kept now, all versions"),
      gb_months: amount("Gigabytes (10^9 bytes) times months of 30 days in the period"),
      estimated_usd: maybe("For the period; null: no price is known"),
      monthly_usd: maybe("For a month at the present size; null: no price is known"),
      partly_unknown: {
        type: "boolean",
        description: "Some of it is in a bucket without a known price and not in the amounts",
      },
    },
  },
  LibraryStorageRate: {
    type: "object",
    properties: {
      bucket: { type: "string" },
      usd_per_gb_month: maybe("null: not known; set one to get an estimate"),
      source: {
        type: "string",
        enum: ["set", "list_price", "unknown"],
        description: "`set`: entered for this account. `list_price`: from the provider's page",
      },
      source_url: nullable("string"),
      checked: { ...nullable("string"), description: "Day the list price was read" },
    },
  },
  LibraryPrice: {
    type: "object",
    description: "Where some of the amounts come from",
    properties: {
      kind: { type: "string", enum: ["settled", "estimated"] },
      source: {
        ...nullable("string"),
        description:
          "`provider`: reported by the provider. `bill`: entered as billed. Otherwise the price list an estimate used",
      },
      version: nullable("string"),
      date: nullable("string"),
      runs: { type: "integer" },
    },
  },
  LibraryCosts: {
    type: "object",
    required: ["currency", "period", "by", "totals", "rows", "coverage"],
    properties: {
      currency: CURRENCY,
      period: { type: "object", properties: { from: time, to: time } },
      by: { type: "string", enum: [...COST_GROUPS] },
      project: nullable("string"),
      totals: {
        allOf: [
          ref("LibraryCost"),
          { type: "object", properties: { storage: ref("LibraryStorageCost") } },
        ],
      },
      work: {
        type: "array",
        description: "The same total by what the runs did",
        items: {
          allOf: [
            ref("LibraryCost"),
            { type: "object", properties: { work: { type: "string", enum: [...COST_WORK] } } },
          ],
        },
      },
      rows: {
        type: "array",
        description: "Highest known cost first",
        items: {
          allOf: [
            ref("LibraryCost"),
            {
              type: "object",
              properties: {
                key: {
                  ...nullable("string"),
                  description: "Id or name; null: none, such as files in no project",
                },
                name: nullable("string"),
                ref: { type: "string", description: "Files only" },
                kind: { ...nullable("string"), description: "Files only" },
                project_id: { ...nullable("string"), description: "Files only" },
                files: count("Files of the library these runs were spent on"),
                storage: ref("LibraryStorageCost"),
              },
            },
          ],
        },
      },
      rest: {
        description: "Rows beyond `limit`, added up; null when there are none",
        anyOf: [
          {
            allOf: [
              ref("LibraryCost"),
              { type: "object", properties: { groups: { type: "integer" } } },
            ],
          },
          { type: "null" },
        ],
      },
      without_file: {
        type: "object",
        description: "Part of `totals` that belongs to no file of the library",
        properties: {
          not_in_library: {
            ...ref("LibraryCost"),
            description: "Outputs that never reached it, such as files too large to store",
          },
          no_output: {
            ...ref("LibraryCost"),
            description: "Runs that made no file, such as failed ones",
          },
        },
      },
      prices: { type: "array", items: ref("LibraryPrice") },
      storage_rates: { type: "array", items: ref("LibraryStorageRate") },
      coverage: {
        type: "object",
        description: "How complete the report is",
        properties: {
          history: {
            type: "string",
            enum: ["complete", "partial"],
            description:
              "`partial`: costs are missing, because files of the period were made by runs without a receipt or the report is cut off",
          },
          ledger_since: { ...nullable("string"), description: "Oldest run on record" },
          files_without_receipt: count("Files of the period whose run is not in the ledger"),
          files_without_run: count(
            "Files of the period nobody recorded a run for, such as uploads",
          ),
          truncated: { type: "boolean", description: "Too many runs: ask for a shorter period" },
        },
      },
    },
  },
  LibraryAssetCosts: {
    type: "object",
    properties: {
      currency: CURRENCY,
      id: { type: "string" },
      version: { type: "integer" },
      name: { type: "string" },
      own: { ...ref("LibraryCost"), description: "Its part of the run that made it" },
      run: {
        type: ["object", "null"],
        description: "null: nobody recorded how it was made, as for an upload",
        properties: {
          id: { type: "string" },
          files: count("Files this run made"),
          noted_usd: maybe("Cost of the whole run the library noted when it ended"),
        },
      },
      sources: {
        allOf: [ref("LibraryCost"), { type: "object", properties: { files: { type: "integer" } } }],
        description: "The parts of the files it was made from, each file version once",
      },
      total: {
        ...ref("LibraryCost"),
        description:
          "Own part and sources. Files that share a source both contain it, so never add these up; use `GET /library/costs`",
      },
      enrichment: {
        ...ref("LibraryCost"),
        description: "Describing it afterwards, such as a transcript; not in `total`",
      },
      runs_without_receipt: count("Runs behind it the ledger does not have"),
      truncated: { type: "boolean", description: "It has more history than was followed" },
      prices: { type: "array", items: ref("LibraryPrice") },
    },
  },
  LibraryUnused: {
    type: "object",
    properties: {
      days: { type: "integer" },
      watched_since: { ...time, description: "Uses are recorded from then on" },
      unused: {
        type: "object",
        properties: {
          files: { type: "integer" },
          bytes: { type: "integer" },
          monthly_usd: nullable("number"),
        },
      },
      in_use: count("Files used in that time"),
      not_known: {
        type: "object",
        description:
          "Files whose use cannot be told. `too_new`: not there for the whole time and a week more, as long as a link may live. `not_watched`: uses were not recorded yet. `public`: the bucket is open to the web. `disconnected`: in another bucket than the connected one",
        properties: Object.fromEntries(UNUSED_DOUBTS.map((name) => [name, { type: "integer" }])),
      },
      files: { type: "array", items: file },
    },
  },
  LibraryCostAlert: {
    type: "object",
    required: ["id", "name", "metric", "project_id", "days", "threshold", "created_at"],
    properties: {
      id: { type: "string" },
      ...alertBody,
      created_at: time,
      crossed_at: {
        ...nullable("string"),
        description:
          "When the server first found it passed; null when it was not at the last check",
      },
      value: maybe("Only when listed. null: it cannot be told"),
      state: {
        type: "string",
        enum: ["crossed", "ok", "not_known"],
        description:
          "Only when listed. `not_known`: below the limit as far as anybody knows, but some costs, prices or runs are missing",
      },
    },
  },
};
