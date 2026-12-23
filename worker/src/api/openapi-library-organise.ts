/** OpenAPI paths and schemas for sorting and labelling library files: edits, tags and folders. */

import { MAX_EDIT_FILES } from "../library/library-organiser.js";
import { COLORS, MAX_RATING, REVIEW_STATES } from "../library/library-types.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import { UNAVAILABLE, error, nullable } from "./openapi-library-parts.js";

const FOLDER_ID: Json = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", pattern: "^fld_[0-9a-f]{32}$" },
};
const FOLDER_NOT_FOUND: Json = {
  "404": error("`folder_not_found`: no such folder in this account"),
};
const NAME_TAKEN = "`name_taken`: a folder with this name is already in the same place";
const tagArray: Json = { type: "array", maxItems: 30, items: { type: "string", maxLength: 40 } };

export const ORGANISE_PATHS: Record<string, Json> = {
  "/library/assets/edit": {
    post: {
      summary: "Change several files",
      description:
        "Applies the same changes to every file and answers with one result per file. A file that cannot be changed does not stop the others: repeat the request for the ids with `ok` false. Stored files are never moved or changed.",
      operationId: "editLibraryAssets",
      requestBody: jsonBody(
        {
          type: "object",
          required: ["ids", "changes"],
          properties: {
            ids: {
              type: "array",
              minItems: 1,
              maxItems: MAX_EDIT_FILES,
              items: { type: "string" },
            },
            changes: ref("LibraryChanges"),
          },
        },
        {
          ids: ["med_0123456789abcdef0123456789abcdef"],
          changes: { review: "approved", add_tags: ["summer"] },
        },
      ),
      responses: {
        ...ok("One result per file", ref("LibraryEdit")),
        ...ERRORS,
        ...BODY_ERRORS,
        ...FOLDER_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/tags": {
    get: {
      summary: "List the tags in use",
      operationId: "listLibraryTags",
      responses: { ...ok("Tags, most used first", ref("LibraryTags")), ...ERRORS, ...UNAVAILABLE },
    },
  },
  "/library/folders": {
    get: {
      summary: "List folders",
      operationId: "listLibraryFolders",
      responses: { ...ok("All folders", ref("LibraryFolders")), ...ERRORS, ...UNAVAILABLE },
    },
    post: {
      summary: "Create a folder",
      description: "Folders sort files in the library only; nothing moves in the bucket.",
      operationId: "createLibraryFolder",
      requestBody: jsonBody(
        {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", maxLength: 80 },
            parent_id: nullable("string"),
          },
        },
        { name: "Campaigns" },
      ),
      responses: {
        ...ok("Folder", ref("LibraryFolder"), "201"),
        ...ERRORS,
        ...BODY_ERRORS,
        ...FOLDER_NOT_FOUND,
        "409": error(`${NAME_TAKEN}. \`limit_reached\`: too many folders`),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/folders/{id}": {
    patch: {
      summary: "Rename a folder",
      operationId: "updateLibraryFolder",
      parameters: [FOLDER_ID],
      requestBody: jsonBody(
        {
          type: "object",
          required: ["name"],
          properties: { name: { type: "string", maxLength: 80 } },
        },
        { name: "Campaigns 2026" },
      ),
      responses: {
        ...ok("Folder", ref("LibraryFolder")),
        ...ERRORS,
        ...BODY_ERRORS,
        ...FOLDER_NOT_FOUND,
        "409": error(NAME_TAKEN),
        ...UNAVAILABLE,
      },
    },
    delete: {
      summary: "Remove a folder",
      description: "The files and folders in it move one level up. No file is deleted.",
      operationId: "deleteLibraryFolder",
      parameters: [FOLDER_ID],
      responses: {
        ...ok("Removed", {
          type: "object",
          properties: { deleted: { type: "boolean" }, folder: ref("LibraryFolder") },
        }),
        ...ERRORS,
        ...FOLDER_NOT_FOUND,
        "409": error(
          "`name_taken`: a folder in it has the same name as one a level up; rename it first",
        ),
        ...UNAVAILABLE,
      },
    },
  },
};

export const ORGANISE_SCHEMAS: Record<string, Json> = {
  LibraryChanges: {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    properties: {
      name: {
        type: "string",
        description: "One file only; without an extension it keeps the one it has",
      },
      favorite: { type: "boolean" },
      rating: {
        type: ["integer", "null"],
        minimum: 0,
        maximum: MAX_RATING,
        description: "0 or null: no rating",
      },
      color: { type: ["string", "null"], enum: [...COLORS, "none", null] },
      review: { type: ["string", "null"], enum: [...REVIEW_STATES, "none", null] },
      folder_id: { type: ["string", "null"], description: "null: in no folder" },
      tags: { ...tagArray, description: "Replaces all tags" },
      add_tags: tagArray,
      remove_tags: tagArray,
    },
  },
  LibraryEdit: {
    type: "object",
    required: ["changed", "failed", "results"],
    properties: {
      changed: { type: "integer" },
      failed: { type: "integer" },
      results: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "ok", "asset", "error"],
          properties: {
            id: { type: "string" },
            ok: { type: "boolean" },
            asset: { anyOf: [ref("LibraryAsset"), { type: "null" }] },
            error: {
              anyOf: [
                {
                  type: "object",
                  properties: {
                    code: { type: "string", enum: ["not_found", "too_many_tags"] },
                    message: { type: "string" },
                  },
                },
                { type: "null" },
              ],
            },
          },
        },
      },
    },
  },
  LibraryFolder: {
    type: "object",
    required: ["id", "parent_id", "name", "files", "created_at"],
    properties: {
      id: { type: "string" },
      parent_id: nullable("string"),
      name: { type: "string" },
      files: { type: "integer", description: "Files directly in it" },
      created_at: { type: "string", format: "date-time" },
    },
  },
  LibraryFolders: {
    type: "object",
    required: ["folders"],
    properties: { folders: { type: "array", items: ref("LibraryFolder") } },
  },
  LibraryTags: {
    type: "object",
    required: ["tags"],
    properties: {
      tags: {
        type: "array",
        items: {
          type: "object",
          properties: { tag: { type: "string" }, files: { type: "integer" } },
        },
      },
    },
  },
};
