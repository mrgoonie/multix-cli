/** Parameters and errors shared by the OpenAPI operations of the media library. */

import { type Json, ref } from "./openapi-helpers.js";

export const nullable = (type: string): Json => ({ type: [type, "null"] });
export const error = (description: string): Json => ({
  description,
  content: { "application/json": { schema: ref("Error") } },
});

export const UNAVAILABLE: Json = { "503": { $ref: "#/components/responses/Unavailable" } };
export const NOT_FOUND: Json = {
  "404": error("`not_found`: no such file in this account's library"),
};
export const STORAGE_ERRORS: Json = {
  "409": error(
    "`storage_not_configured`: no output storage is set up. `storage_disconnected`: the file is in a bucket that is no longer connected",
  ),
  "502": error("`storage_error`: the bucket did not answer or refused the saved credentials"),
};

export const ASSET_ID: Json = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", pattern: "^med_[0-9a-f]{32}$" },
  description: "File id, as in `multix://media/<id>`; it never changes",
};

export const param = (name: string, schema: Json, description: string): Json => ({
  name,
  in: "query",
  required: false,
  schema,
  description,
});
export const filterText = { type: "string", maxLength: 128 };

/** Which version of a file to read. */
export const VERSION: Json = param(
  "version",
  { type: "integer", minimum: 1 },
  "A version of the file; the current one when left out",
);

export const pathId = (prefix: string): Json => ({
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", pattern: `^${prefix}_[0-9a-f]{32}$` },
});
/** Name of a folder, project or collection. */
export const NAME: Json = { type: "string", maxLength: 80 };
