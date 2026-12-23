/**
 * Provider input and output schemas as plain data: a bounded, reference-free
 * subset of JSON Schema copied from an OpenAPI document. Schemas are untrusted
 * input: nothing in them is executed (a `pattern` is shown, never run as a
 * regular expression), text is stripped of control characters, and depth and
 * size are capped.
 * Runtime-neutral.
 */

import { catalogText } from "../../capabilities/model-discovery.js";

export interface JsonSchema {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  description?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number | boolean;
  exclusiveMaximum?: number | boolean;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  format?: string;
  nullable?: boolean;
  deprecated?: boolean;
  /** Values the provider accepts besides the constraints (Atlas Cloud `x-special-values`). */
  special_values?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
}

const MAX_DEPTH = 12;
const MAX_NODES = 3000;
const MAX_ENUM = 1000;
const MAX_DESCRIPTION = 400;
const NUMERIC = [
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
] as const;
/** Names that would touch an object's prototype instead of adding a field. */
const UNSAFE_NAMES = new Set(["__proto__", "constructor", "prototype"]);

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function resolvePointer(root: unknown, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined; // only references inside the same document
  let node: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    const part = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObject(node) || !Object.hasOwn(node, part)) return undefined;
    node = node[part];
  }
  return node;
}

/**
 * Copy the supported keywords of `raw`, with local references resolved.
 * Undefined when `raw` is no schema, or is too large to copy whole (a cut
 * schema would accept or refuse the wrong inputs).
 */
export function normalizeSchema(raw: unknown, root: unknown = raw): JsonSchema | undefined {
  let nodes = 0;
  let overflow = false;
  const copy = (value: unknown, depth: number, refs: readonly string[]): JsonSchema => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) {
      overflow = true;
      return {};
    }
    if (!isObject(value)) return {};
    const out: JsonSchema = {};
    const ref = value.$ref;
    if (typeof ref === "string") {
      // A recursive type accepts anything below its first level.
      if (refs.includes(ref)) return {};
      const target = resolvePointer(root, ref);
      if (target === undefined) return {};
      Object.assign(out, copy(target, depth + 1, [...refs, ref]));
    }
    const type = value.type;
    if (typeof type === "string") out.type = type;
    else if (Array.isArray(type)) out.type = type.filter((t): t is string => typeof t === "string");
    if (Array.isArray(value.enum)) {
      if (value.enum.length > MAX_ENUM) overflow = true;
      else out.enum = value.enum.map(plain);
    }
    if (value.const !== undefined) out.const = plain(value.const);
    if (value.default !== undefined) out.default = plain(value.default);
    const description = catalogText(value.description);
    if (description) out.description = description.slice(0, MAX_DESCRIPTION);
    for (const k of NUMERIC) {
      const n = value[k];
      if (typeof n === "number" && Number.isFinite(n)) out[k] = n;
      // OpenAPI 3.0 writes exclusive bounds as a flag on minimum and maximum.
      else if (typeof n === "boolean" && k.startsWith("exclusive")) {
        (out as Record<string, unknown>)[k] = n;
      }
    }
    if (typeof value.pattern === "string") out.pattern = value.pattern.slice(0, 500);
    if (typeof value.format === "string") out.format = value.format.slice(0, 40);
    if (value.nullable === true) out.nullable = true;
    if (value.deprecated === true) out.deprecated = true;
    const special = value["x-special-values"];
    if (Array.isArray(special)) out.special_values = special.map(plain);
    else if (isObject(special)) out.special_values = Object.keys(special).map(plain);
    if (isObject(value.properties)) {
      out.properties = {};
      for (const [name, sub] of Object.entries(value.properties)) {
        if (!UNSAFE_NAMES.has(name)) out.properties[name] = copy(sub, depth + 1, refs);
      }
    }
    if (Array.isArray(value.required)) {
      out.required = value.required.filter((r): r is string => typeof r === "string");
    }
    if (typeof value.additionalProperties === "boolean") {
      out.additionalProperties = value.additionalProperties;
    } else if (isObject(value.additionalProperties)) {
      out.additionalProperties = copy(value.additionalProperties, depth + 1, refs);
    }
    if (isObject(value.items)) out.items = copy(value.items, depth + 1, refs);
    for (const k of ["anyOf", "oneOf", "allOf"] as const) {
      const list = value[k];
      if (Array.isArray(list)) out[k] = list.map((s) => copy(s, depth + 1, refs));
    }
    return out;
  };
  if (!isObject(raw)) return undefined;
  const result = copy(raw, 0, []);
  return overflow ? undefined : result;
}

/** A default or enum value as inert data (control characters removed from text). */
function plain(value: unknown): unknown {
  if (typeof value === "string") {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
    return value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
  }
  if (Array.isArray(value)) return value.map(plain);
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !UNSAFE_NAMES.has(k))
        .map(([k, v]) => [k, plain(v)]),
    );
  }
  return value;
}

/** The schema without descriptions: a reworded help text is not a new contract. */
export function contractOf(schema: JsonSchema): JsonSchema {
  const map = (s: JsonSchema): JsonSchema => {
    const { description: _omitted, ...rest } = s;
    const out: JsonSchema = { ...rest };
    if (s.properties) {
      out.properties = Object.fromEntries(
        Object.entries(s.properties).map(([k, v]) => [k, map(v)]),
      );
    }
    if (s.required) out.required = [...s.required].sort();
    if (s.items) out.items = map(s.items);
    if (isObject(s.additionalProperties)) out.additionalProperties = map(s.additionalProperties);
    for (const k of ["anyOf", "oneOf", "allOf"] as const) if (s[k]) out[k] = s[k]?.map(map);
    return out;
  };
  return map(schema);
}
