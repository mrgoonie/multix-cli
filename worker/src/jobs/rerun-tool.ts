/** The MCP tool that makes a library file again (rerun.ts). */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COST_POLICIES, type CostPolicy } from "../../../src/budget/command-cost.js";
import type { Limits } from "../config.js";
import type { LibraryService } from "../library/library-service.js";
import { DEFAULT_WAIT_SECONDS, type JobToolsContext, MAX_WAIT_SECONDS } from "./job-runner.js";
import { type RunToolFn, idempotencyKeySchema } from "./job-tools.js";
import { previewRerun, startRerun } from "./rerun.js";
import { toolInput } from "./tool-input-schema.js";

const optionSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]);
const inputSchema = z.union([
  z.string().max(2048),
  z.array(z.string().max(2048)).max(50),
  z.null(),
]);

export function registerRerunTool(
  server: McpServer,
  jobs: JobToolsContext,
  library: LibraryService,
  limits: Limits,
  runTool: RunToolFn,
): void {
  server.registerTool(
    "multix_rerun",
    {
      title: "Make a library file again",
      description:
        "Run what made a library file again, with the same model, settings and input versions, changing only what you pass. The matching output becomes a new version of the file; earlier versions stay. It is a new paid run with the same price checks and budgets as multix_run. Call it with preview: true first: it starts nothing and returns the request, its price, and `problems`. A blocking problem (parameters nobody recorded, a value that was not kept, a missing input, a retired model) is never filled in for you: tell the user, and pass the value they choose in options, args or inputs. Problems that do not block say what differs from the first run.",
      inputSchema: toolInput({
        id: z.string().max(128).describe("File id or reference from multix_library"),
        preview: z.boolean().describe("true: only show what would run and cost; false: start it"),
        version: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Repeat the run of this version instead of the current one"),
        options: z
          .record(z.string(), optionSchema)
          .optional()
          .describe("Options to change, such as seed or model; null leaves one out"),
        args: z.array(z.string()).max(20).optional().describe("Replaces all positionals"),
        inputs: z
          .record(z.string(), inputSchema)
          .optional()
          .describe("Files to use instead, by input name: references or https URLs"),
        max_cost_usd: z.number().min(0).optional().describe("As in multix_run"),
        cost_policy: z.enum(COST_POLICIES as [string, ...string[]]).optional(),
        project: z.string().max(64).optional().describe("Label for usage reports and budgets"),
        wait_seconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).optional(),
        reuse: z
          .boolean()
          .optional()
          .describe("As in multix_run: hand out the stored result if nothing differs"),
        idempotency_key: idempotencyKeySchema,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ id, preview, version, options, args, inputs, ...run }) =>
      runTool("multix_rerun", { preview: String(preview) }, async () => {
        const changes = { version, options, args, inputs };
        const budget = {
          maxCostUsd: run.max_cost_usd,
          costPolicy: run.cost_policy as CostPolicy | undefined,
        };
        if (preview) {
          return { ...(await previewRerun(jobs, library, limits, id, changes, budget)) };
        }
        return startRerun(jobs, library, limits, id, changes, {
          ...budget,
          project: run.project,
          waitSeconds: run.wait_seconds ?? DEFAULT_WAIT_SECONDS,
          reuse: run.reuse,
          idempotencyKey: run.idempotency_key,
        });
      }),
  );
}
