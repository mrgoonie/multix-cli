/**
 * MCP tool for public links to library files. Making or ending one needs a
 * permission the user gives on the consent page when the client connects, so
 * no client that was connected for something else can publish files.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { RunToolFn } from "../jobs/job-tools.js";
import { toolInput } from "../jobs/tool-input-schema.js";
import { LibraryError } from "./library-errors.js";
import {
  MAX_SHARE_PASSWORD_CHARS,
  MAX_SHARE_SECONDS,
  MAX_SHARE_TITLE_CHARS,
  MIN_SHARE_PASSWORD_CHARS,
  MIN_SHARE_SECONDS,
} from "./library-sharing.js";
import type { LibraryToolsContext } from "./library-tools.js";

export function registerShareTool(
  server: McpServer,
  { library, record, maySharePublicly }: LibraryToolsContext,
  runTool: RunToolFn,
): void {
  const permitted = (): void => {
    if (maySharePublicly) return;
    throw new LibraryError(
      "insufficient_scope",
      "This connection may not make or end public links. The user can disconnect this app in the dashboard, connect it again and allow public links on the consent page, or make the link in the dashboard",
    );
  };
  server.registerTool(
    "multix_library_share",
    {
      title: "Public links to library files",
      description:
        "Public links to files of your media library: whoever has the link can open the files without signing in. Files are private until a link is made; make one only when the user asked to publish exactly these files, and tell the user what the link shows. list: the links with their state, never the links themselves. create: a link to one file (id) or one collection (collection_id); the answer has the only copy of `url`, so give it to the user at once. Set expires_in_seconds unless the user wants a link without an end, and password when the user asks for one. A link keeps showing the version, or the files of the collection, it was made with; pinned = false makes it follow the file or the collection, including files added later. originals_public = true means the bucket also has a public address: anyone who knows the address of a file there can open it without the link and after it was revoked, so say so. revoke: end a link at once (id: shr_…); it cannot be turned on again. create and revoke need the user's permission for public links on this connection.",
      inputSchema: toolInput({
        action: z.enum(["list", "create", "revoke"]),
        id: z
          .string()
          .max(128)
          .optional()
          .describe("create: file id or reference; revoke: link id (shr_…)"),
        collection_id: z.string().max(64).optional().describe("create: a collection, not a file"),
        version: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("create: this version of the file instead of the current one"),
        title: z
          .string()
          .max(MAX_SHARE_TITLE_CHARS)
          .optional()
          .describe("create: heading visitors see; the name of the file or collection by default"),
        pinned: z
          .boolean()
          .optional()
          .describe("create: false = follow later changes (default true)"),
        password: z
          .string()
          .min(MIN_SHARE_PASSWORD_CHARS)
          .max(MAX_SHARE_PASSWORD_CHARS)
          .optional()
          .describe("create: visitors have to enter it"),
        expires_in_seconds: z
          .number()
          .int()
          .min(MIN_SHARE_SECONDS)
          .max(MAX_SHARE_SECONDS)
          .optional()
          .describe("create: such as 604800 for 7 days; without it the link has no end"),
      }),
      annotations: {
        readOnlyHint: false,
        // Revoking cannot be undone, and a link lets strangers read files.
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ action, id, ...input }) =>
      runTool("multix_library_share", { action }, async () => {
        switch (action) {
          case "list":
            return library.sharing.list();
          case "create": {
            permitted();
            const made = await library.sharing.create({ id, ...input });
            await record("library.shared", made.share.id);
            return made;
          }
          case "revoke": {
            permitted();
            const share = await library.sharing.revoke(id);
            await record("library.unshared", share.id);
            return { revoked: true, share };
          }
        }
      }),
  );
}
