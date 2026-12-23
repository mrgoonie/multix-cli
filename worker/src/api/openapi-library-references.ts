/** OpenAPI for library files as inputs of runs: references, pinned versions and compatible commands. */

import { TASKS } from "../../../src/capabilities/capability-types.js";
import { MEDIA_KINDS } from "../library/library-types.js";
import { ERRORS, type Json, ok, ref } from "./openapi-helpers.js";
import {
  ASSET_ID,
  NOT_FOUND,
  UNAVAILABLE,
  error,
  nullable,
  param,
} from "./openapi-library-parts.js";

/** What every request with references in its media inputs can answer. */
export const REFERENCE_ERRORS: Json = {
  "403": error(
    "`insufficient_scope`: the API key lacks a scope; library files in a run need `library:read`",
  ),
  "404": error("`not_found`: a reference names no file of this account"),
  "409": error(
    "`ambiguous_reference`: two projects are written alike. `storage_not_configured`, `storage_disconnected`: the bucket of a referenced file is not connected",
  ),
  "410": error("`file_missing`: a referenced file was deleted from the bucket"),
  "413": error("The request body, or a referenced file (`input_too_large`), is too large"),
  "422": error("`incompatible_media`: an input does not take this kind of file"),
};

export const REFERENCE_PATHS: Record<string, Json> = {
  "/library/resolve": {
    get: {
      summary: "Find the file a reference names",
      description:
        "`ref` is `multix://media/<id>`, `multix://media/<id>@<version>` or `@project/alias`. `pinned_ref` in the answer keeps naming the same version when the alias, the project or the file's current version change later.",
      operationId: "resolveLibraryReference",
      parameters: [
        { ...param("ref", { type: "string", maxLength: 512 }, "The reference"), required: true },
      ],
      responses: {
        ...ok("File", ref("LibraryReference")),
        ...ERRORS,
        ...NOT_FOUND,
        "409": error(
          "`ambiguous_reference`: two projects are written alike; name the project by id, as in `@prj_<id>/alias`",
        ),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/assets/{id}/actions": {
    get: {
      summary: "List the commands that take this file",
      description:
        "Commands with an input for this kind of file, those with saved provider keys first. Pass the file's `ref` in `inputs` or `options` (see `field`) of POST /jobs.",
      operationId: "listLibraryAssetActions",
      parameters: [
        ASSET_ID,
        param("task", { type: "string", enum: [...TASKS] }, "Only commands for this task"),
      ],
      responses: {
        ...ok("Commands", ref("LibraryActions")),
        ...ERRORS,
        ...NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
};

export const REFERENCE_SCHEMAS: Record<string, Json> = {
  LibraryReference: {
    type: "object",
    required: ["ref", "pinned_ref", "asset"],
    properties: {
      ref: { type: "string", description: "As given" },
      pinned_ref: { type: "string", description: "`multix://media/<id>@<version>`" },
      asset: ref("LibraryAsset"),
    },
  },
  LibraryActions: {
    type: "object",
    required: ["ref", "alias_ref", "kind", "actions"],
    properties: {
      ref: { type: "string" },
      alias_ref: nullable("string"),
      kind: { type: "string", enum: [...MEDIA_KINDS] },
      actions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            command: { type: "string" },
            input: { type: "string", description: "Option or positional that takes the file" },
            field: {
              type: "string",
              enum: ["inputs", "options"],
              description: "Field of the POST /jobs body the reference goes in",
            },
            required: { type: "boolean" },
            multiple: { type: "boolean" },
            tasks: { type: "array", items: { type: "string", enum: [...TASKS] } },
            has_keys: { type: "boolean", description: "The provider keys it needs are saved" },
            description: { type: "string" },
          },
        },
      },
    },
  },
  /** Library files a run read. */
  MediaInputs: {
    type: "array",
    description:
      "Library files the run read, pinned to the version they had when it was submitted. Absent when it read none",
    items: {
      type: "object",
      properties: {
        input: { type: "string" },
        ref: { type: "string", description: "As given" },
        pinned_ref: { type: "string" },
        asset_id: { type: "string" },
        version: { type: "integer" },
        name: { type: "string" },
      },
    },
  },
};
