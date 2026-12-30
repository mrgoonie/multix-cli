/** A hosted `prompt extract` takes an uploaded file or a public URL, never a server path. */

import { describe, expect, it } from "vitest";
import { limitsFrom } from "../src/config.js";
import { prepareRun } from "../src/jobs/run-argv-builder.js";

const limits = limitsFrom({});
const run = (request: Parameters<typeof prepareRun>[0]) => prepareRun(request, limits);

describe("multix_run prompt extract", () => {
  it("accepts a public https URL and an uploaded file", () => {
    const url = run({ command: "prompt extract", args: ["https://youtu.be/dQw4w9WgXcQ"] });
    expect(url.argv).toEqual(["prompt", "extract", "--", "https://youtu.be/dQw4w9WgXcQ"]);
    expect(url.price.holdUsd).toBeGreaterThan(0);
    const file = run({
      command: "prompt extract",
      inputs: { source: "https://example.com/a.png" },
    });
    expect(file.inputs).toHaveLength(1);
  });

  it("refuses paths, private hosts, the local library and other models", () => {
    for (const source of ["/etc/passwd", "a.png", "http://example.com/x", "https://127.0.0.1/x"]) {
      expect(() => run({ command: "prompt extract", args: [source] })).toThrow();
    }
    const args = ["https://example.com/a"];
    const refused: Record<string, string | boolean>[] = [
      { save: true },
      { dir: "/tmp" },
      { remote: true },
      { url: "https://example.com" },
      { model: "gemini-4-carbon" },
    ];
    for (const options of refused) {
      expect(() => run({ command: "prompt extract", args, options })).toThrow();
    }
    expect(() => run({ command: "prompt list" })).toThrow();
  });
});

describe("multix_run prompt verify", () => {
  it("takes an uploaded recipe and reference, never the library or a server path", () => {
    const inputs = {
      recipe: "https://example.com/recipe.json",
      reference: "https://example.com/a.png",
    };
    const prepared = run({ command: "prompt verify", inputs });
    expect(prepared.inputs).toHaveLength(2);
    expect(prepared.price.holdUsd).toBeGreaterThan(0);
    expect(() => run({ command: "prompt verify", args: ["prm_0123"] })).toThrow();
    const refused: Record<string, string | boolean>[] = [
      { remote: true },
      { dir: "/tmp" },
      { "judge-model": "gemini-x" },
    ];
    for (const options of refused) {
      expect(() => run({ command: "prompt verify", inputs, options })).toThrow();
    }
  });
});
