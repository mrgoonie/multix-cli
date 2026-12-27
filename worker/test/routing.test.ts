/**
 * Provider routing on the server: plans over the account's own ledger, and
 * routed runs through the real JobRunner and usage ledger with a fake job
 * backend, so reservations and settlements are the real ones.
 */

import { describe, expect, it } from "vitest";
import { ATLAS_TRIPO_RATE_CARDS } from "../../src/catalog/rate-cards.js";
import type { Env } from "../src/config.js";
import { DEFAULT_JOB_CAPS, type JobQuota } from "../src/jobs/account-job-quota.js";
import type { JobRunSummary, JobSpec, JobView } from "../src/jobs/job-protocol.js";
import type { JobToolsContext } from "../src/jobs/job-runner.js";
import { type JobBackend, JobStore } from "../src/jobs/job-store.js";
import { settleInputFor } from "../src/usage/usage-completion.js";
import type { SettleInput } from "../src/usage/usage-types.js";
import { memoryClaims } from "./fake-claims.js";
import { fakeNamespace, fakeQuotaNamespace } from "./fake-job-bindings.js";
import { fakeKv } from "./fake-kv.js";
import { callTool, fullEnv } from "./helpers.js";
import {
  type Browser,
  githubFetch,
  hiddenField,
  newBrowser,
  oauthEnv,
  signIn,
} from "./oauth-harness.js";
import { memoryUsageNamespace } from "./usage-sql.js";

const T0 = Date.UTC(2026, 11, 23, 12);
const FAL = "fal:tripo3d/h3.1/text-to-3d";
const WAVE = "wavespeed:tripo3d/h3.1/text-to-3d";
const ATLAS = "atlas:tripo-h3.1/text-to-3d";
const KEYS = {
  FAL_KEY: "fal-secret-value-123456789",
  WAVESPEED_API_KEY: "wave-secret-value-123456789",
};
const env = (extra: Partial<Env> = {}) =>
  fullEnv({ ...KEYS, MULTIX_ROUTE_FALLBACK: "true", ...extra });
const REQUEST = { task: "3d", model: "tripo-h3.1", prompt: "a clay mug", policy: "price" };
const REFERENCE = {
  model: "kling-v4.5-preview",
  task: "image-to-video",
  providers: ["atlas", "fal"],
  image_urls: ["https://example.com/b.png", "https://example.com/a.png"],
  prompt: "@Image2 carries @image_1",
  duration_s: 10,
  resolution: "480p",
  max_cost_usd: 0.66,
};
const REF_ID = "fal:kling/v4.5-preview/reference-to-video";
const RUN = { ...REQUEST, providers: ["fal", "wavespeed"], max_cost_usd: 1, wait_seconds: 5 };

type Outcome = Partial<JobRunSummary> & { status?: JobView["status"] };
const cost = (extra: object) =>
  ({ operation_id: "op", role: "charge", status: "settled", ...extra }) as JobRunSummary["cost"];
const REFUSED: Outcome = {
  errorCode: "PROVIDER_REJECTED",
  httpStatus: 422,
  cost: cost({ operation_id: "refused-1", actual_usd: 0, actual_source: "refused" }),
};

const freeQuota: JobQuota = {
  ...memoryClaims(),
  acquire: async () => "ok",
  release: async () => undefined,
  blockingBudget: async () => false,
  ...memoryClaims(),
};

/** Jobs that end as `outcomes` says per provider (success by default) and settle the real ledger. */
function setup(outcomes: Record<string, Outcome | "lost"> = {}, account = "gh-1") {
  const ns = memoryUsageNamespace(() => T0);
  const ledger = ns.service(account);
  const specs = new Map<string, JobSpec>();
  const view = (spec: JobSpec): JobView => {
    const provider = spec.argv[0] as string;
    const outcome = (outcomes[provider] ?? {}) as Outcome;
    const { status = outcome.errorCode ? "failed" : "succeeded", ...run } = outcome;
    if (status === "running") return { status, createdAt: T0 };
    return {
      status,
      createdAt: T0,
      finishedAt: T0 + 9_000,
      result: {
        status: status as "succeeded",
        exitCode: status === "succeeded" ? 0 : 1,
        stdout: `key ${KEYS.FAL_KEY}`,
        stderrTail: "",
        outputs: [],
        run: {
          command: `${provider} run`,
          provider,
          model: spec.argv[spec.argv.indexOf("--") + 1],
          ok: status === "succeeded",
          exitCode: 0,
          durationMs: 9_000,
          cost: cost({ operation_id: `${provider}-op`, status: "unknown" }),
          ...run,
        },
      },
    };
  };
  const backend: JobBackend = {
    async start(jobId, spec) {
      specs.set(jobId, spec);
      if (outcomes[spec.argv[0] as string] === "lost") throw new Error("RPC lost");
      const settled = settleInputFor(jobId, view(spec));
      if (settled) ledger.settle(settled as SettleInput);
      return view(spec);
    },
    async status(jobId) {
      const spec = specs.get(jobId);
      return spec ? view(spec) : null;
    },
    cancel: async () => null,
  };
  const jobs: JobToolsContext = {
    userId: account,
    keys: KEYS,
    store: new JobStore(fakeKv()),
    backend,
    quota: freeQuota,
    caps: DEFAULT_JOB_CAPS,
    r2Settings: async () => null,
    sleep: async () => undefined,
    now: () => T0,
    usage: ns.namespace.getByName(account),
    source: "mcp",
    clientId: "mcp:client-1",
  };
  const started = () => [...specs.values()].map((s) => s.argv[0]);
  return { ns, ledger, jobs, specs, started };
}

const plan = async (args: object, jobs?: JobToolsContext, e = env()) =>
  callTool(e, "multix_route", { ...REQUEST, ...args }, jobs ? { jobs } : {});
const run = async (args: object, jobs: JobToolsContext, e = env()) =>
  callTool(e, "multix_route_run", { ...RUN, ...args }, { jobs });

const blockingBudget = (ledger: ReturnType<typeof setup>["ledger"], limitUsd: number) =>
  ledger.createBudget(
    {
      name: "Cap",
      scope: "account",
      period: "month",
      limitUsd,
      mode: "block",
      unknownPrice: "block",
    },
    "t",
  );

describe("multix_route", () => {
  it("compares three routes, sends nothing and lists models without arguments", async () => {
    const { jobs, specs, ledger } = setup();
    const { structuredContent: p } = await plan({ providers: ["wavespeed", "fal"] }, jobs);
    expect(p.candidates.map((c: { offering: string }) => c.offering).sort()).toEqual(
      [ATLAS, FAL, WAVE].sort(),
    );
    expect(p).toMatchObject({ selected: FAL, order: [FAL, WAVE], fallback_available: true });
    expect(specs.size).toBe(0);
    expect(ledger.summary({ from: 0, to: T0 + 1 }).kpis.jobs).toBe(0);
    const list = await callTool(env(), "multix_route", {});
    expect(list.structuredContent.conformance.fal.idempotency).toBeNull();
  });

  it("excludes providers without a key and routes beyond this server's caps", async () => {
    const noKey = await plan({ providers: ["fal"] }, undefined, env({ FAL_KEY: undefined }));
    expect(noKey.structuredContent.excluded).toContainEqual(
      expect.objectContaining({ offering: FAL, reasons: ["no fal key is set"] }),
    );
    const video = { task: "video", model: "kling-v3-pro", providers: ["fal"] };
    const long = await plan({ ...video, duration_s: 12 });
    expect(long.structuredContent.candidates).toEqual([]);
    expect(JSON.stringify(long.structuredContent.excluded)).toContain("at most 10 seconds");
    const e = env({ MULTIX_MCP_ALLOWED_VIDEO_MODELS: "fal:fal-ai/veo3" });
    const model = await plan(video, undefined, e);
    expect(model.structuredContent.candidates).toEqual([]);
    const denied = await plan({}, undefined, env({ MULTIX_MCP_UNCAPPED_SPEND: "deny" }));
    expect(denied.structuredContent.candidates).toEqual([]);
  });

  it("uses only the caller's own runs as evidence, and needs enough of them to rank", async () => {
    const { ns, jobs } = setup();
    const settle = (account: string, provider: string, n: number, ms: number) => {
      for (let i = 0; i < n; i++) {
        const jobId = `${account}-${provider}-${i}`;
        const service = ns.service(account);
        service.begin({
          jobId,
          source: "mcp",
          command: `${provider} run`,
          provider,
          modelRequested: "tripo3d/h3.1/text-to-3d",
          price: { free: false, expectedUsd: 0.2, holdUsd: 0.2, upperBound: "proven" },
          startedAt: T0 - 60_000,
        });
        service.settle({
          jobId,
          status: "succeeded",
          createdAt: T0 - 60_000,
          finishedAt: T0 - 60_000 + ms,
          exitCode: 0,
          outputs: [],
        });
      }
    };
    settle("gh-1", "fal", 2, 5_000);
    settle("gh-1", "wavespeed", 12, 20_000);
    settle("gh-2", "fal", 50, 1_000);
    const args = { policy: "latency", providers: ["fal", "wavespeed"] };
    const { structuredContent: p } = await plan(args, jobs);
    expect(p.order).toEqual([WAVE]);
    const of = (id: string) => p.candidates.find((c: { offering: string }) => c.offering === id);
    expect(of(FAL).evidence).toMatchObject({ operations: 2, sample: "low" });
    expect(of(WAVE).evidence).toMatchObject({
      operations: 12,
      success_rate: 1,
      p95_s: 20,
      cost_per_success_usd: 0.2,
      sample: "enough",
    });
    expect(of(ATLAS).evidence).toMatchObject({ operations: 0, success_rate: null });
  });

  it("counts only proven prices unless the operator allows uncapped runs", async () => {
    const args = { providers: ["atlas"], cost_policy: "estimate" };
    const strict = await plan(args);
    expect(strict.structuredContent.selected).toBeNull();
    expect(strict.structuredContent.explanation.join(" ")).toContain("no effect here");
    const open = await plan(args, undefined, env({ MULTIX_MCP_UNCAPPED_SPEND: "allow" }));
    expect(open.structuredContent.selected).toBe(ATLAS);
    expect(ATLAS_TRIPO_RATE_CARDS.length).toBeGreaterThan(0);
  });
});

describe("multix_route_run", () => {
  it("starts one job with the planned body and records provider, model and trace", async () => {
    const { jobs, specs, ledger } = setup();
    const { structuredContent: r } = await run({}, jobs);
    expect(r).toMatchObject({ status: "succeeded", routing: { fallback: false } });
    expect(specs.size).toBe(1);
    const spec = specs.get(r.job_id) as JobSpec;
    expect(spec.argv.slice(0, 2)).toEqual(["fal", "run"]);
    expect(spec.env).toEqual({ FAL_KEY: KEYS.FAL_KEY });
    const input = spec.argv.find((a) => a.startsWith("--input="))?.slice(8) ?? "";
    expect(JSON.parse(input)).toMatchObject({ prompt: "a clay mug", texture_quality: "standard" });
    expect(ledger.event(r.job_id)?.event).toMatchObject({
      provider: "fal",
      modelRequested: "tripo3d/h3.1/text-to-3d",
      traceId: r.trace_id,
    });
    expect(JSON.stringify(r)).not.toContain(KEYS.FAL_KEY);
  });

  it("names the Atlas Cloud endpoint, so the job needs no model list to start", async () => {
    const { jobs, specs } = setup();
    jobs.keys = { ...KEYS, ATLASCLOUD_API_KEY: "atlas-secret-value-123456789" };
    const e = env({
      ATLASCLOUD_API_KEY: "atlas-secret-value-123456789",
      MULTIX_MCP_UNCAPPED_SPEND: "allow",
    });
    const args = { providers: ["atlas"], cost_policy: "estimate" };
    const { structuredContent: r } = await run(args, jobs, e);
    expect(specs.get(r.job_id)?.argv).toEqual(expect.arrayContaining(["atlas", "--type=image"]));
  });

  it("falls back when the first job failed before it submitted anything", async () => {
    const { jobs, started } = setup({
      fal: { errorCode: "NETWORK_ERROR", cost: cost({ role: "observation", status: "unknown" }) },
    });
    const { structuredContent: r } = await run({ fallback: true }, jobs);
    expect(started()).toEqual(["fal", "wavespeed"]);
    expect(r.routing.attempts[0].verdict).toMatchObject({ charge: "none", committed_usd: 0 });
  });

  it("does not try another provider without the opt-in", async () => {
    const { jobs, started } = setup({ fal: REFUSED });
    const { structuredContent: r } = await run({}, jobs);
    expect(r.status).toBe("failed");
    expect(started()).toEqual(["fal"]);
  });

  it("falls back after a definitive refusal: two jobs, one charge, one trace", async () => {
    const { jobs, started, ledger } = setup({ fal: REFUSED });
    const { structuredContent: r } = await run({ fallback: true }, jobs);
    expect(started()).toEqual(["fal", "wavespeed"]);
    expect(r).toMatchObject({ status: "succeeded", routing: { fallback: true } });
    expect(r.routing.attempts.map((a: { offering: string }) => a.offering)).toEqual([FAL, WAVE]);
    const filter = { from: 0, to: T0 + 60_000, q: r.trace_id };
    const events = ledger.events(filter, null);
    if (!events.ok) throw new Error(events.error);
    expect(events.value.items).toHaveLength(2);
    const { kpis } = ledger.summary(filter);
    expect(kpis.knownUsd).toBeCloseTo(0.24);
    expect(kpis.unknownCostRuns).toBe(0);
  });

  it.each<[string, Outcome | "lost"]>([
    [
      "times out",
      { status: "timed_out", errorCode: "TIMEOUT", cost: cost({ status: "uncertain" }) },
    ],
    [
      "loses its poll after the job was accepted",
      { errorCode: "PROVIDER_ERROR", httpStatus: 502, cost: cost({ status: "uncertain" }) },
    ],
    [
      "ends as failed after it was accepted",
      { errorCode: "JOB_FAILED", cost: cost({ status: "uncertain" }) },
    ],
    [
      "was charged",
      {
        errorCode: "PROVIDER_REJECTED",
        httpStatus: 422,
        cost: cost({ actual_usd: 0.2, actual_source: "provider_reported" }),
      },
    ],
    ["has no receipt", { errorCode: "PROVIDER_REJECTED", httpStatus: 422, cost: undefined }],
    ["comes from a container without the status", { ...REFUSED, httpStatus: undefined }],
    ["is still running when the wait ends", { status: "running" }],
    ["had no clear start", "lost"],
  ])("never resubmits when the first run %s", async (_name, outcome) => {
    const { jobs, started } = setup({ fal: outcome });
    const { structuredContent: r } = await run({ fallback: true, wait_seconds: 0 }, jobs);
    expect(started()).toEqual(["fal"]);
    expect(r.routing.attempts).toHaveLength(1);
    expect(r.routing.attempts[0].verdict.may_fall_back).toBe(false);
    expect(r.job_id).toBe(r.routing.attempts[0].run_id);
  });

  it("stops at the attempt limit", async () => {
    const { jobs, started } = setup({ fal: REFUSED });
    const { structuredContent: r } = await run({ fallback: true, max_attempts: 1 }, jobs);
    expect(started()).toEqual(["fal"]);
    expect(r.routing.stopped).toContain("limit of 1");
  });

  it.each([
    ["the operator has not turned it on", { fallback: true }, { MULTIX_ROUTE_FALLBACK: undefined }],
    ["there is no cap", { fallback: true, max_cost_usd: undefined }, {}],
    ["attempts are asked for without it", { max_attempts: 2 }, {}],
    ["no provider is approved", { fallback: true, providers: [] }, {}],
    ["the cap is below every price", { fallback: true, max_cost_usd: 0.1 }, {}],
    ["an exact provider model is named", { model: WAVE }, {}],
    [
      "an image is not a public https URL",
      { prompt: undefined, image_url: "http://10.0.0.1/a" },
      {},
    ],
  ])("starts nothing when %s", async (_name, args, extra) => {
    const { jobs, specs, ledger } = setup({ fal: REFUSED });
    const result = await run(args, jobs, env(extra));
    expect(result.isError).toBe(true);
    expect(specs.size).toBe(0);
    expect(ledger.summary({ from: 0, to: T0 + 1 }).kpis.jobs).toBe(0);
  });

  it("stops when a budget refuses the second route, and keeps the first attempt's record", async () => {
    const { jobs, started, ledger } = setup({ fal: REFUSED });
    expect(blockingBudget(ledger, 0.21).ok).toBe(true);
    const { structuredContent: r } = await run({ fallback: true }, jobs);
    expect(started()).toEqual(["fal"]);
    expect(r.routing.stopped).toContain(`${WAVE} did not start`);
    expect(r.routing.committed_usd).toBe(0);
  });

  it("never reserves more than the budget when routed runs start together", async () => {
    const { jobs, specs, ledger } = setup({ fal: { status: "running" } });
    expect(blockingBudget(ledger, 0.5).ok).toBe(true);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => run({ fallback: true, wait_seconds: 0 }, jobs)),
    );
    // $0.20 each: two fit under $0.50.
    expect(specs.size).toBe(2);
    expect(results.filter((r) => r.isError)).toHaveLength(4);
    expect(ledger.budgets()[0]?.committedUsd).toBeCloseTo(0.4);
  });
});

const OCTOCAT = { id: 1, login: "octocat" };

async function apiKey(browser: Browser, scopes: string[]): Promise<string> {
  const page = await (await browser.request("/dashboard")).text();
  const created = await browser.post("/dashboard/api-keys", [
    ["csrf", hiddenField(page, "csrf")],
    ["name", "ci"],
    ["intent", "create"],
    ...scopes.map((s): [string, string] => ["scope", s]),
  ]);
  return /value="(mxk_[A-Za-z0-9_-]{43})"/.exec(await created.text())?.[1] ?? "";
}

describe("routing over REST and in the dashboard", () => {
  async function signedIn() {
    const usage = memoryUsageNamespace();
    const jobs = fakeNamespace();
    const browser = newBrowser(
      oauthEnv({
        MULTIX_USAGE: usage.namespace,
        MULTIX_JOBS: jobs.namespace,
        MULTIX_JOB_QUOTA: fakeQuotaNamespace(),
      }),
      githubFetch(OCTOCAT).fetch,
    );
    await signIn(browser);
    const account = await apiKey(browser, ["account", "jobs", "usage"]);
    const call = (key: string, method: string, path: string, body?: object) =>
      browser.request(`/api/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    await call(account, "PATCH", "/provider-keys", { keys: KEYS });
    return { browser, call, account, jobs };
  }

  it("plans ordered references identically on REST and MCP, then starts only the fal job", async () => {
    const { call, account } = await signedIn();
    const { jobs, specs } = setup();
    const expected = { selected: REF_ID, order: [REF_ID], candidates: [{ price: { usd: 0.66 } }] };
    const planned = await call(account, "POST", "/routes/plan", REFERENCE);
    expect(await planned.json()).toMatchObject(expected);
    expect((await plan(REFERENCE, jobs)).structuredContent).toMatchObject(expected);
    const invalid = await call(account, "POST", "/routes/run", { ...REFERENCE, prompt: "@Image3" });
    expect(invalid.status).toBe(400);
    const { structuredContent: result } = await run(REFERENCE, jobs);
    const argv = specs.get(result.job_id)?.argv ?? [];
    expect(argv).toContain("kling/v4.5-preview/reference-to-video");
    expect(JSON.parse(argv.find((a) => a.startsWith("--input="))?.slice(8) ?? "")).toMatchObject({
      image_urls: REFERENCE.image_urls,
      prompt: REFERENCE.prompt,
    });
    expect(specs.size).toBe(1);
  });

  it("plans and runs with the same rules, and checks bodies and scopes", async () => {
    const { browser, call, account, jobs } = await signedIn();
    const planned = await call(account, "POST", "/routes/plan", { ...REQUEST, providers: ["fal"] });
    expect(planned.status).toBe(200);
    const p = (await planned.json()) as Record<string, unknown>;
    expect(p).toMatchObject({ selected: FAL, fallback_available: false });
    expect(p.evidence_source).toContain("your runs");
    expect(jobs.specs.size).toBe(0);

    const ran = await call(account, "POST", "/routes/run", RUN);
    expect(ran.status).toBe(200);
    expect(await ran.json()).toMatchObject({ routing: { attempts: [{ offering: FAL }] } });
    expect(jobs.specs.size).toBe(1);

    const refused = await call(account, "POST", "/routes/run", { ...RUN, fallback: true });
    expect(refused.status).toBe(400);
    const unknown = await call(account, "POST", "/routes/plan", { ...REQUEST, modle: "x" });
    expect(unknown.status).toBe(400);
    expect((await call(account, "GET", "/routes")).status).toBe(200);
    expect((await call(account, "GET", "/routes/plan")).status).toBe(405);

    const jobsOnly = await apiKey(browser, ["jobs"]);
    const blind = await call(jobsOnly, "POST", "/routes/plan", REQUEST);
    expect(((await blind.json()) as Record<string, unknown>).evidence_source).toContain(
      "lacks the usage scope",
    );
    const usageOnly = await apiKey(browser, ["usage"]);
    expect((await call(usageOnly, "POST", "/routes/plan", REQUEST)).status).toBe(403);
  });

  it("shows the comparison in both languages without starting anything", async () => {
    const { browser, jobs } = await signedIn();
    const empty = await (await browser.request("/dashboard/routes")).text();
    expect(empty).toContain("Provider routes");
    expect(empty).not.toContain("<script>alert");
    const query = "task=3d&model=tripo-h3.1&providers=wavespeed%2Cfal&max_cost_usd=1";
    const page = await (await browser.request(`/dashboard/routes?${query}`)).text();
    expect(page).toContain(FAL);
    expect(page).toContain("$0.20");
    expect(page).toContain("first choice");
    expect(page).toContain("no runs");
    const vi = await (await browser.request(`/dashboard/routes?${query}&lang=vi`)).text();
    expect(vi).toContain("lựa chọn đầu");
    const bad = await browser.request(
      `/dashboard/routes?task=video&duration_s=99&aspect_ratio=${encodeURIComponent('"><b>x')}`,
    );
    expect(bad.status).toBe(400);
    expect(await bad.text()).not.toContain('"><b>x');
    expect(jobs.specs.size).toBe(0);
  });
});
