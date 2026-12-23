/** Deterministic difference between two versions of a provider's input schema. Runtime-neutral. */

import { type JsonSchema, contractOf } from "./json-schema.js";
import { canonicalJson } from "./provenance.js";
import { type FieldChange, diffFields } from "./snapshot.js";

export interface SchemaDiff {
  /** Input paths, e.g. "prompt", "images[]", "voice.speed". */
  added: string[];
  removed: string[];
  required_added: string[];
  required_removed: string[];
  changed: Array<{ path: string; fields: FieldChange[] }>;
  /** A request that was valid before may now be refused. */
  breaking: boolean;
}

interface Flat {
  fields: Map<string, Record<string, unknown>>;
  required: Set<string>;
}

function flatten(schema: JsonSchema): Flat {
  const flat: Flat = { fields: new Map(), required: new Set() };
  const walk = (s: JsonSchema, path: string) => {
    if (path) {
      const { properties: _p, required: _r, items, ...own } = s;
      flat.fields.set(path, own as Record<string, unknown>);
      if (items) walk(items, `${path}[]`);
    }
    for (const [name, sub] of Object.entries(s.properties ?? {})) {
      walk(sub, path ? `${path}.${name}` : name);
    }
    for (const name of s.required ?? []) flat.required.add(path ? `${path}.${name}` : name);
  };
  walk(contractOf(schema), "");
  return flat;
}

const LOWER = new Set(["minimum", "exclusiveMinimum", "minLength", "minItems"]);
const UPPER = new Set(["maximum", "exclusiveMaximum", "maxLength", "maxItems"]);

function tightens({ field, from, to }: FieldChange): boolean {
  if (field === "default" || field === "deprecated") return false;
  if (LOWER.has(field)) return to !== null && (from === null || Number(to) > Number(from));
  if (UPPER.has(field)) return to !== null && (from === null || Number(to) < Number(from));
  if (field === "enum") {
    if (!Array.isArray(to)) return false;
    if (!Array.isArray(from)) return true;
    const allowed = new Set(to.map(canonicalJson));
    return from.some((v) => !allowed.has(canonicalJson(v)));
  }
  if (field === "nullable") return from === true;
  // A constraint that disappeared accepts more; a new or different one may refuse.
  return to !== null;
}

export function diffSchemas(from: JsonSchema, to: JsonSchema): SchemaDiff {
  const a = flatten(from);
  const b = flatten(to);
  const missing = (x: Iterable<string>, y: { has(k: string): boolean }) =>
    [...x].filter((k) => !y.has(k)).sort();
  const changed = [...b.fields.keys()]
    .filter((path) => a.fields.has(path))
    .sort()
    .map((path) => ({
      path,
      fields: diffFields(a.fields.get(path) as object, b.fields.get(path) as object),
    }))
    .filter((c) => c.fields.length > 0);
  const removed = missing(a.fields.keys(), b.fields);
  const required_added = missing(b.required, a.required);
  return {
    added: missing(b.fields.keys(), a.fields),
    removed,
    required_added,
    required_removed: missing(a.required, b.required),
    changed,
    breaking:
      removed.length > 0 ||
      required_added.length > 0 ||
      changed.some((c) => c.fields.some(tightens)),
  };
}
