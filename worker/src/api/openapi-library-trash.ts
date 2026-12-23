/** OpenAPI of the trash, its rules, cleanups, duplicates and missing files. */

import { DEFAULT_ASSET_PAGE, MAX_ASSET_PAGE } from "../library/library-index.js";
import { BACKFILL_STATES } from "../library/library-types.js";
import {
  CLEANUP_REASONS,
  DEFAULT_SCOPE,
  DEFAULT_TRASH_DAYS,
  KEPT_REASONS,
  MAX_CLEANUP_FILES,
  MAX_DUPLICATE_FILES,
  MAX_MISSING_LISTED,
  MAX_POLICY_DAYS,
  MAX_PURGE_FILES,
  MAX_PURGE_OBJECTS,
  PURGE_BLOCKERS,
  TRASH_REASONS,
} from "../library/trash-types.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import { STORAGE_ERRORS, UNAVAILABLE, error, nullable, param } from "./openapi-library-parts.js";

const EXAMPLE_ID = "med_0123456789abcdef0123456789abcdef";
const PLAN_NOTE =
  "It is valid for an hour and only while nothing it was based on changes; otherwise `409 plan_changed`, and nothing is done.";

const ids = (max: number): Json => ({
  type: "array",
  minItems: 1,
  maxItems: max,
  items: { type: "string", description: "File id or `multix://media/` reference" },
});
const integer: Json = { type: "integer" };
const dateTime: Json = { type: "string", format: "date-time" };
const list = (items: Json, more: Json = {}): Json => ({ type: "array", items, ...more });
const plan = (description: string): Json => ({ type: "string", maxLength: 100, description });
const itemError: Json = {
  anyOf: [
    {
      type: "object",
      properties: { code: { type: "string" }, message: { type: "string" } },
    },
    { type: "null" },
  ],
};

const SCOPE: Json = {
  name: "scope",
  in: "path",
  required: true,
  schema: { type: "string", pattern: `^(${DEFAULT_SCOPE}|prj_[0-9a-f]{32})$` },
  description: `Project id, or \`${DEFAULT_SCOPE}\` for files whose project has no rules of its own and files in no project`,
};
const PROJECT_NOT_FOUND: Json = {
  "404": error("`project_not_found`: no such project in this account"),
};

export const TRASH_PATHS: Record<string, Json> = {
  "/library/trash": {
    get: {
      summary: "List the trash",
      description:
        "Newest first. Files in the trash are left out everywhere else, but keep their id, versions, details and stored objects. Nothing deletes them by itself, also not after `kept_until`.",
      operationId: "listLibraryTrash",
      parameters: [
        param("cursor", { type: "string", maxLength: 128 }, "`next_cursor` of the previous page"),
        param(
          "limit",
          { type: "integer", minimum: 1, maximum: MAX_ASSET_PAGE, default: DEFAULT_ASSET_PAGE },
          "Files per page",
        ),
      ],
      responses: {
        ...ok("One page", {
          type: "object",
          required: ["files", "next_cursor", "total"],
          properties: {
            files: list(ref("LibraryTrashedFile")),
            next_cursor: nullable("string"),
            total: { type: "object", properties: { files: integer, bytes: integer } },
          },
        }),
        ...ERRORS,
        ...UNAVAILABLE,
      },
    },
    post: {
      summary: "Move files to the trash",
      description:
        "Can be undone at any time with `/library/trash/restore`, and frees no space. Public links stop showing the files, and references to them stop working, until they are restored. `dry_run` only answers what has to do with each file.",
      operationId: "trashLibraryAssets",
      requestBody: jsonBody(
        {
          type: "object",
          required: ["ids"],
          properties: { ids: ids(MAX_ASSET_PAGE), dry_run: { type: "boolean", default: false } },
        },
        { ids: [EXAMPLE_ID], dry_run: true },
      ),
      responses: {
        ...ok("What happened to each file", {
          type: "object",
          required: ["dry_run", "trashed", "failed", "bytes", "results"],
          properties: {
            dry_run: { type: "boolean" },
            trashed: integer,
            failed: integer,
            bytes: { type: "integer", description: "What the files take up in the bucket" },
            results: list({
              type: "object",
              properties: {
                id: { type: "string" },
                ok: { type: "boolean" },
                asset: { anyOf: [ref("LibraryAsset"), { type: "null" }] },
                references: { anyOf: [ref("LibraryFileReferences"), { type: "null" }] },
                error: itemError,
              },
            }),
          },
        }),
        ...ERRORS,
        ...BODY_ERRORS,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/trash/restore": {
    post: {
      summary: "Restore files from the trash",
      description:
        "The same files come back: same id, versions, tags, folder, collections, links and history.",
      operationId: "restoreLibraryAssets",
      requestBody: jsonBody(
        { type: "object", required: ["ids"], properties: { ids: ids(MAX_ASSET_PAGE) } },
        { ids: [EXAMPLE_ID] },
      ),
      responses: {
        ...ok("What happened to each file", {
          type: "object",
          required: ["restored", "failed", "results"],
          properties: {
            restored: integer,
            failed: integer,
            results: list({
              type: "object",
              properties: {
                id: { type: "string" },
                ok: { type: "boolean" },
                asset: { anyOf: [ref("LibraryAsset"), { type: "null" }] },
                alias_dropped: {
                  type: "boolean",
                  description: "Another file of its project took its alias meanwhile",
                },
                error: {
                  ...itemError,
                  description:
                    "`not_in_trash`, or `purge_running`: it is being deleted for good right now",
                },
              },
            }),
          },
        }),
        ...ERRORS,
        ...BODY_ERRORS,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/policies": {
    get: {
      summary: "List the trash and draft rules",
      description:
        "The default first, then each project with rules of its own. A rule never deletes or moves a file by itself.",
      operationId: "listLibraryPolicies",
      responses: {
        ...ok("Rules", {
          type: "object",
          required: ["policies"],
          properties: { policies: list(ref("LibraryPolicy")) },
        }),
        ...ERRORS,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/policies/{scope}": {
    put: {
      summary: "Change the rules of a project or the default",
      description: "What is left out stays as it is.",
      operationId: "setLibraryPolicy",
      parameters: [SCOPE],
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            trash_days: { type: "integer", minimum: 1, maximum: MAX_POLICY_DAYS },
            draft_days: { type: ["integer", "null"], minimum: 1, maximum: MAX_POLICY_DAYS },
          },
        },
        { trash_days: 60, draft_days: 90 },
      ),
      responses: {
        ...ok("Rules", ref("LibraryPolicy")),
        ...ERRORS,
        ...BODY_ERRORS,
        ...PROJECT_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
    delete: {
      summary: "Remove the rules of a project, or reset the default",
      operationId: "resetLibraryPolicy",
      parameters: [SCOPE],
      responses: {
        ...ok("The rules that count for it now", ref("LibraryPolicy")),
        ...ERRORS,
        ...PROJECT_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/cleanup": {
    post: {
      summary: "Preview drafts to clean up, or move them to the trash",
      description: `Without \`plan\` it only answers which files the rules call drafts: files a command made that nobody marked, sorted or used for \`draft_days\`, and files marked rejected. Nothing counts as a draft while \`draft_days\` is null, the default. With the \`plan\` of that answer it moves exactly those files to the trash. ${PLAN_NOTE} It never runs by itself and never deletes. Files that a public link shows, a run read, a job or workflow under way may use, or whose bucket is not connected stay (\`kept\`). At most ${MAX_CLEANUP_FILES} files at once.`,
      operationId: "cleanUpLibrary",
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            project: {
              type: "string",
              description: `Only this project (id), or \`${DEFAULT_SCOPE}\`: only files the default rules count for`,
            },
            plan: plan("From the preview with the same `project`"),
          },
        },
        {},
      ),
      responses: {
        ...ok("Preview, or what was moved", ref("LibraryCleanup")),
        ...ERRORS,
        ...BODY_ERRORS,
        ...PROJECT_NOT_FOUND,
        "409": error(
          "`plan_changed`: preview again. `storage_not_configured`: no bucket is set up",
        ),
        "502": STORAGE_ERRORS["502"],
        ...UNAVAILABLE,
      },
    },
  },
  "/library/duplicates": {
    get: {
      summary: "Files with the same content",
      description:
        "Groups with the same SHA-256 and size, those that take the most extra room first. Files whose checksum is not known are only counted (`unchecked`).",
      operationId: "listLibraryDuplicates",
      parameters: [param("page", { type: "integer", minimum: 1, default: 1 }, "`next_page`")],
      responses: {
        ...ok("Groups", {
          type: "object",
          required: ["groups", "next_page", "unchecked"],
          properties: {
            groups: list({
              type: "object",
              properties: {
                sha256: { type: "string" },
                bytes: { type: "integer", description: "Size of one copy" },
                copies: integer,
                extra_bytes: { type: "integer", description: "All copies but one" },
                files: list(ref("LibraryAsset"), { maxItems: MAX_DUPLICATE_FILES }),
              },
            }),
            next_page: nullable("integer"),
            unchecked: integer,
          },
        }),
        ...ERRORS,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/check": {
    get: {
      summary: "Files the bucket no longer has",
      operationId: "getLibraryCheck",
      responses: {
        ...ok("The last check, and what is missing as far as is known", {
          type: "object",
          required: ["check", "missing"],
          properties: {
            check: { anyOf: [ref("LibraryCheck"), { type: "null" }] },
            missing: {
              type: "object",
              properties: {
                total: integer,
                files: list(ref("LibraryAsset"), { maxItems: MAX_MISSING_LISTED }),
              },
            },
          },
        }),
        ...ERRORS,
        ...UNAVAILABLE,
      },
    },
    post: {
      summary: "Compare the library with the bucket",
      description:
        "Lists the account's own folders of the bucket in the background and marks files whose object is gone, or back. It changes nothing in the bucket. An unfinished check continues.",
      operationId: "startLibraryCheck",
      responses: {
        ...ok("Started or continued", ref("LibraryCheck"), "202"),
        ...ERRORS,
        "409": STORAGE_ERRORS["409"],
        ...UNAVAILABLE,
      },
    },
  },
  "/library/purge": {
    post: {
      summary: "Preview deleting files of the trash for good, or do it",
      description: `Needs the \`library:purge\` scope, which no other scope includes. Without \`plan\` it only answers what would be deleted, what refers to it and what is in the way. With the \`plan\` of that answer it deletes every version of those files from the bucket and their entries from the library; **nothing can bring them back**. ${PLAN_NOTE} All files or none: anything in the way of one file stops the request before the first deletion. If the bucket fails half way, the rest is not touched, those files stay in the trash (\`failed\`), and nothing tries again by itself: ask for a new preview. Copies your bucket keeps itself (object versioning, backups) are not deleted. At most ${MAX_PURGE_FILES} files, or ${MAX_PURGE_OBJECTS} versions of several files, at once.`,
      operationId: "purgeLibraryAssets",
      requestBody: jsonBody(
        {
          type: "object",
          required: ["ids"],
          properties: {
            ids: ids(MAX_PURGE_FILES),
            skip_wait: {
              type: "boolean",
              default: false,
              description: "Also delete files before their `kept_until`",
            },
            plan: plan("From the preview with the same `ids` and `skip_wait`"),
          },
        },
        { ids: [EXAMPLE_ID] },
      ),
      responses: {
        ...ok("Preview, or what was deleted", ref("LibraryPurge")),
        ...ERRORS,
        ...BODY_ERRORS,
        "409": error(
          "`plan_changed`: preview again. `purge_blocked`: an object in the bucket is not the file any more; nothing was deleted. `storage_not_configured`: no bucket is set up",
        ),
        "502": STORAGE_ERRORS["502"],
        ...UNAVAILABLE,
      },
    },
  },
};

export const TRASH_SCHEMAS: Record<string, Json> = {
  LibraryFileReferences: {
    type: "object",
    description: "What else has to do with a file",
    properties: {
      public_links: list({ type: "string" }, { description: "Working links that show it" }),
      collections: list({ type: "string" }),
      used_by_runs: { type: "integer", description: "Runs that read it; what they made stays" },
      in_use: {
        type: "boolean",
        description:
          "A job or workflow under way, or the link of a recent upload, may still use it",
      },
      versions: integer,
      bytes: { type: "integer", description: "All its versions" },
    },
  },
  LibraryTrashedFile: {
    type: "object",
    required: ["asset", "trashed_at", "kept_until", "reason", "bytes", "versions", "purge_failed"],
    properties: {
      asset: ref("LibraryAsset"),
      trashed_at: dateTime,
      kept_until: {
        ...dateTime,
        description:
          "From then on `/library/purge` accepts it without `skip_wait`. Nothing deletes it by itself",
      },
      reason: { type: "string", enum: [...TRASH_REASONS] },
      bytes: integer,
      versions: integer,
      purge_failed: {
        type: "boolean",
        description:
          "An earlier try to delete it for good did not finish: try again, or restore it",
      },
    },
  },
  LibraryPolicy: {
    type: "object",
    required: ["scope", "project", "trash_days", "draft_days", "inherited"],
    properties: {
      scope: { type: "string", description: `Project id, or \`${DEFAULT_SCOPE}\`` },
      project: { ...nullable("string"), description: "Name of the project" },
      trash_days: {
        type: "integer",
        description: `Days a file stays in the trash before it can be deleted without \`skip_wait\` (${DEFAULT_TRASH_DAYS} unless changed)`,
      },
      draft_days: {
        ...nullable("integer"),
        description: "Days without use after which unmarked files count as drafts; null: never",
      },
      inherited: { type: "boolean", description: "This scope has no rules of its own" },
    },
  },
  LibraryCleanup: {
    type: "object",
    required: ["preview", "plan", "trashed", "bytes", "files", "kept", "more"],
    properties: {
      preview: { type: "boolean" },
      plan: { ...nullable("string"), description: "null: nothing to move" },
      trashed: integer,
      bytes: { type: "integer", description: "What the files take up; the trash frees nothing" },
      files: list({
        type: "object",
        properties: {
          asset: ref("LibraryAsset"),
          reason: { type: "string", enum: [...CLEANUP_REASONS] },
          bytes: integer,
        },
      }),
      kept: {
        type: "object",
        description: "Files the rules name that stay, by reason",
        properties: Object.fromEntries(KEPT_REASONS.map((reason) => [reason, integer])),
      },
      more: { type: "boolean", description: "There are more files; preview again after this one" },
    },
  },
  LibraryCheck: {
    type: "object",
    properties: {
      id: { type: "string" },
      state: {
        type: "string",
        enum: [...BACKFILL_STATES],
        description: "`paused`: stopped by an error; start it again to continue",
      },
      objects: { type: "integer", description: "Objects in the account's folders" },
      present: integer,
      found_again: { type: "integer", description: "Files that were missing and are back" },
      missing: integer,
      unknown_objects: { type: "integer", description: "Not in the library; left alone" },
      changed: { type: "integer", description: "Files whose object has another size now" },
      error: nullable("string"),
      started_at: dateTime,
      updated_at: dateTime,
    },
  },
  LibraryPurge: {
    type: "object",
    required: ["preview", "plan", "purged", "failed", "blocked", "bytes", "results"],
    properties: {
      preview: { type: "boolean" },
      plan: {
        ...nullable("string"),
        description: "null: something is in the way, or nothing is left to delete",
      },
      purged: integer,
      failed: {
        type: "integer",
        description: "Not deleted: still in the trash, or restored meanwhile",
      },
      blocked: integer,
      bytes: { type: "integer", description: "Freed; in a preview, what would be" },
      results: list({
        type: "object",
        properties: {
          id: { type: "string" },
          state: { type: "string", enum: ["ready", "blocked", "purged", "failed"] },
          file: { anyOf: [ref("LibraryTrashedFile"), { type: "null" }] },
          references: { anyOf: [ref("LibraryFileReferences"), { type: "null" }] },
          blockers: list({
            type: "object",
            properties: {
              code: { type: "string", enum: [...PURGE_BLOCKERS] },
              message: { type: "string" },
            },
          }),
        },
      }),
    },
  },
};
