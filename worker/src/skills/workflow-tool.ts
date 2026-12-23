/**
 * multix_workflow: describe, price, start, read and cancel runs of a skill's
 * workflow (multix.workflow.json) over MCP (WorkflowManager). It cannot
 * authorize a workflow: the account does that over REST, so a model never
 * grants itself the right to run one.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { MultixError } from "../../../src/core/errors.js";
import { type RunToolFn, idempotencyKeySchema } from "../jobs/job-tools.js";
import { toolInput } from "../jobs/tool-input-schema.js";
import {
  MAX_WORKFLOW_COST_USD,
  type WorkflowContext,
  WorkflowError,
  WorkflowManager,
} from "./workflow-manager.js";
import { MAX_WORKFLOW_INPUTS, WORKFLOW_FILE } from "./workflow-manifest.js";
import { MAX_ACTIVE_RUNS, RUN_IDLE_EXPIRY_MS } from "./workflow-store.js";

const ACTIONS = ["describe", "plan", "run", "status", "record", "cancel", "list"] as const;

const REASON_CODES = {
  invalid: "INVALID_INPUT",
  not_found: "NOT_FOUND",
  not_authorized: "NOT_AUTHORIZED",
  conflict: "CONFLICT",
  busy: "BUSY",
  unavailable: "UNAVAILABLE",
} as const;

function required<T>(value: T | undefined, field: string, action: string): T {
  if (value === undefined) {
    throw new MultixError(
      `INVALID_INPUT: ${field} is required for action=${action}`,
      "INVALID_INPUT",
    );
  }
  return value;
}

export function registerWorkflowTool(server: McpServer, ctx: WorkflowContext, runTool: RunToolFn) {
  const manager = new WorkflowManager(ctx);

  server.registerTool(
    "multix_workflow",
    {
      title: "multix skill workflows",
      description: `Run a skill's workflow: the fixed multix CLI steps in its ${WORKFLOW_FILE}, each one a multix_run job with your saved keys, under the same caps and cost checks. describe (uri): the steps, inputs, revision and digest, and whether you authorized them. A run needs your authorization for exactly that revision and digest, which only you can give over REST (POST /api/v1/workflow-authorizations with a /dashboard API key that has the workflows:authorize scope); this tool cannot authorize, and a new revision needs a new authorization. plan (uri, inputs): a dry run that sends and records nothing: every step with its command, provider, model, settings, dependencies and expected outputs, its cost (proven, estimated or unknown) and the total; ok says whether it would start. Show the plan and its cost before you ask for an authorization or run it; an unknown cost is null, never 0. run (uri, inputs): start a run and the steps that wait for nothing. status (run_id): the run advances when read: it collects finished steps' outputs and starts the steps that waited for them; poll until succeeded, failed or canceled. A version 2 workflow is a graph whose independent steps run at the same time; result counts its steps, partial means some finished although the run did not succeed. unresolved_steps may have cost money without a clear answer: check their jobs and tell the user before running anything again. record (run_id): what was run for keeping: digest, models, hashes, receipts and which step read what. cancel (run_id) stops the run and its jobs. list: your runs and authorizations. At most ${MAX_ACTIVE_RUNS} active runs; a run that has not advanced for ${RUN_IDLE_EXPIRY_MS / 3_600_000} hours expires (fails) when it is read, runs are listed or a new one starts.`,
      inputSchema: toolInput({
        action: z.enum(ACTIONS),
        uri: z
          .string()
          .max(512)
          .optional()
          .describe(
            "Skill URI: skill://private/<name>/SKILL.md or skill://team/<owner>/<name>/SKILL.md",
          ),
        inputs: z
          .record(z.string().max(32), z.union([z.string(), z.number(), z.boolean()]))
          .optional()
          .describe(`Run inputs by name, as describe lists them (at most ${MAX_WORKFLOW_INPUTS})`),
        run_id: z.string().max(64).optional().describe("Run id returned by run"),
        max_cost_usd: z
          .number()
          .min(0)
          .max(MAX_WORKFLOW_COST_USD)
          .optional()
          .describe(
            "plan only: check the plan against this cap instead of your authorization's; a run always has the cap you authorized",
          ),
        cost_policy: z
          .enum(["strict", "estimate"])
          .optional()
          .describe("plan only: strict accepts proven prices only"),
        idempotency_key: idempotencyKeySchema.describe(
          "run only: your own unique id for this start. Repeating it with the same key and inputs answers with the run it started (replayed: true) instead of a second paid one",
        ),
        reuse: z
          .boolean()
          .optional()
          .describe(
            "run only, version 2: use the stored result of an equal earlier step instead of paying again. Leave it out to generate anew",
          ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) =>
      runTool("multix_workflow", { action: args.action }, async () => {
        const a = args.action;
        try {
          switch (a) {
            case "describe":
              return await manager.describe(required(args.uri, "uri", a));
            case "plan":
              return await manager.plan(required(args.uri, "uri", a), args.inputs, {
                max_cost_usd: args.max_cost_usd,
                cost_policy: args.cost_policy,
              });
            case "run":
              return await manager.start(required(args.uri, "uri", a), args.inputs, {
                idempotencyKey: args.idempotency_key,
                reuse: args.reuse,
              });
            case "record":
              return await manager.record(required(args.run_id, "run_id", a));
            case "status":
              return await manager.status(required(args.run_id, "run_id", a));
            case "cancel":
              return await manager.cancel(required(args.run_id, "run_id", a));
            case "list":
              return await manager.list();
          }
        } catch (error) {
          if (!(error instanceof WorkflowError)) throw error;
          const code = REASON_CODES[error.reason];
          // "busy:" is the prefix MCP clients read as retryable (see classifyToolError).
          const prefix = error.reason === "busy" ? "busy" : code;
          throw new MultixError(`${prefix}: ${error.message}`, code);
        }
      }),
  );
}
