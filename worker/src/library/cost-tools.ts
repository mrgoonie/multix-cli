/** MCP tool about what library files cost; `multix_library_organize` changes alerts and prices. */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { RunToolFn } from "../jobs/job-tools.js";
import { toolInput } from "../jobs/tool-input-schema.js";
import {
  DEFAULT_COST_ROWS,
  DEFAULT_UNUSED_DAYS,
  MAX_COST_DAYS,
  MAX_COST_ROWS,
} from "./cost-input.js";
import { COST_GROUPS } from "./cost-types.js";
import type { LibraryService } from "./library-service.js";

export function registerCostTool(
  server: McpServer,
  library: LibraryService,
  runTool: RunToolFn,
): void {
  server.registerTool(
    "multix_library_costs",
    {
      title: "Costs of the multix media library",
      description:
        "What the files of your media library cost and take up, in USD. Read-only. report: costs of a period by asset, project, media_type, provider or model. A run's cost is split between its outputs once, however often they are reused, so rows, rest and without_file add up to totals. file: what one file (id) cost to make: own part, sources and total; never add up the totals of several files, use report. unused: files with no use on record, with the evidence; files whose use cannot be told are only counted in not_known. alerts: limits the user set and whether they are crossed. known_usd null or status unknown means nobody knows the cost: say so, never report 0. status partial or coverage.history partial means the real amount is higher than shown. Estimated amounts and all storage amounts are estimates: say so, and keep storage apart from spending. Never delete unused files unless the user asks.",
      inputSchema: toolInput({
        action: z.enum(["report", "file", "unused", "alerts"]),
        id: z.string().max(128).optional().describe("file: file id or reference"),
        version: z.number().int().min(1).optional().describe("file: this version of it"),
        by: z.enum(COST_GROUPS).optional().describe("report: grouping (default project)"),
        from: z
          .string()
          .max(40)
          .optional()
          .describe("report: first UTC date (default 30 days ago)"),
        to: z.string().max(40).optional().describe("report: last UTC date (default now)"),
        project_id: z.string().max(64).optional().describe("report, unused: only this project"),
        days: z
          .number()
          .int()
          .min(1)
          .max(MAX_COST_DAYS)
          .optional()
          .describe(`unused: without use for this long (default ${DEFAULT_UNUSED_DAYS})`),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_COST_ROWS)
          .optional()
          .describe(`report, unused: rows (default ${DEFAULT_COST_ROWS})`),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ action, id, version, project_id: project, ...query }) =>
      runTool("multix_library_costs", { action }, async () => {
        switch (action) {
          case "report":
            return library.costs.report({ ...query, project });
          case "file":
            return library.costs.ofFile(id, { version });
          case "unused":
            return library.watch.unused({ ...query, project });
          case "alerts":
            return library.watch.alerts();
        }
      }),
  );
}
