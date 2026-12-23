/** Untrusted provider schemas: what is copied, how inputs are checked, what counts as breaking. */

import { describe, expect, it } from "vitest";
import {
  categoryCapability,
  excludedCategory,
  safeModelId,
} from "../../../../src/catalog/discovery/categories.js";
import { checkInput } from "../../../../src/catalog/discovery/input-check.js";
import { type JsonSchema, normalizeSchema } from "../../../../src/catalog/discovery/json-schema.js";
import { diffSchemas } from "../../../../src/catalog/discovery/schema-diff.js";
import { findNodeOnlyUses, formatNodeOnlyUses } from "../../../helpers/import-graph.js";

const object = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
});

describe("normalizeSchema", () => {
  it("resolves local references only and ends recursive types", () => {
    const doc = {
      schemas: {
        In: {
          type: "object",
          properties: {
            node: { $ref: "#/schemas/Node" },
            remote: { $ref: "https://evil.example.com/s.json" },
          },
        },
        Node: { type: "object", properties: { child: { $ref: "#/schemas/Node" } } },
      },
    };
    expect(normalizeSchema(doc.schemas.In, doc)).toEqual({
      type: "object",
      properties: {
        node: { type: "object", properties: { child: {} } },
        remote: {},
      },
    });
  });

  it("drops prototype names, control characters and unknown keywords", () => {
    const raw = JSON.parse(
      '{"type":"object","x-run":"rm -rf /","properties":{"__proto__":{"type":"string"},"a":{"type":"string","description":"hi\\u001b[31m","default":"x\\u0007"}}}',
    );
    const schema = normalizeSchema(raw);
    expect(Object.keys(schema?.properties ?? {})).toEqual(["a"]);
    expect(JSON.stringify(schema)).not.toMatch(/\\u001b|\\u0007|rm -rf/);
  });

  it("refuses a schema that is too large or too deep instead of cutting it", () => {
    let deep: object = { type: "string" };
    for (let i = 0; i < 20; i++) deep = { type: "object", properties: { x: deep } };
    expect(normalizeSchema(deep)).toBeUndefined();
    const wide = Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`f${i}`, {}]));
    expect(normalizeSchema({ type: "object", properties: wide })).toBeUndefined();
    expect(normalizeSchema("nope")).toBeUndefined();
  });
});

describe("checkInput", () => {
  const errors = (schema: JsonSchema, input: Record<string, unknown>, opts = {}) =>
    checkInput(schema, input, opts).errors.map((e) => `${e.path} ${e.message}`);

  it("names the nested path of each problem", () => {
    const schema = object({
      images: {
        type: "array",
        minItems: 1,
        items: object({ url: { type: "string" }, w: { type: "integer", exclusiveMinimum: 0 } }, [
          "url",
        ]),
      },
    });
    expect(errors(schema, { images: [{ url: "x", w: 0 }, { w: 2.5 }] })).toEqual([
      "images[0].w must be greater than 0",
      "images[1].url is required",
      "images[1].w must be integer, got number",
    ]);
  });

  it("accepts nullable fields, unions, and the provider's own out-of-range special values", () => {
    const schema = object({
      a: { type: "string", nullable: true },
      size: {
        anyOf: [{ type: "string", enum: ["big"] }, object({ w: { type: "integer" } }, ["w"])],
      },
      duration: { type: "integer", minimum: 4, special_values: [-1] },
    });
    expect(errors(schema, { a: null, size: { w: 3 }, duration: -1 })).toEqual([]);
    expect(errors(schema, { size: "small" })).toHaveLength(1);
    expect(errors(schema, { duration: 1 })).toEqual(["duration must be at least 4"]);
  });

  it("never runs a provider's pattern", () => {
    const schema = object({ a: { type: "string", pattern: "^(a+)+$" } });
    const started = Date.now();
    const result = checkInput(schema, { a: `${"a".repeat(5000)}!` });
    expect(Date.now() - started).toBeLessThan(200);
    expect(result.valid).toBe(true);
    expect(result.warnings).toHaveLength(1);
  });

  it("allows a missing required field only where the runner fills its default", () => {
    const schema = object(
      { fps: { type: "integer", default: 24 }, prompt: { type: "string", default: "a cat" } },
      ["fps", "prompt"],
    );
    const filling = { fills_required_defaults: true, never_filled: new Set(["prompt"]) };
    expect(errors(schema, {})).toEqual(["fps is required", "prompt is required"]);
    expect(errors(schema, {}, filling)).toHaveLength(1);
    expect(errors(schema, {}, filling)[0]).toMatch(/^prompt /);
  });
});

describe("diffSchemas", () => {
  const base = object({ a: { type: "integer", maximum: 10, enum: [1, 2] } }, ["a"]);
  const of = (a: JsonSchema, required = ["a"]) => diffSchemas(base, object({ a }, required));

  it("calls only narrower inputs breaking", () => {
    expect(of({ type: "integer", maximum: 20, enum: [1, 2, 3] }).breaking).toBe(false);
    expect(of({ type: "integer", maximum: 10, enum: [1] }).breaking).toBe(true);
    expect(of({ type: "integer", maximum: 5, enum: [1, 2] }).breaking).toBe(true);
    expect(of({ type: "string", maximum: 10, enum: [1, 2] }).breaking).toBe(true);
    expect(of({ type: "integer", maximum: 10, enum: [1, 2] }, [])).toMatchObject({
      required_removed: ["a"],
      breaking: false,
    });
  });
});

describe("categories", () => {
  it("maps only categories that settle one task", () => {
    expect(categoryCapability("image-to-3d")).toEqual({
      tasks: ["3d"],
      input_modalities: ["image"],
      output_modalities: ["3d"],
    });
    expect(categoryCapability("text-to-audio").tasks).toEqual([]);
    expect(categoryCapability("constructor-to-toString")).toEqual({
      tasks: [],
      input_modalities: [],
      output_modalities: [],
    });
    expect(excludedCategory("image-to-text")).toBe("text_only");
    expect(excludedCategory("speech-to-text")).toBeUndefined();
  });

  it("accepts only ids that are safe as a URL path and one argument", () => {
    expect(safeModelId("acme/model-1.5/edit")).toBe("acme/model-1.5/edit");
    for (const id of ["--input", "../x", "a/../b", "a b", "a;b", "a//b", "", 3, "x".repeat(201)]) {
      expect(safeModelId(id), String(id)).toBeUndefined();
    }
  });
});

it("runs outside Node: no built-in is reachable from the shared discovery code", () => {
  for (const file of [
    "discovery-query.ts",
    "adapters/fal.ts",
    "adapters/atlas.ts",
    "adapters/wavespeed.ts",
  ]) {
    const uses = findNodeOnlyUses(`src/catalog/discovery/${file}`);
    expect(uses, formatNodeOnlyUses(uses)).toEqual([]);
  }
});
