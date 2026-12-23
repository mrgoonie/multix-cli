/**
 * `multix catalog discover|schema|validate|changes` through commander with a
 * fixture fetch and a private cache directory, and proof that what discovery
 * reads never reaches `catalog compare` or a --max-cost check.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../../../src/agent/run-state.js";
import { checkBudget, estimateCommand } from "../../../src/budget/command-cost.js";
import { catalogQuery } from "../../../src/catalog/catalog-query.js";
import { registerCommands } from "../../../src/commands/index.js";
import { ValidationError } from "../../../src/core/errors.js";
import {
  type Catalogue,
  type FixtureFetch,
  atlasModel,
  catalogue,
  falModel,
  fixtureFetch,
} from "../../helpers/discovery-fixtures.js";

// biome-ignore lint/suspicious/noExplicitAny: payloads are checked field by field
type Payload = any;

let tmp: string;
let stdout: string[];
let data: Catalogue;
let http: FixtureFetch;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-discovery-cmd-"));
  vi.stubEnv("MULTIX_CACHE_DIR", tmp);
  vi.stubEnv("WAVESPEED_API_KEY", "wave-secret-key");
  data = catalogue();
  http = fixtureFetch(data);
  vi.stubGlobal("fetch", http.fetch);
  stdout = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
    stdout.push(a.map(String).join(" "));
  });
});

afterEach(() => {
  run.json = false;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function text(...args: string[]): Promise<string> {
  const program = new Command().name("multix").enablePositionalOptions();
  program.exitOverride();
  registerCommands(program);
  stdout = [];
  await program.parseAsync(["node", "multix", "catalog", ...args]);
  return stdout.join("\n");
}

async function json(...args: string[]): Promise<Payload> {
  run.json = true;
  try {
    return JSON.parse(await text(...args));
  } finally {
    run.json = false;
  }
}

describe("multix catalog discover", () => {
  it("finds a new listed model, its inputs, and the run it would be, for free", async () => {
    const found = await json(
      "discover",
      "--task",
      "image",
      "--provider",
      "fal",
      "--query",
      "paint",
    );
    expect(found).toMatchObject({ schema: "multix.discovery/v1", view: "models", total: 1 });
    const { id, run: state } = found.models[0];
    expect(state.state).toBe("schema_unread");

    const schema = await json("schema", id);
    expect(schema.input_schema.required).toEqual(["prompt"]);
    expect(schema.model.run).toMatchObject({ state: "runnable", runner: "fal run" });

    const check = await json("validate", id, "--input", '{"prompt":"a fox"}');
    expect(check.dry_run.argv).toEqual([
      "multix",
      "fal",
      "run",
      "acme/paint",
      "--input",
      '{"prompt":"a fox"}',
    ]);
    // The source and revision are the same object in every view.
    expect(check.sources).toEqual(schema.sources);
    expect(check.sources[0].revision).toBe(found.sources[0].revision);
  });

  it("keeps the copy on disk between runs, without keys, and reads again on --refresh", async () => {
    await json("discover");
    const calls = http.calls.length;
    expect((await json("discover")).sources.map((s: Payload) => s.state)).toEqual([
      "cached",
      "cached",
      "cached",
    ]);
    expect(http.calls).toHaveLength(calls);
    const dir = path.join(tmp, "discovery");
    const files = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8"));
    expect(files.join()).not.toContain("wave-secret-key");
    await json("discover", "--provider", "atlas", "--refresh");
    expect(http.calls).toHaveLength(calls + 1);
  });

  it("prints source states, run states and quoted commands for people", async () => {
    const list = await text("discover", "--provider", "atlas");
    expect(list).toMatch(/^atlas: fresh, 3 models/);
    expect(list).toMatch(/atlas:acme\/refs {2}video \(no category\) {2}\[schema_unread\]/);
    const check = await text("validate", "fal:acme/paint", "--input", '{"prompt":"it\'s"}');
    expect(check).toContain(`multix fal run acme/paint --input '{"prompt":"it'\\''s"}'`);
    expect(check).toContain("cost unknown here");
  });

  it("fails with the reasons when the schema refuses the input", async () => {
    const refused = text("validate", "fal:acme/paint", "--input", '{"steps":99}');
    await expect(refused).rejects.toBeInstanceOf(ValidationError);
    await expect(refused).rejects.toThrow(/prompt is required.*Nothing was sent/);
    expect(stdout.join("\n")).toContain("error: steps must be at most 12");
  });

  it("lists observed changes after a second read", async () => {
    await json("discover", "--provider", "fal");
    data.fal.push(falModel("acme/newcomer", "text-to-video"));
    await json("discover", "--provider", "fal", "--refresh");
    const { changes } = await json("changes", "--kind", "added");
    expect(changes).toEqual([expect.objectContaining({ id: "fal:acme/newcomer", kind: "added" })]);
    expect(await text("changes")).toMatch(/added {6}fal:acme\/newcomer/);
  });

  it("rejects bad paging and unknown filters", async () => {
    await expect(json("discover", "--limit", "x")).rejects.toBeInstanceOf(ValidationError);
    await expect(json("discover", "--provider", "replicate")).rejects.toThrow(/No discovery/);
    await expect(json("discover", "--run", "maybe")).rejects.toThrow(/Invalid run/);
  });
});

describe("price and budget gates", () => {
  it("does not let a listed price rank, quote or prove a budget", async () => {
    const request = {
      view: "compare" as const,
      task: "video",
      resolution: "720p",
      duration_s: 5,
      audio: false,
      aspect_ratio: "16:9",
      at: new Date("2026-12-01T00:00:00Z"),
    };
    const before = catalogQuery(request, () => true, []);
    // A listing that claims to be nearly free, for a model multix does not price.
    data.atlas.push(
      atlasModel("acme/cheap", "Video", ["text-to-video"], {
        price: { actual: { base_price: "0.000001", unit: "second" } },
      }),
    );
    const listed = await json("discover", "--provider", "atlas", "--query", "cheap");
    expect(listed.models[0].listed_prices[0].usd).toBe(0.000001);
    const after = catalogQuery(request, () => true, []);
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).not.toContain("acme/cheap");

    const estimate = estimateCommand(
      "atlas run",
      { input: '{"prompt":"x","duration":5}' },
      { model: "acme/cheap" },
    );
    expect(estimate.high_usd ?? null).toBeNull();
    expect(() => checkBudget(estimate, 100, "strict")).toThrow();
  });
});
