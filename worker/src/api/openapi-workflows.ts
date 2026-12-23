/** OpenAPI paths and schemas of skill workflows. */

import { MAX_WORKFLOW_COST_USD } from "../skills/workflow-manager.js";
import {
  MAX_ACTIVE_RUNS,
  MAX_AUTHORIZATIONS,
  RUN_IDLE_EXPIRY_MS,
} from "../skills/workflow-store.js";
import { RECORD_SCHEMA } from "../skills/workflow-views.js";
import {
  BODY_ERRORS,
  ERRORS,
  type Json,
  SKILL_ERRORS,
  SKILL_NAME,
  jsonBody,
  ok,
  ref,
} from "./openapi-helpers.js";
import { REFERENCE_ERRORS } from "./openapi-library-references.js";

const WORKFLOW_RUN_ID = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string" },
  description: "Run id returned by POST /api/v1/workflow-runs",
};

const TERMS: Json = {
  max_cost_usd: { type: "number", minimum: 0, maximum: MAX_WORKFLOW_COST_USD },
  cost_policy: { type: "string", enum: ["strict", "estimate"] },
};

export const WORKFLOW_PATHS: Record<string, Json> = {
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
          description: "skill://private/<name>/SKILL.md or skill://team/<owner>/<name>/SKILL.md",
        },
      ],
      responses: {
        ...ok("Workflow", ref("Workflow")),
        ...ERRORS,
        ...SKILL_ERRORS,
      },
    },
  },
  "/workflows/plan": {
    post: {
      summary: "Plan a workflow run",
      description:
        "A dry run: every step after the matrix is laid out, with its command, provider, model, settings, dependencies, expected outputs and cost (`proven`, `estimated` or `unknown`), and the total. Nothing is sent to a provider and nothing is recorded. It works before you authorize the workflow; max_cost_usd and cost_policy then stand for the terms you consider. With an authorization, its terms apply unless you give others. `ok` says whether a run would start; otherwise `refused` says which step stands in the way and why. An unknown price is null, never 0.",
      operationId: "planWorkflow",
      requestBody: jsonBody(
        {
          type: "object",
          required: ["uri"],
          properties: { uri: { type: "string" }, inputs: { type: "object" }, ...TERMS },
        },
        {
          uri: "skill://private/storyboard/SKILL.md",
          inputs: { subject: "a red fox" },
          max_cost_usd: 2,
        },
      ),
      responses: {
        ...ok("Plan", ref("WorkflowPlan")),
        ...ERRORS,
        ...BODY_ERRORS,
        ...SKILL_ERRORS,
        "422": REFERENCE_ERRORS["422"],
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
            ...TERMS,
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
      description: `Starts the run and the steps that wait for no other: the first step of a version 1 workflow, every independent step of a version 2 graph up to its concurrency. A graph starts only when the price of all its steps fits the authorized cap and your budgets, which hold it until each step has run. 403 when your account has not authorized the served revision and digest. Each step is one job with the same command policy, caps, URL guard and cost checks as POST /jobs. Inputs that take a URL also take a library file as \`multix://media/med_…\` or \`@project/alias\`; every step reads the version the file had when the run started. A run advances when it is read: poll GET /workflow-runs/{id}. 429 \`busy\` with ${MAX_ACTIVE_RUNS} runs active. Starting a run, or listing runs, first fails every running run that has not advanced for ${RUN_IDLE_EXPIRY_MS / 3_600_000} hours (error \`expired: …\`) and cancels its job, freeing its slot; reading such a run does the same to it.`,
      operationId: "startWorkflowRun",
      parameters: [
        {
          name: "Idempotency-Key",
          in: "header",
          required: false,
          schema: { type: "string", maxLength: 200 },
          description: "The same as idempotency_key in the body, which wins if both are sent",
        },
      ],
      requestBody: jsonBody(
        {
          type: "object",
          required: ["uri"],
          properties: {
            uri: { type: "string" },
            inputs: { type: "object" },
            idempotency_key: {
              type: "string",
              maxLength: 200,
              description:
                "Your own unique id for this start. The same key with the same uri, inputs and reuse answers with the run it started; with others it is a 409",
            },
            reuse: {
              type: "boolean",
              default: false,
              description:
                "Version 2 only: use the stored result of an equal earlier step instead of paying again. Needs the library:read scope",
            },
          },
        },
        { uri: "skill://private/storyboard/SKILL.md", inputs: { subject: "a red fox" } },
      ),
      responses: {
        ...ok("Started", ref("WorkflowRun"), "201"),
        ...ok("The run an earlier request with the same key started", ref("WorkflowRun")),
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
        "Advances the run first: collects the outputs of finished steps and starts the steps that waited for them.",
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
      description:
        "Stops the run and the jobs of its running steps. Finished steps keep their outputs.",
      operationId: "cancelWorkflowRun",
      responses: {
        ...ok("Run", ref("WorkflowRun")),
        ...ERRORS,
        ...SKILL_ERRORS,
      },
    },
  },
  "/workflow-runs/{id}/record": {
    parameters: [WORKFLOW_RUN_ID],
    get: {
      summary: "Record of a run",
      description:
        "What the run did, for keeping: manifest digest, and per step the provider, model, CLI version, input and output hashes, provider receipt ids, cost, library files and the steps it read from. Holds no keys, no signed links and no command output. Does not advance the run. `library: not_available` means library ids could not be read (no library, or a key without library:read), not that there are none.",
      operationId: "getWorkflowRunRecord",
      responses: {
        ...ok("Record", ref("WorkflowRunRecord")),
        ...ERRORS,
        ...SKILL_ERRORS,
      },
    },
  },
};

/** What a job of the step may have cost: `unknown` when nobody can tell yet. */
const CHARGE: Json = { type: ["string", "null"], enum: ["none", "charged", "unknown", null] };
const USD: Json = { type: ["number", "null"] };
const TEXT: Json = { type: ["string", "null"] };
const NAMES: Json = { type: "array", items: { type: "string" } };
const COST_STATUS: Json = { type: "string", enum: ["proven", "estimated", "unknown"] };

export const WORKFLOW_SCHEMAS: Record<string, Json> = {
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
      manifest_version: {
        type: "integer",
        const: 2,
        description: "Version 2 only, as are matrix, concurrency, on_failure and expanded_steps",
      },
      matrix: { type: "object" },
      concurrency: { type: "integer" },
      on_failure: { type: "string", enum: ["stop", "continue"] },
      expanded_steps: { type: "array", items: { type: "object" } },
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
  WorkflowPlan: {
    type: "object",
    properties: {
      plan_only: { type: "boolean", const: true },
      uri: { type: "string" },
      revision: { type: "integer" },
      digest: { type: "string" },
      manifest_version: { type: "integer", enum: [1, 2] },
      authorized: { type: "boolean" },
      concurrency: { type: "integer" },
      on_failure: { type: "string", enum: ["stop", "continue"] },
      steps: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            step: { type: "string", description: "The step in the manifest" },
            matrix: { type: "object", description: "Matrix values of this copy" },
            depends_on: NAMES,
            command: { type: "string" },
            provider: TEXT,
            model: TEXT,
            config: {
              type: ["object", "null"],
              description: "Arguments, options, applied defaults and CLI version, without keys",
            },
            expected_outputs: { type: ["array", "null"], items: { type: "string" } },
            route: { type: "object" },
            cost: {
              type: "object",
              properties: {
                status: COST_STATUS,
                expected_usd: USD,
                high_usd: USD,
                reason: { type: "string" },
              },
            },
            refused: { type: "object" },
          },
        },
      },
      cost: {
        type: "object",
        properties: {
          known_usd: { type: "number", description: "Steps with a proven price" },
          estimated_usd: { type: "number", description: "Steps with an estimated price" },
          unknown_steps: NAMES,
          expected_usd: USD,
          high_usd: { ...USD, description: "Null when any step's price is unknown" },
          max_cost_usd: USD,
          cost_policy: { type: "string", enum: ["strict", "estimate"] },
        },
      },
      ok: { type: "boolean" },
      refused: {
        type: "object",
        properties: { step: TEXT, code: { type: "string" }, message: { type: "string" } },
      },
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
      manifest_version: {
        type: "integer",
        const: 2,
        description: "Version 2 only, as are the fields down to unresolved_steps",
      },
      trace_id: {
        type: "string",
        description: "Groups the run's jobs in the usage ledger and the library",
      },
      running_steps: NAMES,
      concurrency: { type: "integer" },
      on_failure: { type: "string", enum: ["stop", "continue"] },
      reuse: { type: "boolean" },
      result: {
        type: "object",
        properties: {
          succeeded: { type: "integer" },
          failed: { type: "integer" },
          canceled: { type: "integer" },
          skipped: { type: "integer" },
          partial: { type: "boolean" },
        },
      },
      unresolved_steps: {
        ...NAMES,
        description:
          "Steps that may have cost money without a clear answer; check their jobs before paying for them again",
      },
      steps: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            command: { type: "string" },
            status: {
              type: "string",
              enum: [
                "pending",
                "starting",
                "running",
                "succeeded",
                "failed",
                "timed_out",
                "canceled",
                "skipped",
              ],
            },
            job_id: { type: ["string", "null"] },
            outputs: { type: "array", items: { type: "object" } },
            estimate_usd: { type: ["number", "null"] },
            error: { type: "string" },
            note: { type: "string" },
            step: { type: "string" },
            matrix: { type: "object" },
            depends_on: NAMES,
            provider: TEXT,
            model: TEXT,
            attempt: { type: "integer" },
            planned_usd: USD,
            actual_usd: USD,
            charge: CHARGE,
            routes: { type: "array", items: { type: "object" } },
            reuse: { type: "object" },
          },
        },
      },
      max_cost_usd: { type: ["number", "null"] },
      spent_usd: {
        type: "number",
        description:
          "Sum of the started steps' price ceilings (version 1: only under max_cost_usd)",
      },
      error: { type: "string" },
      replayed: { type: "boolean", description: "The idempotency key had started this run before" },
      created_at: { type: "string", format: "date-time" },
      updated_at: { type: "string", format: "date-time" },
    },
  },
  WorkflowRunRecord: {
    type: "object",
    properties: {
      schema: { type: "string", const: RECORD_SCHEMA },
      run_id: { type: "string" },
      trace_id: { type: "string" },
      status: { type: "string", enum: ["running", "succeeded", "failed", "canceled"] },
      workflow: {
        type: "object",
        description: "uri, owner, skill, revision, digest, manifest_version",
      },
      authorization_id: { type: "string" },
      inputs: { type: "object", description: "Links without their query" },
      inputs_sha256: { type: "string" },
      library_files: { type: "array", items: { type: "object" } },
      library: { type: "string", enum: ["read", "not_available"] },
      steps: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            step: { type: "string" },
            matrix: { type: "object" },
            depends_on: NAMES,
            status: { type: "string" },
            command: { type: "string" },
            provider: TEXT,
            model: TEXT,
            cli_version: { type: "string" },
            job_id: TEXT,
            attempt: { type: "integer" },
            request_sha256: TEXT,
            reads: {
              type: "array",
              items: { type: "object" },
              description: "Outputs of earlier steps it read, by hash",
            },
            outputs: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  bytes: { type: "integer" },
                  sha256: TEXT,
                  asset_id: TEXT,
                  version: { type: ["integer", "null"] },
                },
              },
            },
            receipt_ids: NAMES,
            estimate_usd: USD,
            actual_usd: USD,
            charge: CHARGE,
            reused_from: { type: "string" },
            routes: { type: "array", items: { type: "object" } },
            error: { type: "string" },
          },
        },
      },
      edges: {
        type: "array",
        items: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } } },
      },
      cost: { type: "object" },
      error: { type: "string" },
      created_at: { type: "string", format: "date-time" },
      updated_at: { type: "string", format: "date-time" },
    },
  },
};
