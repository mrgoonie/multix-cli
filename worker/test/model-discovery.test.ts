/**
 * Provider discovery on the server: the MCP tool, the REST routes and
 * /models.json answer from one KV snapshot with the CLI's sources, revisions
 * and run states. Providers are fixtures; nothing is submitted.
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  type DiscoveryQuery,
  discoveryQuery,
} from "../../src/catalog/discovery/discovery-query.js";
import {
  type Catalogue,
  type FixtureFetch,
  catalogue,
  fixtureFetch,
  tooMany,
} from "../../tests/helpers/discovery-fixtures.js";
import { ApiKeyStore } from "../src/accounts/api-key-store.js";
import type { WorkerEnv } from "../src/config.js";
import { serverDiscovery } from "../src/jobs/server-discovery.js";
import { modelsPage } from "../src/pages/models-page.js";
import { DEFAULT_PREFERENCES } from "../src/pages/preferences.js";
import { buildModelsData } from "../src/routes/models-catalog-data.js";
import {
  type Browser,
  authorizeAndGetToken,
  githubFetch,
  mcpCall,
  newBrowser,
  oauthEnv,
  registerClient,
  signIn,
} from "./oauth-harness.js";

const OCTOCAT = { id: 1, login: "octocat" };
const PROVIDERS = /^https:\/\/(api\.fal\.ai|(api|static)\.atlascloud\.ai|api\.wavespeed\.ai)\//;

// biome-ignore lint/suspicious/noExplicitAny: payloads are checked field by field
type Json = any;

let data: Catalogue;
let http: FixtureFetch;
let env: WorkerEnv;
let browser: Browser;
let key: string;

beforeEach(async () => {
  data = catalogue();
  http = fixtureFetch(data);
  env = oauthEnv({ MULTIX_DISCOVERY_WAVESPEED_KEY: "operator-wave-key" });
  const github = githubFetch(OCTOCAT).fetch;
  browser = newBrowser(env, (input, init) =>
    PROVIDERS.test(input) ? http.fetch(input, init) : github(input, init),
  );
  await signIn(browser);
  key = (await new ApiKeyStore(env.ACCOUNTS_KV).create("gh-1", "ci", ["jobs"])).key;
});

function rest(path: string, body?: unknown): Promise<Response> {
  return browser.request(`/api/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${key}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const restJson = async (path: string, body?: unknown): Promise<Json> => {
  const response = await rest(path, body);
  expect(response.status).toBe(200);
  return response.json();
};

async function toolCaller() {
  const token = await authorizeAndGetToken(browser, await registerClient(browser));
  const call = async (method: string, params: Record<string, unknown> = {}): Promise<Json> =>
    ((await (await mcpCall(browser, token, method, params)).json()) as Json).result;
  return {
    list: () => call("tools/list"),
    discover: (args: Record<string, unknown>) =>
      call("tools/call", { name: "multix_model_discovery", arguments: args }),
  };
}

describe("one answer on every surface", () => {
  it("returns the CLI's payload over MCP and REST, and its states on /models.json", async () => {
    const mcp = await toolCaller();
    const input = { prompt: "a fox" };
    const cases: Array<[DiscoveryQuery, () => Promise<Json>]> = [
      [
        { view: "models", provider: "fal", limit: 200 },
        () => restJson("/model-discovery?view=models&provider=fal&limit=200"),
      ],
      [
        { view: "schema", model: "wavespeed:acme/wave-image" },
        () => restJson("/model-discovery?view=schema&model=wavespeed:acme/wave-image"),
      ],
      [
        { view: "validate", model: "atlas:acme/clip", input },
        () => restJson("/model-discovery/validate", { model: "atlas:acme/clip", input }),
      ],
      [{ view: "changes" }, () => restJson("/model-discovery?view=changes")],
      [{ view: "sources" }, () => restJson("/model-discovery?view=sources")],
    ];
    const deps = serverDiscovery(env, http.fetch);
    if (!deps) throw new Error("no discovery");
    // Fill the shared snapshot first, so every answer below comes from the same copy.
    for (const [q] of cases) await discoveryQuery(q, deps);
    const reads = http.calls.length;
    for (const [q, viaRest] of cases) {
      const core = JSON.parse(JSON.stringify(await discoveryQuery(q, deps)));
      expect(await viaRest(), q.view).toEqual(core);
      const tool = await mcp.discover({ ...q });
      expect(tool.isError, q.view).toBeFalsy();
      expect(tool.structuredContent, q.view).toEqual(core);
    }
    expect(http.calls).toHaveLength(reads);

    const page: Json = await (await browser.request("/models.json")).json();
    const { sources } = await restJson("/model-discovery?view=sources");
    expect(page.discovery).toEqual({ schema: "multix.discovery/v1", sources });
    const { models } = await restJson("/model-discovery?view=models&limit=200");
    for (const m of models) {
      const row = page.rows.find((r: Json) => r.id === m.id);
      expect(row?.discovery, m.id).toMatchObject({ run: m.run, listed: m.listed });
    }
  });

  it("offers the tool as read-only and never starts a job", async () => {
    const mcp = await toolCaller();
    const { tools } = await mcp.list();
    const tool = tools.find((t: Json) => t.name === "multix_model_discovery");
    expect(tool.annotations).toMatchObject({ readOnlyHint: true });
    const refused = await mcp.discover({
      view: "validate",
      model: "fal:acme/paint",
      input: { steps: 99 },
    });
    expect(refused.structuredContent).toMatchObject({ valid: false, dry_run: null });
    const missing = await mcp.discover({ view: "schema", model: "fal:acme/none" });
    expect(missing.isError).toBe(true);
    expect(missing.structuredContent.error.code).toBe("MODEL_NOT_FOUND");
  });
});

describe("REST", () => {
  it("checks parameters, methods and scope", async () => {
    expect((await rest("/model-discovery?view=nope")).status).toBe(400);
    expect((await rest("/model-discovery?view=validate")).status).toBe(400);
    expect((await rest("/model-discovery?limit=-1")).status).toBe(400);
    expect((await rest(`/model-discovery?q=${"x".repeat(200)}`)).status).toBe(400);
    expect((await rest("/model-discovery", {})).status).toBe(405);
    expect((await rest("/model-discovery/validate")).status).toBe(405);
    expect((await rest("/model-discovery/other")).status).toBe(404);
    expect((await rest("/model-discovery/validate", { model: "fal:acme/paint" })).status).toBe(400);
    const extra = { model: "fal:acme/paint", input: {}, run: true };
    expect((await rest("/model-discovery/validate", extra)).status).toBe(400);
    key = (await new ApiKeyStore(env.ACCOUNTS_KV).create("gh-1", "skills", ["skills"])).key;
    expect((await rest("/model-discovery")).status).toBe(403);
  });

  it("answers 503 when a provider's list was never read", async () => {
    http.intercept = () => tooMany();
    const response = await rest("/model-discovery?view=schema&model=fal:acme/paint");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "unavailable" } });
    // The list view still answers with the verified entries and says why.
    const { sources, models } = await restJson("/model-discovery?provider=fal");
    expect(sources[0]).toMatchObject({ state: "unavailable", error: expect.any(String) });
    expect(models.every((m: Json) => m.listed === null)).toBe(true);
  });
});

describe("keys", () => {
  it("reads WaveSpeedAI only with the operator's key and keeps it out of KV and answers", async () => {
    const answer = JSON.stringify(await restJson("/model-discovery?provider=wavespeed"));
    const kv = JSON.stringify([
      ...(env.ACCOUNTS_KV as unknown as { dump(): Map<string, unknown> }).dump(),
    ]);
    expect(http.headers[0]?.authorization).toBe("Bearer operator-wave-key");
    expect(answer + kv).not.toContain("operator-wave-key");
  });

  it("does not fall back to an account's saved key", async () => {
    env.MULTIX_DISCOVERY_WAVESPEED_KEY = undefined;
    const { sources } = await restJson("/model-discovery?provider=wavespeed");
    expect(sources[0]).toMatchObject({ state: "unavailable" });
    expect(http.calls).toEqual([]);
  });
});

describe("/models", () => {
  it("adds models only discovery knows, without inventing a task or a price", async () => {
    const page: Json = await (await browser.request("/models.json")).json();
    const sing = page.rows.find((r: Json) => r.id === "fal:acme/sing");
    expect(sing).toMatchObject({
      kind: "listed",
      tasks: [],
      listed: [],
      rates: [],
      price_link: expect.stringMatching(/^https:/),
      discovery: { category: "text-to-audio", listed: true, run: { state: "schema_unread" } },
    });
    const html = await (await browser.request("/models")).text();
    expect(html).toContain('id="mx-run"');
    expect(html).toContain("Provider model lists");
  });

  it("escapes provider text in the source list", () => {
    const page = buildModelsData(undefined);
    page.discovery.sources = [
      {
        provider: "fal",
        url: "https://api.fal.ai/v1/models",
        docs_url: "https://docs.fal.ai",
        auth: "optional_key",
        schemas: "per_model",
        state: "stale",
        partial: false,
        revision: null,
        fetched_at: null,
        models: 0,
        requests: null,
        duration_ms: null,
        error: "<img src=x onerror=alert(1)>",
      },
    ];
    expect(modelsPage(page, DEFAULT_PREFERENCES)).not.toContain("<img src=x");
  });
});
