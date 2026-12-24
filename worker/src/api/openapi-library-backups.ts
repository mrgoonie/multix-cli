/** OpenAPI for backups of the library and restoring them. */

import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import {
  STORAGE_ERRORS,
  UNAVAILABLE,
  error,
  nullable,
  param,
  pathId,
} from "./openapi-library-parts.js";

const BACKUP_ID_PATTERN = "^bkp_[0-9]{8}T[0-9]{6}Z_[0-9a-f]{16}$";
const BACKUP: Json = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", pattern: BACKUP_ID_PATTERN },
};
const CURSOR = param(
  "cursor",
  { type: "string", maxLength: 64 },
  "`next_cursor` of the page before",
);
const NO_BACKUP: Json = { "404": error("`backup_not_found`: not in the connected bucket") };
const NO_RESTORE: Json = { "404": error("`restore_not_found`: no such restore") };
/** What can be wrong with a backup or with the key for it. */
const READ_ERRORS: Json = {
  ...NO_BACKUP,
  "409": error(
    "`backup_incomplete`: files of the backup are missing; send them again. `recovery_key_needed`: no recovery key is saved here and none was given. `storage_not_configured`: no output storage is set up",
  ),
  "422": error(
    "`wrong_recovery_key`: it was made with another key. `backup_corrupt`: a file is not what was written. `backup_unsupported`: made by a server that is newer, or too old",
  ),
  "502": STORAGE_ERRORS["502"],
};
const time = { type: "string", format: "date-time" };
const count = (description: string): Json => ({ type: "integer", description });
const RECOVERY_KEY = {
  type: "string",
  pattern: "^mxrk_[0-9a-f]{64}_[0-9a-f]{8}$",
};
const project: Json = {
  type: ["object", "null"],
  description: "null: the whole library",
  properties: { id: { type: "string" }, name: { type: "string" } },
};
const counts: Json = {
  type: "object",
  description: "Rows by table, such as `assets`, `asset_versions` and `runs`",
  additionalProperties: { type: "integer" },
};
const EXPIRES: Json = { ...time, description: "When the links stop working" };
const send: Json = {
  type: "object",
  description: "Send the file itself with this method, to this link, with exactly these headers",
  properties: {
    method: { type: "string", const: "PUT" },
    url: { type: "string" },
    headers: { type: "object", additionalProperties: { type: "string" } },
    expires_at: time,
  },
};
const page = (item: Json): Json => ({
  type: "object",
  properties: {
    files: { type: "array", maxItems: 100, items: { type: "object", properties: item } },
    next_cursor: { ...nullable("string"), description: "null: this was the last page" },
    expires_at: EXPIRES,
  },
});

export const BACKUP_PATHS: Record<string, Json> = {
  "/library/recovery-key": {
    post: {
      summary: "Create or enter the recovery key",
      description:
        "Backups are encrypted with it. A new key is in this answer only: store it outside this server, because without it no backup can be read, by anybody. Pass `recovery_key` instead to go on with the key of another server.",
      operationId: "setLibraryRecoveryKey",
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            recovery_key: { ...RECOVERY_KEY, description: "A key you have; empty: make a new one" },
            replace: {
              type: "boolean",
              default: false,
              description: "Replace the key in use. Earlier backups still need the old one",
            },
          },
        },
        {},
      ),
      responses: {
        ...ok(
          "The key",
          {
            type: "object",
            properties: {
              key_id: { type: "string", description: "Tells keys apart; not a secret" },
              recovery_key: {
                type: ["string", "null"],
                description: "Only for a new key, and only this once",
              },
            },
          },
          "201",
        ),
        ...ERRORS,
        ...BODY_ERRORS,
        "409": error("`recovery_key_exists`: there is one already; see `replace`"),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/backups": {
    get: {
      summary: "Backups in the connected bucket",
      operationId: "listLibraryBackups",
      responses: {
        ...ok("Backups, newest first", ref("LibraryBackups")),
        ...ERRORS,
        ...STORAGE_ERRORS,
        ...UNAVAILABLE,
      },
    },
    post: {
      summary: "Back up the library or one project",
      description:
        "Writes the state of this moment to the connected bucket, encrypted. It holds projects, folders, collections, files and all their versions, tags, aliases, sources and costs noted on them. Not in it: the media files themselves (copy them with `/library/backups/{id}/files`), provider keys, storage credentials, links, the usage report, and uploads or jobs still under way.",
      operationId: "createLibraryBackup",
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            project_id: {
              ...nullable("string"),
              description: "Only this project; empty: everything",
            },
          },
        },
        {},
      ),
      responses: {
        ...ok("The backup", ref("LibraryBackupMade"), "201"),
        ...ERRORS,
        ...BODY_ERRORS,
        "404": error("`project_not_found`: no such project"),
        "409": error(
          "`recovery_key_needed`: create the recovery key first. `storage_not_configured`: no output storage is set up. `limit_reached`: the library is too large for one backup; back up its projects",
        ),
        "502": STORAGE_ERRORS["502"],
        ...UNAVAILABLE,
      },
    },
  },
  "/library/backups/{id}": {
    delete: {
      summary: "Delete a backup",
      description: "Its encrypted files only. No media file is deleted.",
      operationId: "deleteLibraryBackup",
      parameters: [BACKUP],
      responses: {
        ...ok("Deleted", {
          type: "object",
          properties: { deleted: { type: "boolean" }, id: { type: "string" } },
        }),
        ...ERRORS,
        ...NO_BACKUP,
        ...STORAGE_ERRORS,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/backups/{id}/download": {
    get: {
      summary: "Links to the encrypted files of a backup",
      description:
        "To keep a copy outside the bucket. Keep every file under its name; `backup.json` belongs to the others and is written last.",
      operationId: "downloadLibraryBackup",
      parameters: [BACKUP],
      responses: {
        ...ok("Links", {
          allOf: [
            ref("LibraryBackup"),
            {
              type: "object",
              properties: {
                files: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      name: { type: "string" },
                      bytes: { type: "integer" },
                      url: { type: "string" },
                    },
                  },
                },
                expires_at: EXPIRES,
              },
            },
          ],
        }),
        ...ERRORS,
        ...NO_BACKUP,
        "409": error(
          "`backup_incomplete`: the backup was cut off. `storage_not_configured`: no output storage is set up",
        ),
        "502": STORAGE_ERRORS["502"],
        ...UNAVAILABLE,
      },
    },
  },
  "/library/backups/{id}/files": {
    get: {
      summary: "Links to the media files a backup is about",
      description: "Every version of every file, 100 at a time. Media files are not encrypted.",
      operationId: "listLibraryBackupFiles",
      parameters: [BACKUP, CURSOR],
      responses: {
        ...ok(
          "Files",
          page({
            asset_id: { type: "string" },
            version: { type: "integer" },
            bytes: { type: "integer" },
            sha256: { ...nullable("string"), description: "null: nobody worked it out" },
            url: { ...nullable("string"), description: "null: in a bucket that is not connected" },
          }),
        ),
        ...ERRORS,
        ...READ_ERRORS,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/backups/{id}/upload": {
    post: {
      summary: "Links to send a backup to the connected bucket",
      description: "For a copy that is kept elsewhere. Send `backup.json` last.",
      operationId: "uploadLibraryBackup",
      parameters: [BACKUP],
      requestBody: jsonBody(
        {
          type: "object",
          required: ["files"],
          properties: {
            files: {
              type: "array",
              minItems: 1,
              maxItems: 100,
              items: {
                type: "object",
                required: ["name", "bytes", "sha256"],
                properties: {
                  name: { type: "string", pattern: "^(backup\\.json|part-[0-9]{5}\\.bin)$" },
                  bytes: { type: "integer", minimum: 1 },
                  sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
                },
              },
            },
          },
        },
        { files: [{ name: "part-00001.bin", bytes: 1200, sha256: "0".repeat(64) }] },
      ),
      responses: {
        ...ok("Links", {
          type: "object",
          properties: {
            id: { type: "string" },
            files: {
              type: "array",
              items: { type: "object", properties: { name: { type: "string" }, send } },
            },
          },
        }),
        ...ERRORS,
        ...BODY_ERRORS,
        "404": error("`backup_not_found`: this is not the id of a backup"),
        "409": error("`storage_not_configured`: no output storage is set up"),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/restores": {
    get: {
      summary: "The last 20 restores",
      operationId: "listLibraryRestores",
      responses: {
        ...ok("Restores, newest first", {
          type: "object",
          properties: { restores: { type: "array", items: ref("LibraryRestore") } },
        }),
        ...ERRORS,
        ...UNAVAILABLE,
      },
    },
    post: {
      summary: "Restore a backup",
      description:
        "Reads and verifies the whole backup first; if any of it is missing or damaged, nothing is changed. Then every row that is not in the library is added, with its id. What the library has already stays as it is, so repeating a restore is safe. Files are then looked up in the bucket: follow `GET /library/restores/{id}`. With `preview`, the backup is only verified.",
      operationId: "restoreLibraryBackup",
      requestBody: jsonBody(
        {
          type: "object",
          required: ["backup_id"],
          properties: {
            backup_id: { type: "string", pattern: BACKUP_ID_PATTERN },
            path: {
              type: "string",
              description:
                "Folder of the connected bucket that holds the backup's files; needed when they were copied there from another server's bucket",
            },
            recovery_key: { ...RECOVERY_KEY, description: "Empty: the key saved here" },
            storage_map: {
              description:
                "Where the media files are when the backup was made with another bucket. `connected`: under the same keys in the bucket connected here, now or after you send them. `keep`: where they were; they work once that bucket is connected. One answer for all, or one for each `storage.id`, with `*` for the rest",
              anyOf: [
                { type: "string", enum: ["connected", "keep"] },
                {
                  type: "object",
                  additionalProperties: { type: "string", enum: ["connected", "keep"] },
                },
              ],
            },
            preview: { type: "boolean", default: false },
          },
        },
        { backup_id: "bkp_20260301T120000Z_0123456789abcdef", storage_map: "connected" },
      ),
      responses: {
        ...ok("The backup was verified (`preview`)", ref("LibraryBackupChecked")),
        ...ok(
          "The library is restored; its files are being looked up",
          ref("LibraryRestore"),
          "201",
        ),
        ...ERRORS,
        ...BODY_ERRORS,
        ...READ_ERRORS,
        "409": error(
          "`storage_map_needed`: the files are in another bucket; say where they are now. `backup_incomplete`: files of the backup are missing. `recovery_key_needed`: no recovery key is saved here and none was given. `storage_not_configured`: no output storage is set up",
        ),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/restores/{id}": {
    get: {
      summary: "How a restore went",
      operationId: "getLibraryRestore",
      parameters: [pathId("rst")],
      responses: {
        ...ok("The restore", ref("LibraryRestore")),
        ...ERRORS,
        ...NO_RESTORE,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/restores/{id}/missing": {
    get: {
      summary: "Restored files that are not in the bucket",
      description:
        "With links to send them to. Needs `library:write`. A file that is there with other content is only counted, and never overwritten.",
      operationId: "listMissingLibraryFiles",
      parameters: [pathId("rst"), CURSOR],
      responses: {
        ...ok(
          "Files",
          page({
            asset_id: { type: "string" },
            version: { type: "integer" },
            name: { type: "string" },
            bytes: { type: "integer" },
            sha256: nullable("string"),
            send,
          }),
        ),
        ...ERRORS,
        ...NO_RESTORE,
        "409": error(
          "`storage_disconnected`: the restore was made for another bucket. `storage_not_configured`: no output storage is set up",
        ),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/restores/{id}/check": {
    post: {
      summary: "Look for the files again",
      description: "After sending what was missing.",
      operationId: "checkLibraryRestore",
      parameters: [pathId("rst")],
      responses: {
        ...ok("The restore", ref("LibraryRestore")),
        ...ERRORS,
        ...NO_RESTORE,
        ...UNAVAILABLE,
      },
    },
  },
};

const age = count("Seconds since the backup was made; later changes are not in it");
const about: Json = {
  id: { type: "string" },
  created_at: time,
  age_seconds: age,
  schema_version: { type: "integer" },
  project,
  counts,
  files: count("Media files, counting every version"),
  file_bytes: count("Their size together"),
};
const storagePlace: Json = {
  id: { type: "string", description: "`sb_…`, as in `storage_map`" },
  endpoint: { type: "string" },
  region: { type: "string" },
  addressing: { type: "string", enum: ["path", "virtual"] },
  bucket: { type: "string" },
  files: { type: "integer" },
  bytes: { type: "integer" },
};
const table: Json = {
  type: "object",
  properties: {
    in_backup: { type: "integer" },
    added: { type: "integer" },
    unchanged: count("Were there already, the same"),
    kept: count("Were there with other content, which was kept"),
  },
};

export const BACKUP_SCHEMAS: Record<string, Json> = {
  LibraryBackup: {
    type: "object",
    properties: {
      id: { type: "string" },
      created_at: time,
      age_seconds: age,
      complete: {
        type: "boolean",
        description: "false: it was cut off while it was made, copied or deleted",
      },
      bytes: count("Size of its encrypted files"),
      parts: { type: "integer" },
    },
  },
  LibraryBackups: {
    type: "object",
    properties: {
      recovery_key: {
        type: "object",
        properties: { configured: { type: "boolean" }, key_id: nullable("string") },
      },
      folder: { type: "string", description: "Where they are in the bucket" },
      latest_age_seconds: {
        ...nullable("integer"),
        description: "Age of the newest complete backup; null: there is none",
      },
      backups: { type: "array", items: ref("LibraryBackup") },
      truncated: { type: "boolean", description: "There are more than could be listed" },
    },
  },
  LibraryBackupMade: {
    type: "object",
    properties: {
      ...about,
      key_id: { type: "string" },
      folder: { type: "string" },
      parts: { type: "integer" },
      bytes: count("Size of its encrypted files"),
      seconds: { type: "number", description: "How long it took" },
      not_included: {
        type: "object",
        description: "Work under way, whose files are not in it",
        properties: {
          pending_jobs: { type: "integer" },
          pending_uploads: { type: "integer" },
        },
      },
    },
  },
  LibraryBackupChecked: {
    type: "object",
    properties: {
      preview: { type: "boolean", const: true },
      ...about,
      parts: count("Files of the backup that were read and verified"),
      storage: {
        type: "array",
        description: "The buckets its media files are in, and what a restore would do",
        items: {
          type: "object",
          properties: {
            ...storagePlace,
            action: {
              type: "string",
              enum: ["same", "connected", "keep", "unknown"],
              description: "`unknown`: `storage_map` has to say",
            },
          },
        },
      },
    },
  },
  LibraryRestore: {
    type: "object",
    properties: {
      id: { type: "string" },
      backup_id: { type: "string" },
      state: {
        type: "string",
        enum: ["checking", "complete", "partial"],
        description:
          "`checking`: the library is back and its files are being looked up. `partial`: something is missing or was kept as it was; see `files` and `report`",
      },
      snapshot: {
        type: "object",
        properties: {
          created_at: time,
          age_seconds: count("Age of the backup when it was restored"),
          schema_version: { type: "integer" },
          project,
        },
      },
      report: {
        type: "object",
        properties: {
          tables: { type: "object", additionalProperties: table },
          renamed: {
            type: "array",
            maxItems: 50,
            description: "Names that were taken; the ids are the same",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                from: { type: "string" },
                to: { type: "string" },
              },
            },
          },
          aliases_dropped: {
            type: "array",
            maxItems: 50,
            description: "Aliases another file has here",
            items: {
              type: "object",
              properties: { asset_id: { type: "string" }, alias: { type: "string" } },
            },
          },
          conflicts: {
            type: "array",
            maxItems: 50,
            description: "Versions that were not restored",
            items: {
              type: "object",
              properties: {
                asset_id: { type: "string" },
                version: { type: "integer" },
                reason: {
                  type: "string",
                  enum: ["other_content", "object_in_use"],
                  description:
                    "`other_content`: the library has another file as this version. `object_in_use`: another file of the library is stored there",
                },
              },
            },
          },
          conflict_count: { type: "integer" },
          moved: count("Versions that were here with their old bucket and now have this one"),
          disconnected: count("Versions in a bucket that is not connected"),
        },
      },
      files: {
        type: "object",
        description: "Files by what is in the bucket",
        properties: {
          total: { type: "integer" },
          waiting: { type: "integer" },
          ok: count("Size and checksum agree"),
          size_only: count("The size is right; there is no checksum to compare"),
          missing: count("Not there; see `/library/restores/{id}/missing`"),
          different: count("Something else is there"),
          disconnected: count("Not looked for, because their bucket is not connected"),
        },
      },
      started_at: time,
      restored_at: { ...time, description: "When the library was back" },
      finished_at: { ...nullable("string"), description: "When every file had been looked up" },
      recovery_seconds: {
        ...nullable("number"),
        description: "From the request until every file had been looked up",
      },
      error: { ...nullable("string"), description: "Why looking them up takes longer" },
    },
  },
};

/** `backup` of the library status. */
export const BACKUP_STATUS: Json = {
  type: "object",
  properties: {
    recovery_key: { type: "boolean" },
    last: {
      type: ["object", "null"],
      description: "The last backup made here; null: none",
      properties: {
        id: { type: "string" },
        created_at: time,
        age_seconds: age,
        project_id: { ...nullable("string"), description: "null: the whole library" },
      },
    },
  },
};
