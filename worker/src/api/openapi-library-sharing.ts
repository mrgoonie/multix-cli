/** OpenAPI of public links to library files. */

import {
  MAX_SHARE_PASSWORD_CHARS,
  MAX_SHARE_SECONDS,
  MAX_SHARE_TITLE_CHARS,
  MIN_SHARE_PASSWORD_CHARS,
  MIN_SHARE_SECONDS,
} from "../library/library-sharing.js";
import {
  ENDED_SHARES_KEPT_MS,
  MAX_ACTIVE_SHARES,
  MAX_SHARED_FILES,
  SHARE_KINDS,
  SHARE_STATES,
} from "../library/share-types.js";
import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import { UNAVAILABLE, error, nullable, pathId } from "./openapi-library-parts.js";

const SHARE_NOT_FOUND: Json = {
  "404": error("`share_not_found`: no such public link in this account"),
};

export const SHARING_PATHS: Record<string, Json> = {
  "/library/shares": {
    get: {
      summary: "List public links",
      description: `Newest first, with those that ended in the last ${ENDED_SHARES_KEPT_MS / 86_400_000} days. The links themselves are not stored and cannot be read again.`,
      operationId: "listLibraryShares",
      responses: {
        ...ok("Links", {
          type: "object",
          required: ["shares"],
          properties: { shares: { type: "array", items: ref("LibraryShare") } },
        }),
        ...ERRORS,
        ...UNAVAILABLE,
      },
    },
    post: {
      summary: "Make a public link",
      description:
        "Needs the `library:share` scope. Whoever has the link can open the files without signing in, until it expires or is revoked. Give `id` or `collection_id`. Visitors get the files from this server, with their names, types, sizes and lengths, and nothing else: no prompts, costs, tags or addresses of your bucket. `url` is in this answer only.",
      operationId: "createLibraryShare",
      requestBody: jsonBody(
        {
          type: "object",
          properties: {
            id: { type: "string", maxLength: 512, description: "File id or reference" },
            version: { type: "integer", minimum: 1, description: "Instead of the current one" },
            collection_id: { type: "string", pattern: "^col_[0-9a-f]{32}$" },
            title: {
              type: "string",
              maxLength: MAX_SHARE_TITLE_CHARS,
              description: "Heading visitors see. Default: the name of the file or collection",
            },
            pinned: {
              type: "boolean",
              default: true,
              description:
                "True: the link keeps the version of the file, or the files of the collection, of this moment. False: it follows the file or the collection, including files added later",
            },
            password: {
              type: "string",
              minLength: MIN_SHARE_PASSWORD_CHARS,
              maxLength: MAX_SHARE_PASSWORD_CHARS,
              description: "Visitors have to enter it. Stored as a slow hash only",
            },
            expires_in_seconds: {
              type: "integer",
              minimum: MIN_SHARE_SECONDS,
              maximum: MAX_SHARE_SECONDS,
              description: "Without it the link works until it is revoked",
            },
          },
        },
        { collection_id: "col_0123456789abcdef0123456789abcdef", expires_in_seconds: 604_800 },
      ),
      responses: {
        ...ok(
          "The link",
          {
            type: "object",
            required: ["share", "url"],
            properties: {
              share: ref("LibraryShare"),
              url: { type: "string", format: "uri", description: "A secret; shown only here" },
            },
          },
          "201",
        ),
        ...ERRORS,
        ...BODY_ERRORS,
        "404": error(
          "`not_found`, `version_not_found`: no such file or version. `collection_not_found`: no such collection",
        ),
        "409": error(
          `\`share_empty\`: the collection has no files to pin. \`share_too_large\`: it has more than ${MAX_SHARED_FILES}. \`limit_reached\`: ${MAX_ACTIVE_SHARES} links work already. \`storage_not_configured\`, \`storage_disconnected\`: the bucket of the file is not connected`,
        ),
        "410": error("`file_missing`: the bucket no longer has the file"),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/shares/{id}": {
    get: {
      summary: "Read a public link",
      operationId: "getLibraryShare",
      parameters: [pathId("shr")],
      responses: {
        ...ok("Link", ref("LibraryShare")),
        ...ERRORS,
        ...SHARE_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
    delete: {
      summary: "Revoke a public link",
      description:
        "Needs the `library:share` scope. The link stops working at once, for people who opened it before too, and cannot be turned on again. Safe to repeat. It cannot take back what visitors saved, nor close a public address of your bucket (`originals_public`).",
      operationId: "revokeLibraryShare",
      parameters: [pathId("shr")],
      responses: {
        ...ok("Revoked", {
          type: "object",
          properties: { revoked: { type: "boolean" }, share: ref("LibraryShare") },
        }),
        ...ERRORS,
        ...SHARE_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
};

export const SHARING_SCHEMAS: Record<string, Json> = {
  LibraryShare: {
    type: "object",
    required: ["id", "kind", "title", "pinned", "password", "state", "created_at"],
    properties: {
      id: { type: "string", description: "`shr_…`: names the link here; it does not open it" },
      kind: { type: "string", enum: [...SHARE_KINDS] },
      asset_id: nullable("string"),
      collection_id: nullable("string"),
      title: { type: "string" },
      pinned: { type: "boolean" },
      files: {
        ...nullable("integer"),
        description: "Files it was made with; null when it follows its collection or was revoked",
      },
      password: { type: "boolean", description: "Whether visitors have to enter one" },
      state: { type: "string", enum: [...SHARE_STATES] },
      expires_at: { ...nullable("string"), format: "date-time", description: "null: no end" },
      revoked_at: { ...nullable("string"), format: "date-time" },
      created_at: { type: "string", format: "date-time" },
      originals_public: {
        ...nullable("boolean"),
        description:
          "True: the bucket also has a public address, so whoever knows the address of a file there opens it without this link, and after it ended. null: no bucket is connected",
      },
    },
  },
};
