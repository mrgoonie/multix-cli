/**
 * OpenAPI paths and schemas of the media library (library-api-handlers.ts).
 * openapi-document.ts merges them into the served document.
 */

import { DEFAULT_ASSET_PAGE, MAX_ASSET_PAGE } from "../library/library-index.js";
import { DOWNLOAD_LINK_SECONDS } from "../library/library-service.js";
import {
  ASSET_SOURCES,
  BACKFILL_STATES,
  COLORS,
  MAX_RATING,
  MEDIA_KINDS,
  REVIEW_STATES,
} from "../library/library-types.js";
import { MAX_UPLOAD_BYTES, UPLOAD_SOURCES } from "../library/upload-input.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import { AI_PATHS, AI_SCHEMAS } from "./openapi-library-ai.js";
import { ANALYSIS_PATHS, ANALYSIS_SCHEMAS } from "./openapi-library-analyses.js";
import { BACKUP_PATHS, BACKUP_SCHEMAS, BACKUP_STATUS } from "./openapi-library-backups.js";
import { COST_PATHS, COST_SCHEMAS } from "./openapi-library-costs.js";
import { FILTER_PARAMS } from "./openapi-library-filters.js";
import { GROUP_PATHS, GROUP_SCHEMAS } from "./openapi-library-groups.js";
import { LINEAGE_PATHS, LINEAGE_SCHEMAS } from "./openapi-library-lineage.js";
import { ORGANISE_PATHS, ORGANISE_SCHEMAS } from "./openapi-library-organise.js";
import {
  ASSET_ID,
  NOT_FOUND,
  STORAGE_ERRORS,
  UNAVAILABLE,
  VERSION,
  error,
  filterText,
  nullable,
  param,
} from "./openapi-library-parts.js";
import { REFERENCE_PATHS, REFERENCE_SCHEMAS } from "./openapi-library-references.js";
import { SEARCH_PATHS, SEARCH_SCHEMAS } from "./openapi-library-search.js";
import { SHARING_PATHS, SHARING_SCHEMAS } from "./openapi-library-sharing.js";
import { TRASH_PATHS, TRASH_SCHEMAS } from "./openapi-library-trash.js";

const UPLOAD_ID: Json = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", pattern: "^up_[0-9a-f]{32}$" },
};
const UPLOAD_NOT_FOUND: Json = {
  "404": error("`not_found`: no such upload in this account"),
};
const UPLOAD_EXPIRED: Json = {
  "410": error("`upload_expired`: the upload was given up; start it again"),
};
const UPLOAD_MISMATCH: Json = {
  "422": error(
    "`content_mismatch`: what arrived is not the announced file; it was not added. Start again",
  ),
};

const EDIT_ERRORS: Json = {
  "404": error(
    "`not_found`: no such file. `version_not_found`: the file has no such version. `folder_not_found`, `project_not_found`, `collection_not_found`: no such place to put it in",
  ),
};

export const LIBRARY_PATHS: Record<string, Json> = {
  ...ORGANISE_PATHS,
  ...GROUP_PATHS,
  ...REFERENCE_PATHS,
  ...ANALYSIS_PATHS,
  ...LINEAGE_PATHS,
  ...COST_PATHS,
  ...BACKUP_PATHS,
  ...AI_PATHS,
  ...SEARCH_PATHS,
  ...SHARING_PATHS,
  ...TRASH_PATHS,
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
      description: `Searches words and sends nothing anywhere. Newest first, at most ${MAX_ASSET_PAGE} per page. Pass \`next_cursor\` back as \`cursor\` for the next page. Details nobody recorded are null.`,
      operationId: "listLibraryAssets",
      parameters: [
        ...FILTER_PARAMS,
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
      parameters: [ASSET_ID, VERSION],
      responses: { ...ok("File", ref("LibraryAsset")), ...ERRORS, ...NOT_FOUND, ...UNAVAILABLE },
    },
    patch: {
      summary: "Change one file's name, labels or folder",
      description:
        "What is left out stays. The stored file keeps its place in the bucket, and its id and `ref` stay the same.",
      operationId: "updateLibraryAsset",
      parameters: [ASSET_ID],
      requestBody: jsonBody(ref("LibraryChanges"), { name: "Hero shot.png", rating: 5 }),
      responses: {
        ...ok("File", ref("LibraryAsset")),
        ...ERRORS,
        ...BODY_ERRORS,
        ...EDIT_ERRORS,
        "409": error(
          "`too_many_tags`: the file would have too many tags. `wrong_collection_kind`: files join a smart collection only by its filter. `alias_taken`: another file of the project has this alias. `alias_needs_project`: the file is in no project",
        ),
        ...UNAVAILABLE,
      },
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
        VERSION,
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
  "/library/uploads": {
    post: {
      summary: "Start an upload",
      description:
        "Announces a file and answers a link to send it to, straight to the account's bucket: `PUT` the bytes to `send.url` with exactly the headers of `send.headers`, then finish the upload. With `sha256`, a file the library already has is returned instead (`state` is `done`), and an interrupted upload of the same file continues. The link expires after an hour; an upload nobody finishes is removed about a day later.",
      operationId: "createLibraryUpload",
      requestBody: jsonBody(
        {
          type: "object",
          required: ["name", "bytes"],
          properties: {
            name: { type: "string", description: "File name; folders are ignored" },
            bytes: { type: "integer", minimum: 1, maximum: MAX_UPLOAD_BYTES },
            sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
            mime: { type: "string", description: "Taken from the name when left out" },
            source: { type: "string", enum: [...UPLOAD_SOURCES], default: "uploaded" },
            duration_s: { type: "number", minimum: 0 },
            command: filterText,
            provider: filterText,
            model: filterText,
            project: filterText,
            run_id: {
              type: "string",
              pattern: "^[A-Za-z0-9._-]{1,120}$",
              description:
                "Names the run on a computer that made the file; files with the same one belong together. It is kept as `cli_…`",
            },
            inputs: {
              type: "array",
              maxItems: 50,
              description: "Library files that run read, in order; needs `run_id`",
              items: {
                type: "object",
                required: ["input", "ref"],
                properties: {
                  input: { type: "string", description: "Option or positional it was given to" },
                  ref: { type: "string", description: "One version: `multix://media/med_…@2`" },
                },
              },
            },
          },
        },
        { name: "logo.png", bytes: 48213 },
      ),
      responses: {
        ...ok("Send the file next", ref("LibraryUpload"), "201"),
        ...ok("The library already has this file", ref("LibraryUpload")),
        ...ERRORS,
        ...BODY_ERRORS,
        "404": error("`not_found`: an input is not in this account's library"),
        "409": error(
          "`storage_not_configured`, `storage_disconnected`: the bucket is not connected. `lineage_cycle`: the run would read what it made. `lineage_conflict`: the run is recorded with other inputs",
        ),
        "413": error("`upload_too_large`: the file is over the size limit; nothing was stored"),
        "502": STORAGE_ERRORS["502"],
        ...UNAVAILABLE,
      },
    },
  },
  "/library/uploads/{id}": {
    get: {
      summary: "State of an upload",
      operationId: "getLibraryUpload",
      parameters: [UPLOAD_ID],
      responses: {
        ...ok("Upload", ref("LibraryUpload")),
        ...ERRORS,
        ...UPLOAD_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
    post: {
      summary: "Get a new link for an upload",
      operationId: "renewLibraryUpload",
      parameters: [UPLOAD_ID],
      responses: {
        ...ok("Upload with a new link", ref("LibraryUpload")),
        ...ERRORS,
        ...UPLOAD_NOT_FOUND,
        "409": STORAGE_ERRORS["409"],
        ...UPLOAD_EXPIRED,
        ...UPLOAD_MISMATCH,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/uploads/{id}/finish": {
    post: {
      summary: "Finish an upload",
      description:
        "Checks that the announced file arrived and adds it to the library. Repeating it answers the same file.",
      operationId: "finishLibraryUpload",
      parameters: [UPLOAD_ID],
      responses: {
        ...ok("File", ref("LibraryAsset")),
        ...ERRORS,
        ...UPLOAD_NOT_FOUND,
        "409": error(
          "`upload_incomplete`: the file has not arrived yet. `storage_not_configured`, `storage_disconnected`: the bucket is not connected",
        ),
        ...UPLOAD_EXPIRED,
        ...UPLOAD_MISMATCH,
        "502": STORAGE_ERRORS["502"],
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
  ...ORGANISE_SCHEMAS,
  ...GROUP_SCHEMAS,
  ...REFERENCE_SCHEMAS,
  ...ANALYSIS_SCHEMAS,
  ...LINEAGE_SCHEMAS,
  ...COST_SCHEMAS,
  ...BACKUP_SCHEMAS,
  ...AI_SCHEMAS,
  ...SEARCH_SCHEMAS,
  ...SHARING_SCHEMAS,
  ...TRASH_SCHEMAS,
  LibraryAsset: {
    type: "object",
    required: ["id", "ref", "name", "kind", "source", "bytes", "version", "created_at", "status"],
    properties: {
      id: { type: "string" },
      ref: { type: "string", description: "`multix://media/<id>`" },
      name: { type: "string" },
      original_name: {
        type: ["string", "null"],
        description: "Its name when it was added, if it was renamed since",
      },
      favorite: { type: "boolean" },
      rating: { type: ["integer", "null"], minimum: 1, maximum: MAX_RATING },
      color: { type: ["string", "null"], enum: [...COLORS, null] },
      review: {
        type: ["string", "null"],
        enum: [...REVIEW_STATES, null],
        description: "null: nobody reviewed it",
      },
      tags: { type: "array", items: { type: "string" } },
      ai_tags: {
        type: "array",
        items: { type: "string" },
        description: "Those of `tags` that a model wrote. Name one in `add_tags` to make it yours",
      },
      description: {
        type: ["object", "null"],
        description: "What the file shows, and who wrote that",
        properties: {
          text: { type: "string" },
          source: { type: "string", enum: ["ai", "user"] },
          version: { type: "integer", description: "Version it was written for" },
          provider: nullable("string"),
          model: nullable("string"),
          run_id: { ...nullable("string"), description: "Its entry in the usage ledger" },
          created_at: { type: "string", format: "date-time" },
        },
      },
      folder_id: nullable("string"),
      project_id: nullable("string"),
      project: { ...nullable("string"), description: "Present name of its project" },
      alias: {
        ...nullable("string"),
        description: "Name of the file inside its project; set it with PATCH",
      },
      alias_ref: {
        ...nullable("string"),
        description:
          "`@project/alias`. Inputs of runs take it in place of `ref`; it changes when the project or the alias is renamed",
      },
      collection_ids: {
        type: "array",
        items: { type: "string" },
        description: "Collections it was put in; smart collections are not listed",
      },
      last_used_at: {
        type: ["string", "null"],
        format: "date-time",
        description:
          "Last opened, downloaded or read by a run through multix. null: no use is known, which does not mean unused",
      },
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
          run_id: {
            ...nullable("string"),
            description: "The run that made this version: GET /library/runs/{id}",
          },
          command: nullable("string"),
          provider: nullable("string"),
          model: nullable("string"),
          project: { ...nullable("string"), description: "Label it came with" },
          run_cost_usd: {
            ...nullable("number"),
            description:
              "Cost of the whole run, which may have made other files too, as known when it ended. null: unknown, not free",
          },
          run_cost_estimated: nullable("boolean"),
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
  LibraryUpload: {
    type: "object",
    required: ["id", "state", "error", "asset", "send"],
    properties: {
      id: nullable("string"),
      state: { type: "string", enum: ["pending", "done", "failed"] },
      error: {
        type: ["string", "null"],
        enum: ["content_mismatch", "expired", null],
      },
      asset: { anyOf: [ref("LibraryAsset"), { type: "null" }] },
      send: {
        description: "Where to send the file. The link lets anyone store it until it expires.",
        anyOf: [
          {
            type: "object",
            required: ["method", "url", "headers", "expires_at"],
            properties: {
              method: { type: "string", const: "PUT" },
              url: { type: "string", format: "uri" },
              headers: { type: "object", additionalProperties: { type: "string" } },
              expires_at: { type: "string", format: "date-time" },
            },
          },
          { type: "null" },
        ],
      },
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
      trash: {
        type: "object",
        description: "Files in the trash, which `assets` does not count",
        properties: { files: { type: "integer" }, bytes: { type: "integer" } },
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
      uploads: { type: "object", properties: { pending: { type: "integer" } } },
      reuse: {
        type: "object",
        description: "Runs that asked to reuse a result",
        properties: {
          requests: { type: "integer" },
          hits: { type: "integer" },
          hit_rate: { type: ["number", "null"], description: "null: nobody asked yet" },
          avoided_submits: { type: "integer", description: "Provider requests not made" },
        },
      },
      backfill: { anyOf: [ref("LibraryBackfill"), { type: "null" }] },
      backup: BACKUP_STATUS,
      limits: {
        type: "object",
        properties: {
          max_page: { type: "integer" },
          max_upload_bytes: { type: "integer" },
          upload_link_seconds: { type: "integer" },
          download_link_seconds: { type: "integer" },
        },
      },
      schema_version: { type: "integer" },
      snapshot_format: { type: "string" },
    },
  },
};
