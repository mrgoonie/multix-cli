/**
 * `multix fish dictionaries` driven through commander with global fetch
 * stubbed: the documented paths and bodies, the rules-file checks that send
 * nothing, and a 409 publish conflict reported once and never re-sent.
 * No network.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run as runState } from "../../../../src/agent/run-state.js";
import { classifyError } from "../../../../src/core/error-classify.js";
import { HttpError } from "../../../../src/core/errors.js";
import { registerFishCommands } from "../../../../src/providers/fish/commands/index.js";
import { versionRulesFromJson } from "../../../../src/providers/fish/dictionaries-client.js";

const KEY = "fish-SECRET_KEY_VALUE";
const DICT = "9b2f5c0d4e6a4f4c8a1d3e5f7a9b0c2d";
const V1 = "1c3e5a7b9d0f4a2c8e6b4d1f3a5c7e9b";
const V2 = "2d4f6b8c0e1a3b5c7d9e1f3a5b7c9d0e";
const BASE = "https://api.fish.audio/v1/pronunciation-dictionaries";

interface Call {
  method: string;
  url: string;
  headers: Headers;
  body: unknown;
}

let tmp: string;
let stdout: string[];
let calls: Call[];

function stubFetch(respond: (call: Call) => Response) {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const call = {
      method: init?.method ?? "GET",
      url,
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
    };
    calls.push(call);
    return respond(call);
  });
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });

const dictionary = (latest: string | null) => ({
  id: DICT,
  name: "Product names",
  description: "",
  latest_version_id: latest,
  item_count: latest ? 2 : 0,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
});

const RULES = [
  { key: "Kubernetes", value: "K UW2 B ER0 N EH1 T IY0 Z" },
  { key: "k8s", value: "Kubernetes", type: "alias" },
];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-fish-dict-"));
  vi.stubEnv("FISH_API_KEY", KEY);
  vi.stubEnv("NO_COLOR", "1");
  stdout = [];
  calls = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    stdout.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  runState.json = false;
  runState.data = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function run(...args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeErr: () => {}, writeOut: () => {} });
  registerFishCommands(program);
  await program.parseAsync(["node", "multix", "fish", "dictionaries", ...args]);
}

const jsonResult = () => JSON.parse(stdout.find((l) => l.startsWith("{")) ?? "{}");

function rulesFile(value: unknown): string {
  const file = path.join(tmp, "rules.json");
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
}

describe("fish dictionaries reads", () => {
  it("lists with page_size and cursor and passes the bearer key", async () => {
    stubFetch(() => json({ dictionaries: [dictionary(V1)], has_more: true, next_cursor: "c2" }));
    runState.json = true;
    await run("list", "--page-size", "5", "--cursor", "c1");
    expect(calls[0]?.url).toBe(`${BASE}?page_size=5&cursor=c1`);
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(jsonResult()).toMatchObject({
      items: [{ id: DICT, latest_version_id: V1, item_count: 2 }],
      has_more: true,
      next_cursor: "c2",
    });
    expect(stdout.join("\n")).not.toContain(KEY);
  });

  it("gets a dictionary, a version with its rules, and the version list", async () => {
    stubFetch((call) => {
      if (call.url.endsWith(`/versions/${V1}`)) {
        return json({ id: V1, dictionary_id: DICT, description: "", item_count: 2, items: RULES });
      }
      if (call.url.includes("/versions?")) {
        return json({
          versions: [{ id: V1, dictionary_id: DICT, description: "" }],
          has_more: false,
        });
      }
      return json(dictionary(V1));
    });
    runState.json = true;
    await run("get", DICT);
    await run("get", DICT, "--version-id", V1);
    await run("versions", DICT);
    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/${DICT}`,
      `${BASE}/${DICT}/versions/${V1}`,
      `${BASE}/${DICT}/versions?page_size=30`,
    ]);
    const results = stdout.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
    expect(results[1].items).toEqual([
      { key: "Kubernetes", value: RULES[0]?.value, type: "phoneme", case_sensitive: false },
      { key: "k8s", value: "Kubernetes", type: "alias", case_sensitive: false },
    ]);
  });

  it("refuses an id that is not safe in a URL path before sending", async () => {
    stubFetch(() => json({}));
    await expect(run("get", "../model")).rejects.toThrow(/not a Fish Audio dictionary id/);
    expect(calls).toHaveLength(0);
  });
});

describe("fish dictionaries writes", () => {
  it("creates with the documented body", async () => {
    stubFetch(() => json(dictionary(null), 201));
    runState.json = true;
    await run("create", "--name", "Product names", "--description", "Brands");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: BASE,
      body: { name: "Product names", description: "Brands" },
    });
    expect(jsonResult()).toMatchObject({ id: DICT, latest_version_id: null });
  });

  it("publishes the complete rule list with the expected latest version", async () => {
    stubFetch(() =>
      json(
        {
          id: V2,
          dictionary_id: DICT,
          description: "",
          version_number: 2,
          item_count: 2,
          items: RULES,
        },
        201,
      ),
    );
    runState.json = true;
    await run(
      "publish",
      DICT,
      "--rules-file",
      rulesFile({ items: RULES }),
      "--expected-latest",
      V1,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: `${BASE}/${DICT}/versions`,
      body: { expected_latest_version_id: V1, items: RULES },
    });
    expect(jsonResult()).toMatchObject({ id: V2, tts_reference: `${DICT}@${V2}` });
    expect(jsonResult().items).toBeUndefined();
  });

  it("sends null for the first version with --expected-latest none", async () => {
    stubFetch(() => json({ id: V1, dictionary_id: DICT, description: "" }, 201));
    await run("publish", DICT, "--rules-file", rulesFile(RULES), "--expected-latest", "none");
    expect(calls[0]?.body).toMatchObject({ expected_latest_version_id: null });
  });

  it("reports a 409 as a conflict, once, and never re-sends", async () => {
    stubFetch(() => json({ status: 409, message: "expected_latest_version_id is stale" }, 409));
    const err = await run(
      "publish",
      DICT,
      "--rules-file",
      rulesFile(RULES),
      "--expected-latest",
      V1,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(409);
    expect((err as Error).message).toMatch(/Conflict: dictionary .* has a newer version than/);
    expect((err as Error).message).toContain("Nothing was published");
    expect(classifyError(err)).toMatchObject({
      code: "PROVIDER_REJECTED",
      retryable: false,
      http_status: 409,
    });
    expect(calls).toHaveLength(1);
  });

  it("refuses a missing guard, duplicate keys and bad rules before sending", async () => {
    stubFetch(() => json({}));
    await expect(run("publish", DICT, "--rules-file", rulesFile(RULES))).rejects.toThrow(
      /--expected-latest/,
    );
    const dup = [RULES[0], { key: "Kubernetes", value: "x" }];
    await expect(
      run("publish", DICT, "--rules-file", rulesFile(dup), "--expected-latest", "none"),
    ).rejects.toThrow(/appears twice/);
    expect(() => versionRulesFromJson([])).toThrow(/1 to 5000 rules/);
    expect(() => versionRulesFromJson([{ key: "a", value: "<|phoneme_start|>x" }])).toThrow(
      /phoneme_start/,
    );
    expect(calls).toHaveLength(0);
  });
});
