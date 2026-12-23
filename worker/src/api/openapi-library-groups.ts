/** OpenAPI paths and schemas of the projects and collections files belong to. */

import { BODY_ERRORS, ERRORS, type Json, jsonBody, ok, ref } from "./openapi-helpers.js";
import { FILTER_PARAMS } from "./openapi-library-filters.js";
import { NAME, UNAVAILABLE, error, nullable, pathId } from "./openapi-library-parts.js";

const PROJECT_ID = pathId("prj");
const COLLECTION_ID = pathId("col");
const PROJECT_NOT_FOUND: Json = {
  "404": error("`project_not_found`: no such project in this account"),
};
const COLLECTION_NOT_FOUND: Json = {
  "404": error("`collection_not_found`: no such collection in this account"),
};
const NAME_USED = "`name_taken`: this name is already used";

export const GROUP_PATHS: Record<string, Json> = {
  "/library/projects": {
    get: {
      summary: "List projects",
      operationId: "listLibraryProjects",
      responses: { ...ok("All projects", ref("LibraryProjects")), ...ERRORS, ...UNAVAILABLE },
    },
    post: {
      summary: "Create a project",
      description:
        "A job or an upload with a new `project` label creates its project by itself, so this is only needed to prepare one.",
      operationId: "createLibraryProject",
      requestBody: jsonBody(
        { type: "object", required: ["name"], properties: { name: NAME } },
        { name: "Spring launch" },
      ),
      responses: {
        ...ok("Project", ref("LibraryProject"), "201"),
        ...ERRORS,
        ...BODY_ERRORS,
        "409": error(`${NAME_USED}. \`limit_reached\`: too many projects`),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/projects/{id}": {
    patch: {
      summary: "Rename a project",
      description: "Files that arrive later with the old label still join it.",
      operationId: "updateLibraryProject",
      parameters: [PROJECT_ID],
      requestBody: jsonBody(
        { type: "object", required: ["name"], properties: { name: NAME } },
        { name: "Spring launch 2026" },
      ),
      responses: {
        ...ok("Project", ref("LibraryProject")),
        ...ERRORS,
        ...BODY_ERRORS,
        ...PROJECT_NOT_FOUND,
        "409": error(NAME_USED),
        ...UNAVAILABLE,
      },
    },
    delete: {
      summary: "Remove a project",
      description: "Its files stay in the library, in no project.",
      operationId: "deleteLibraryProject",
      parameters: [PROJECT_ID],
      responses: {
        ...ok("Removed", {
          type: "object",
          properties: { deleted: { type: "boolean" }, project: ref("LibraryProject") },
        }),
        ...ERRORS,
        ...PROJECT_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
  "/library/collections": {
    get: {
      summary: "List collections",
      operationId: "listLibraryCollections",
      responses: { ...ok("All collections", ref("LibraryCollections")), ...ERRORS, ...UNAVAILABLE },
    },
    post: {
      summary: "Create a collection",
      description:
        "Without `filter`, add files with `add_to_collections` in an edit; a file can be in many collections and is stored once. With `filter` the collection is smart: files that match join and leave by themselves.",
      operationId: "createLibraryCollection",
      requestBody: jsonBody(
        {
          type: "object",
          required: ["name"],
          properties: { name: NAME, filter: ref("LibraryFilter") },
        },
        { name: "Approved heroes", filter: { kind: "image", review: "approved", tags: ["hero"] } },
      ),
      responses: {
        ...ok("Collection", ref("LibraryCollection"), "201"),
        ...ERRORS,
        ...BODY_ERRORS,
        "409": error(`${NAME_USED}. \`limit_reached\`: too many collections`),
        ...UNAVAILABLE,
      },
    },
  },
  "/library/collections/{id}": {
    get: {
      summary: "Read a collection",
      description:
        "With its number of files and the last versions of its filter. List its files with `GET /library/assets?collection_id=`.",
      operationId: "getLibraryCollection",
      parameters: [COLLECTION_ID],
      responses: {
        ...ok("Collection", ref("LibraryCollection")),
        ...ERRORS,
        ...COLLECTION_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
    patch: {
      summary: "Rename a collection or change its filter",
      description:
        "A changed filter becomes the next version. To go back, send the filter of an earlier version.",
      operationId: "updateLibraryCollection",
      parameters: [COLLECTION_ID],
      requestBody: jsonBody(
        {
          type: "object",
          minProperties: 1,
          properties: { name: NAME, filter: ref("LibraryFilter") },
        },
        { filter: { kind: "image", review: "approved" } },
      ),
      responses: {
        ...ok("Collection", ref("LibraryCollection")),
        ...ERRORS,
        ...BODY_ERRORS,
        ...COLLECTION_NOT_FOUND,
        "409": error(
          `${NAME_USED}. \`wrong_collection_kind\`: only a smart collection has a filter`,
        ),
        ...UNAVAILABLE,
      },
    },
    delete: {
      summary: "Remove a collection",
      description: "Its files stay in the library.",
      operationId: "deleteLibraryCollection",
      parameters: [COLLECTION_ID],
      responses: {
        ...ok("Removed", {
          type: "object",
          properties: { deleted: { type: "boolean" }, collection: ref("LibraryCollection") },
        }),
        ...ERRORS,
        ...COLLECTION_NOT_FOUND,
        ...UNAVAILABLE,
      },
    },
  },
};

const FILTER: Json = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  description: "The filters of `GET /library/assets` with the same meaning, except `collection_id`",
  properties: {
    ...Object.fromEntries(
      FILTER_PARAMS.filter(({ name }) => name !== "collection_id").map(
        ({ name, schema, description }) => [name, { ...(schema as Json), description }],
      ),
    ),
    tags: { type: "array", maxItems: 30, items: { type: "string" } },
  },
};

export const GROUP_SCHEMAS: Record<string, Json> = {
  LibraryFilter: FILTER,
  LibraryProject: {
    type: "object",
    required: ["id", "name", "files", "created_at"],
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      files: { type: "integer" },
      created_at: { type: "string", format: "date-time" },
    },
  },
  LibraryProjects: {
    type: "object",
    required: ["projects"],
    properties: { projects: { type: "array", items: ref("LibraryProject") } },
  },
  LibraryCollection: {
    type: "object",
    required: [
      "id",
      "name",
      "kind",
      "filter",
      "filter_version",
      "filter_problem",
      "files",
      "created_at",
    ],
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      kind: { type: "string", enum: ["manual", "smart"] },
      filter: { anyOf: [ref("LibraryFilter"), { type: "null" }] },
      filter_version: { ...nullable("integer"), description: "Goes up with every change" },
      filter_problem: {
        type: ["string", "null"],
        enum: ["folder_not_found", "project_not_found", null],
        description: "The filter names something that was removed, so it matches nothing",
      },
      files: {
        ...nullable("integer"),
        description: "null for a smart collection in a list: read the collection to count them",
      },
      created_at: { type: "string", format: "date-time" },
      filter_versions: {
        type: "array",
        maxItems: 20,
        description: "Newest first; only when one collection is read or changed",
        items: {
          type: "object",
          properties: {
            version: { type: "integer" },
            filter: ref("LibraryFilter"),
            created_at: { type: "string", format: "date-time" },
          },
        },
      },
    },
  },
  LibraryCollections: {
    type: "object",
    required: ["collections"],
    properties: { collections: { type: "array", items: ref("LibraryCollection") } },
  },
};
