/**
 * OpenAPI paths and schemas of the media library (library-api-handlers.ts).
 * openapi-document.ts merges them into the served document.
 */

import { DEFAULT_ASSET_PAGE, MAX_ASSET_PAGE } from "../library/library-index.js";
import { DOWNLOAD_LINK_SECONDS } from "../library/library-service.js";
import { ASSET_SOURCES, BACKFILL_STATES, MEDIA_KINDS } from "../library/library-types.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";

const nullable = (type: string): Json => ({ type: [type, "null"] });
const error = (description: string): Json => ({
  description,
  content: { "application/json": { schema: ref("Error") } },
});

const UNAVAILABLE: Json = { "503": { $ref: "#/components/responses/Unavailable" } };
const NOT_FOUND: Json = {
  "404": error("`not_found`: no such file in this account's library"),
};
const STORAGE_ERRORS: Json = {
  "409": error(
    "`storage_not_configured`: no output storage is set up. `storage_disconnected`: the file is in a bucket that is no longer connected",
  ),
  "502": error("`storage_error`: the bucket did not answer or refused the saved credentials"),
};

const ASSET_ID: Json = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", pattern: "^med_[0-9a-f]{32}$" },
  description: "File id, as in `multix://media/<id>`; it never changes",
};

const param = (name: string, schema: Json, description: string): Json => ({
  name,
  in: "query",
  required: false,
  schema,
  description,
});
const filterText = { type: "string", maxLength: 128 };

export const LIBRARY_PATHS: Record<string, Json> = {
  "/library": {
    get: {
      summary: "Library status",
      description:
        "Whether output storage is connected, how many files the library knows, which jobs are still being indexed, files a job made that are not in the bucket (`skipped_files`, with the reason) and the last scan for older files.",
      operationId: "getLibrary",
      responses: { ...ok("Status", ref("LibraryStatus")), ...ERRORS, ...UNAVAILABLE },
    },
  },
  "/library/assets": {
    get: {
      summary: "List and search files",
      description: `Newest first, at most ${MAX_ASSET_PAGE} per page. Pass \`next_cursor\` back as \`cursor\` for the next page. Details nobody recorded are null.`,
      operationId: "listLibraryAssets",
      parameters: [
        param(
          "q",
          { type: "string", maxLength: 200 },
          "Words that all appear in the file name, provider, model, command or project; case and accents are ignored",
        ),
        param("kind", { type: "string", enum: [...MEDIA_KINDS] }, "File family"),
        param("source", { type: "string", enum: [...ASSET_SOURCES] }, "How the file got here"),
        param("provider", filterText, "Exact provider name"),
        param("project", filterText, "Exact project label"),
        param("job_id", filterText, "Files of one job"),
        param(
          "limit",
          { type: "integer", minimum: 1, maximum: MAX_ASSET_PAGE, default: DEFAULT_ASSET_PAGE },
          "Files per page",
        ),
        param("cursor", filterText, "`next_cursor` of the previous page"),
      ],
      responses: { ...ok("One page", ref("LibraryPage")), ...ERRORS, ...UNAVAILABLE },
    },
  },
  "/library/assets/{id}": {
    get: {
      summary: "Read one file's details",
      operationId: "getLibraryAsset",
      parameters: [ASSET_ID],
      responses: { ...ok("File", ref("LibraryAsset")), ...ERRORS, ...NOT_FOUND, ...UNAVAILABLE },
    },
  },
  "/library/assets/{id}/download": {
    get: {
      summary: "Get a download link",
      description:
        "Checks that the file is still in the bucket and returns a fresh link to it. Anyone with the link can download the file until it expires, so do not log or publish it; ask again when it has expired.",
      operationId: "downloadLibraryAsset",
      parameters: [
        ASSET_ID,
        param(
          "expires_seconds",
          { type: "integer", minimum: 60, maximum: 604_800, default: DOWNLOAD_LINK_SECONDS },
          "How long the link works; the account's own link lifetime and the server's limit still apply",
        ),
      ],
      responses: {
        ...ok("Link", ref("LibraryDownload")),
        ...ERRORS,
        ...NOT_FOUND,
        ...STORAGE_ERRORS,
        "410": error("`file_missing`: the file was deleted from the bucket"),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/backfill": {
    get: {
      summary: "Progress of the scan for older files",
      operationId: "getLibraryBackfill",
      responses: {
        ...ok("Scan", ref("LibraryBackfill")),
        ...ERRORS,
        "404": error("`not_found`: no scan has run yet"),
        ...UNAVAILABLE,
      },
    },
    post: {
      summary: "Add files made before the library existed",
      description:
        "Reads the bucket in the background, only in this account's own folder of the current output directory, of the default one and of `directories`, and adds the job outputs it finds. Safe to repeat: known files are not added twice, and an unfinished scan continues where it stopped. With `dry_run` it only counts. Files that changed since they were added are listed in `conflict_samples` and left as they are.",
      operationId: "startLibraryBackfill",
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            dry_run: { type: "boolean", default: false },
            directories: {
              type: "array",
              maxItems: 5,
              items: { type: "string" },
              description: "Output directories used earlier",
            },
          },
        },
        { dry_run: true },
      ),
      responses: {
        ...ok("Started or continued", ref("LibraryBackfill"), "202"),
        ...ERRORS,
        ...BODY_ERRORS,
        "409": STORAGE_ERRORS["409"],
        ...UNAVAILABLE,
      },
    },
  },
};

const skippedFile: Json = {
  type: "object",
  properties: {
    job_id: { type: "string" },
    name: { type: "string" },
    bytes: { type: "integer" },
    reason: { type: "string", enum: ["too_large", "failed", "not_sent", "missing"] },
  },
};

export const LIBRARY_SCHEMAS: Record<string, Json> = {
  LibraryAsset: {
    type: "object",
    required: ["id", "ref", "name", "kind", "source", "bytes", "version", "created_at", "status"],
    properties: {
      id: { type: "string" },
      ref: { type: "string", description: "`multix://media/<id>`" },
      name: { type: "string" },
      kind: { type: "string", enum: [...MEDIA_KINDS] },
      mime: nullable("string"),
      bytes: { type: "integer" },
      sha256: nullable("string"),
      duration_s: nullable("number"),
      source: {
        type: "string",
        enum: [...ASSET_SOURCES],
        description:
          "`generated`: a job on this server. `synced`: sent by the CLI from a computer. `uploaded`: added by a person or agent",
      },
      version: { type: "integer" },
      created_at: { type: "string", format: "date-time" },
      indexed_at: { type: "string", format: "date-time" },
      status: {
        type: "string",
        enum: ["ready", "disconnected", "missing"],
        description:
          "`disconnected`: in a bucket that is no longer connected. `missing`: found deleted from the bucket",
      },
      public: {
        type: ["boolean", "null"],
        description:
          "True when the bucket is also served at a public URL, so anyone who has that URL can open the file; null when unknown",
      },
      origin: {
        type: "object",
        description: "Where the file came from; null where nobody recorded it",
        properties: {
          job_id: nullable("string"),
          command: nullable("string"),
          provider: nullable("string"),
          model: nullable("string"),
          project: nullable("string"),
        },
      },
    },
  },
  LibraryPage: {
    type: "object",
    required: ["assets", "next_cursor"],
    properties: {
      assets: { type: "array", items: ref("LibraryAsset") },
      next_cursor: nullable("string"),
    },
  },
  LibraryDownload: {
    type: "object",
    required: ["asset", "url", "expires_at"],
    properties: {
      asset: ref("LibraryAsset"),
      url: { type: "string", format: "uri" },
      expires_at: { type: "string", format: "date-time" },
    },
  },
  LibraryBackfill: {
    type: "object",
    properties: {
      id: { type: "string" },
      state: {
        type: "string",
        enum: [...BACKFILL_STATES],
        description: "`paused`: stopped by an error; start it again to continue",
      },
      dry_run: { type: "boolean" },
      directories: { type: "array", items: { type: "string" } },
      scanned: { type: "integer" },
      added: { type: "integer", description: "In a dry run: files that would be added" },
      existing: { type: "integer" },
      excluded: { type: "integer", description: "Files that are not job outputs" },
      conflicts: { type: "integer" },
      conflict_samples: {
        type: "array",
        maxItems: 50,
        items: {
          type: "object",
          properties: {
            key: { type: "string" },
            reason: { type: "string", enum: ["size_changed", "content_changed"] },
          },
        },
      },
      error: nullable("string"),
      started_at: { type: "string", format: "date-time" },
      updated_at: { type: "string", format: "date-time" },
    },
  },
  LibraryStatus: {
    type: "object",
    properties: {
      storage: {
        type: "object",
        properties: {
          configured: { type: "boolean" },
          bucket: nullable("string"),
          public: nullable("boolean"),
        },
      },
      assets: {
        type: "object",
        properties: {
          total: { type: "integer" },
          by_source: { type: "object", additionalProperties: { type: "integer" } },
        },
      },
      indexing: {
        type: "object",
        properties: {
          pending_jobs: { type: "integer" },
          failing_jobs: { type: "integer" },
          last_error: nullable("string"),
          skipped_files: { type: "array", maxItems: 50, items: skippedFile },
        },
      },
      backfill: { anyOf: [ref("LibraryBackfill"), { type: "null" }] },
      limits: {
        type: "object",
        properties: {
          max_page: { type: "integer" },
          download_link_seconds: { type: "integer" },
        },
      },
      schema_version: { type: "integer" },
      snapshot_format: { type: "string" },
    },
  },
};
