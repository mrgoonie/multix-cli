/** Shared helpers to read a provider's OpenAPI document as data. Runtime-neutral. */

import { HttpError } from "../../../core/errors.js";
import { type JsonSchema, normalizeSchema } from "../json-schema.js";

export type Json = Record<string, unknown>;

export const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function at(value: unknown, ...path: string[]): unknown {
  let node = value;
  for (const key of path) {
    if (!isObject(node) || !Object.hasOwn(node, key)) return undefined;
    node = node[key];
  }
  return node;
}

/** The JSON request body schema of `POST <path>`, references resolved. */
export function requestSchema(doc: unknown, path: string): JsonSchema | undefined {
  return normalizeSchema(
    at(doc, "paths", path, "post", "requestBody", "content", "application/json", "schema"),
    doc,
  );
}

/** The JSON body schema of a 200 response. */
export function responseSchema(
  doc: unknown,
  path: string,
  method: "get" | "post",
): JsonSchema | undefined {
  return normalizeSchema(
    at(doc, "paths", path, method, "responses", "200", "content", "application/json", "schema"),
    doc,
  );
}

/** False when the document names a server other than https://<host>. */
export function servedBy(doc: unknown, host: string): boolean {
  const servers = at(doc, "servers");
  if (!Array.isArray(servers) || servers.length === 0) return true;
  return servers.every((server) => {
    const url = at(server, "url");
    return typeof url === "string" && url.replace(/\/$/, "") === `https://${host}`;
  });
}

/** The document's POST path when it has exactly one. */
export function onlyPostPath(doc: unknown): string | undefined {
  const paths = at(doc, "paths");
  if (!isObject(paths)) return undefined;
  const posts = Object.keys(paths).filter((p) => isObject(at(paths, p, "post")));
  return posts.length === 1 ? posts[0] : undefined;
}

export function hasFields(schema: JsonSchema | undefined): schema is JsonSchema {
  return !!schema?.properties && Object.keys(schema.properties).length > 0;
}

/** A 404 as "there is none"; any other failure stays a failure. */
export function noneIfMissing(e: unknown): undefined {
  if (e instanceof HttpError && e.status === 404) return undefined;
  throw e;
}
