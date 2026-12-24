/**
 * Check a request against a provider's discovered input schema without
 * sending it. Refuses what the schema clearly does not accept, warns about
 * what it cannot decide (unknown fields, patterns, formats).
 * Runtime-neutral.
 */

import type { JsonSchema } from "./json-schema.js";
import { canonicalJson } from "./provenance.js";

export interface InputIssue {
  /** Input path, e.g. "duration" or "images[2].url"; "" for the whole input. */
  path: string;
  message: string;
}

export interface InputCheckResult {
  valid: boolean;
  errors: InputIssue[];
  warnings: InputIssue[];
}

export interface InputCheckOptions {
  /**
   * The multix runner sends the schema default of a required field that is not
   * given, so such a field is a warning, not an error.
   */
  fills_required_defaults?: boolean;
  /** Fields whose schema default is only an example and is never filled in. */
  never_filled?: ReadonlySet<string>;
}

const MAX_ISSUES = 50;
const UNKNOWN_FIELD = "is not in the provider's schema";

function typeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function typeMatches(expected: string, actual: string): boolean {
  return expected === actual || (expected === "number" && actual === "integer");
}

const show = (v: unknown) => {
  const s = canonicalJson(v);
  return s.length > 80 ? `${s.slice(0, 77)}...` : s;
};

function listed(values: readonly unknown[]): string {
  const shown = values.slice(0, 20).map(show).join(", ");
  return values.length > 20 ? `${shown}, … (${values.length} values)` : shown;
}

/** Equal as JSON, or the same scalar written as text and number (schemas mix `5` and `"5"`). */
function sameValue(a: unknown, b: unknown): boolean {
  if (canonicalJson(a) === canonicalJson(b)) return true;
  const scalar = (v: unknown) => typeof v === "string" || typeof v === "number";
  return scalar(a) && scalar(b) && String(a) === String(b);
}

class Checker {
  errors: InputIssue[] = [];
  warnings: InputIssue[] = [];
  constructor(private readonly opts: InputCheckOptions) {}

  private error(path: string, message: string) {
    if (this.errors.length < MAX_ISSUES) this.errors.push({ path, message });
  }
  private warn(path: string, message: string) {
    if (this.warnings.length < MAX_ISSUES) this.warnings.push({ path, message });
  }

  check(schema: JsonSchema, value: unknown, path: string): void {
    if (value === null && schema.nullable) return;
    const actual = typeName(value);
    const types = schema.type === undefined ? [] : [schema.type].flat();
    if (types.length && !types.some((t) => typeMatches(t, actual))) {
      this.error(path, `must be ${types.join(" or ")}, got ${actual}`);
      return;
    }
    // Providers list values their own limits exclude (a duration of -1 for "auto").
    const accepted = [...(schema.special_values ?? []), schema.default];
    if (accepted.some((a) => a !== undefined && sameValue(a, value))) return;
    if (schema.const !== undefined && !sameValue(schema.const, value)) {
      this.error(path, `must be ${show(schema.const)}`);
    } else if (schema.enum && !schema.enum.some((e) => sameValue(e, value))) {
      this.error(path, `${show(value)} is not one of ${listed(schema.enum)}`);
    }
    if (schema.deprecated) this.warn(path, "the provider marks this field deprecated");
    if (typeof value === "number") this.checkNumber(schema, value, path);
    if (typeof value === "string") this.checkString(schema, value, path);
    if (Array.isArray(value)) this.checkArray(schema, value, path);
    if (actual === "object") this.checkObject(schema, value as Record<string, unknown>, path);
    this.checkCombined(schema, value, path);
  }

  private checkNumber(s: JsonSchema, v: number, path: string) {
    const low = s.exclusiveMinimum === true ? s.minimum : s.exclusiveMinimum;
    const high = s.exclusiveMaximum === true ? s.maximum : s.exclusiveMaximum;
    if (typeof low === "number" && v <= low) this.error(path, `must be greater than ${low}`);
    else if (s.minimum !== undefined && v < s.minimum) {
      this.error(path, `must be at least ${s.minimum}`);
    }
    if (typeof high === "number" && v >= high) this.error(path, `must be less than ${high}`);
    else if (s.maximum !== undefined && v > s.maximum) {
      this.error(path, `must be at most ${s.maximum}`);
    }
  }

  private checkString(s: JsonSchema, v: string, path: string) {
    const length = [...v].length;
    if (s.minLength !== undefined && length < s.minLength) {
      this.error(path, `needs at least ${s.minLength} character(s)`);
    }
    if (s.maxLength !== undefined && length > s.maxLength) {
      this.error(path, `allows at most ${s.maxLength} characters, got ${length}`);
    }
    // A provider's regular expression is never run: it could be built to hang.
    if (s.pattern) this.warn(path, `not checked against the pattern ${show(s.pattern)}`);
  }

  private checkArray(s: JsonSchema, v: unknown[], path: string) {
    if (s.minItems !== undefined && v.length < s.minItems) {
      this.error(path, `needs at least ${s.minItems} item(s), got ${v.length}`);
    }
    if (s.maxItems !== undefined && v.length > s.maxItems) {
      this.error(path, `accepts at most ${s.maxItems} item(s), got ${v.length}`);
    }
    if (s.items) for (const [i, item] of v.entries()) this.check(s.items, item, `${path}[${i}]`);
  }

  private checkObject(s: JsonSchema, v: Record<string, unknown>, path: string) {
    const at = (name: string) => (path ? `${path}.${name}` : name);
    for (const name of s.required ?? []) {
      if (Object.hasOwn(v, name) && v[name] !== undefined) continue;
      const def = s.properties?.[name]?.default;
      const filled =
        this.opts.fills_required_defaults &&
        path === "" &&
        def !== undefined &&
        def !== "" &&
        !this.opts.never_filled?.has(name);
      if (filled) this.warn(at(name), `not given; multix sends the listed default ${show(def)}`);
      else this.error(at(name), "is required");
    }
    for (const [name, sub] of Object.entries(v)) {
      const known = s.properties && Object.hasOwn(s.properties, name);
      if (known) this.check(s.properties?.[name] as JsonSchema, sub, at(name));
      else if (s.additionalProperties === false) this.error(at(name), "is not an accepted field");
      else if (typeof s.additionalProperties === "object") {
        this.check(s.additionalProperties, sub, at(name));
      } else if (s.properties && s.additionalProperties === undefined && !s.allOf) {
        this.warn(at(name), UNKNOWN_FIELD);
      }
    }
  }

  private checkCombined(s: JsonSchema, v: unknown, path: string) {
    for (const part of s.allOf ?? []) {
      const c = new Checker(this.opts);
      c.check(part, v, path);
      for (const e of c.errors) this.error(e.path, e.message);
      // One part does not know the fields of the others, so it cannot call a field unknown.
      for (const w of c.warnings) if (w.message !== UNKNOWN_FIELD) this.warn(w.path, w.message);
    }
    for (const options of [s.anyOf, s.oneOf]) {
      if (!options?.length) continue;
      const tries = options.map((o) => {
        const c = new Checker(this.opts);
        c.check(o, v, path);
        return c;
      });
      const ok = tries.find((t) => t.errors.length === 0);
      if (ok) {
        for (const w of ok.warnings) this.warn(w.path, w.message);
        continue;
      }
      // Report the closest form: the one that failed deepest, else the fewest problems.
      const closest = [...tries].sort((a, b) => a.errors.length - b.errors.length)[0] as Checker;
      const deeper = tries.find((t) => t.errors.some((e) => e.path !== path)) ?? closest;
      if (tries.length > 1 && deeper.errors.every((e) => e.path === path)) {
        const wants = [...new Set(tries.flatMap((t) => t.errors.map((e) => e.message)))];
        this.error(path, wants.join("; or "));
      } else for (const e of deeper.errors) this.error(e.path, e.message);
    }
  }
}

export function checkInput(
  schema: JsonSchema,
  input: Record<string, unknown>,
  opts: InputCheckOptions = {},
): InputCheckResult {
  const checker = new Checker(opts);
  checker.check(schema, input, "");
  const { errors, warnings } = checker;
  return { valid: errors.length === 0, errors, warnings };
}
