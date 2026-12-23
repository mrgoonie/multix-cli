/**
 * MCP tool for the trash of the media library, its rules, cleanups,
 * duplicates and missing files. Everything it changes can be undone:
 * deleting files for good is not offered to MCP clients at all.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { RunToolFn } from "../jobs/job-tools.js";
import { toolInput } from "../jobs/tool-input-schema.js";
import { DEFAULT_ASSET_PAGE, MAX_ASSET_PAGE } from "./library-index.js";
import type { LibraryToolsContext } from "./library-tools.js";
import { trashTarget } from "./library-trash.js";
import { DEFAULT_TRASH_DAYS, MAX_POLICY_DAYS } from "./trash-types.js";

const ACTIONS = [
  "list",
  "trash",
  "restore",
  "cleanup",
  "duplicates",
  "check",
  "start_check",
  "policies",
  "set_policy",
  "reset_policy",
] as const;

const days = z.number().int().min(1).max(MAX_POLICY_DAYS);

export function registerTrashTool(
  server: McpServer,
  { library: { trash }, record }: LibraryToolsContext,
  runTool: RunToolFn,
): void {
  server.registerTool(
    "multix_library_trash",
    {
      title: "Trash and cleanup of the multix media library",
      description:
        "Trash and cleanup of your media library. Files in the trash keep their id and stay in the bucket; restore brings the same file back. This tool cannot delete a file for good: only the user can, in the dashboard or with an API key made for it, so say that when asked to free space. list: files in the trash, newest first; kept_until says from when the user may delete one without waiting; nothing is deleted by itself. trash: move files there (ids); call it with dry_run = true first and tell the user about public_links, collections and used_by_runs, since links stop showing the file and references to it stop working. restore: take files out again (ids). cleanup: without plan, a preview of the drafts the rules find (files nobody marked or used for draft_days, and rejected ones) and why others stay; show it to the user, and only when they agree call it again with that plan and the same project, which moves exactly those files to the trash. plan_changed = something changed since: preview again. duplicates: files with the same content, the largest waste first; ask the user which to keep, since each may have its own name, tags and history. check: files the bucket no longer has, and the last check; start_check: compare the library with the bucket in the background. policies: how long files stay in the trash and what counts as a draft, by project; set_policy, reset_policy: change that when the user asks.",
      inputSchema: toolInput({
        action: z.enum(ACTIONS),
        ids: z
          .array(z.string().max(512))
          .min(1)
          .max(MAX_ASSET_PAGE)
          .optional()
          .describe("trash, restore: file ids or references"),
        dry_run: z.boolean().optional().describe("trash: only say what refers to the files"),
        project: z
          .string()
          .max(64)
          .optional()
          .describe(
            "cleanup, set_policy, reset_policy: project id, or default = files whose project has no rules of its own; cleanup without it covers everything",
          ),
        plan: z.string().max(100).optional().describe("cleanup: plan of the preview, to do it"),
        trash_days: days
          .optional()
          .describe(`set_policy: days in the trash (${DEFAULT_TRASH_DAYS} unless changed)`),
        draft_days: z
          .union([days, z.literal("none")])
          .optional()
          .describe(
            "set_policy: days without use after which unmarked files are drafts; none = never",
          ),
        cursor: z.string().max(128).optional().describe("list: next_cursor of the previous page"),
        page: z.number().int().min(1).optional().describe("duplicates: next_page"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_ASSET_PAGE)
          .optional()
          .describe(`list: files per page (default ${DEFAULT_ASSET_PAGE})`),
      }),
      annotations: {
        readOnlyHint: false,
        // Files leave the library, though they can be brought back.
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ action, project, ...input }) =>
      runTool("multix_library_trash", { action }, async () => {
        switch (action) {
          case "list":
            return trash.list(input);
          case "trash": {
            const answer = await trash.add(input);
            if (answer.trashed) await record("library.trashed", trashTarget(answer));
            return answer;
          }
          case "restore": {
            const answer = await trash.restore(input);
            if (answer.restored) await record("library.restored", trashTarget(answer));
            return answer;
          }
          case "cleanup": {
            const answer = await trash.cleanup({ project, plan: input.plan });
            if (answer.trashed) await record("library.cleaned", `${answer.trashed} files`);
            return answer;
          }
          case "duplicates":
            return trash.duplicates(input);
          case "check":
            return trash.check();
          case "start_check": {
            const run = await trash.startCheck();
            await record("library.checked", run.id);
            return run;
          }
          case "policies":
            return trash.policies();
          case "set_policy": {
            const policy = await trash.setPolicy(project, input);
            await record("library.policy_changed", policy.scope);
            return policy;
          }
          case "reset_policy": {
            const policy = await trash.resetPolicy(project);
            await record("library.policy_changed", policy.scope);
            return policy;
          }
        }
      }),
  );
}
