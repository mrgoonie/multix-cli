import { describe, expect, it } from "vitest";
import { money, timeText } from "../src/pages/usage-format.js";
import { CSV_COLUMNS } from "../src/usage/usage-queries.js";
import type { UsageService } from "../src/usage/usage-service.js";
import type { BeginInput, SettleInput, UsageKpis } from "../src/usage/usage-types.js";
import { withoutCopyScript } from "./copy-script-helpers.js";
import {
  authorizeAndGetToken,
  githubFetch,
  hiddenField,
  newBrowser,
  oauthEnv,
  registerClient,
  signIn,
} from "./oauth-harness.js";
import { memoryUsageNamespace } from "./usage-sql.js";

const OCTOCAT = { id: 583231, login: "octocat" };
const USER_ID = "gh-583231";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const NO_PRICE: BeginInput["price"] = {
  free: false,
  expectedUsd: null,
  holdUsd: null,
  upperBound: "none",
};

let seq = 0;
const nextJobId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

/** One remote job from begin to settle; `cost` undefined leaves the provider cost unknown. */
function remoteJob(
  service: UsageService,
  at: number,
  over: {
    provider: string;
    model: string;
    client: string;
    source?: "mcp" | "rest";
    cost?: number;
    estimate?: number;
  },
): string {
  const jobId = nextJobId();
  const begin: BeginInput = {
    jobId,
    source: over.source ?? "mcp",
    clientId: over.client,
    command: `${over.provider} image`,
    provider: over.provider,
    modelRequested: over.model,
    price:
      over.estimate === undefined
        ? NO_PRICE
        : {
            free: false,
            expectedUsd: over.estimate,
            holdUsd: over.estimate,
            upperBound: "estimated",
          },
    startedAt: at,
  };
  service.begin(begin);
  const settle: SettleInput = {
    jobId,
    status: "succeeded",
    createdAt: at,
    runningAt: at + 1_000,
    finishedAt: at + 30_000,
    exitCode: 0,
    outputs: [{ name: "image-1.png", bytes: 2048, stored: true }],
    timings: { inputsMs: 500, cliMs: 25_000, uploadMs: 1_500 },
    run: {
      command: `${over.provider} image`,
      provider: over.provider,
      model: over.model,
      ok: true,
      exitCode: 0,
      durationMs: 25_000,
      usage: over.cost === undefined ? undefined : { cost_usd: over.cost },
      http: { requests: 1, errors: 0, ms: 24_000 },
      providerIds: ["resp_1"],
      outputs: [{ name: "image-1.png", bytes: 2048, mime: "image/png", sha256: "b".repeat(64) }],
    },
  };
  service.settle(settle);
  return jobId;
}

/** Three providers, two MCP clients, an estimate, an unknown cost and a CLI import. */
function seed(service: UsageService): { unknownJob: string; paidJob: string } {
  const now = Date.now();
  const paidJob = remoteJob(service, now - 3 * HOUR, {
    provider: "gemini",
    model: "gemini-3-pro-image",
    client: "client-a",
    cost: 0.04,
  });
  remoteJob(service, now - 2 * DAY, {
    provider: "openai",
    model: "gpt-image-1",
    client: "client-b",
    source: "rest",
    estimate: 0.02,
  });
  const unknownJob = remoteJob(service, now - 5 * DAY, {
    provider: "replicate",
    model: "flux-schnell",
    client: "client-a",
  });
  service.importCli(
    [
      {
        id: "h_cli1",
        ts: new Date(now - 4 * HOUR).toISOString(),
        duration_ms: 1200,
        command: "gemini image",
        provider: "gemini",
        model: "gemini-3-pro-image",
        ok: true,
        exit_code: 0,
        outputs: [{ ext: "png", bytes: 1000 }],
        usage: { cost_usd: 0.0123 },
      },
    ],
    "site",
    "test",
  );
  return { unknownJob, paidJob };
}

async function signedIn(options: { ledger?: boolean } = {}) {
  const usage = memoryUsageNamespace();
  const env = oauthEnv(options.ledger === false ? {} : { MULTIX_USAGE: usage.namespace });
  const github = githubFetch(OCTOCAT);
  const browser = newBrowser(env, github.fetch);
  await signIn(browser);
  const csrf = hiddenField(await (await browser.request("/dashboard")).text(), "csrf");
  return { env, browser, csrf, usage, service: usage.service(USER_ID) };
}

/** Text of a KPI tile's value. */
function tileValue(html: string, label: string): string {
  const match = new RegExp(`<dt>${label}</dt><dd>(.*?)</dd>`).exec(html);
  return match?.[1] ?? "";
}

const TABS = [
  "/dashboard/overview",
  "/dashboard/usage",
  "/dashboard/budgets",
  "/dashboard/traces",
  "/dashboard/activities",
];

describe("usage dashboard pages", () => {
  it("renders every tab with the nav, the current tab marked and no new script", async () => {
    const { browser, service } = await signedIn();
    seed(service);
    for (const path of TABS) {
      const response = await browser.request(path);
      expect(response.status, path).toBe(200);
      const page = await response.text();
      expect(page).toContain(`<a class="nav-link" href="${path}" aria-current="page">`);
      expect(page).toMatch(/<a class="nav-link" href="\/dashboard">.*?<span>Settings<\/span>/);
      expect(withoutCopyScript(page)).not.toMatch(/<script|\son[a-z]+=/i);
    }
    const settings = await (await browser.request("/dashboard")).text();
    expect(settings).toMatch(/href="\/dashboard\/overview">.*?<span>Usage &#38; budgets<\/span>/);
  });

  it("shows the ledger's KPIs on the overview, with unknown cost never as $0", async () => {
    const { browser, service } = await signedIn();
    seed(service);
    const page = await (await browser.request("/dashboard/overview")).text();
    const now = Date.now();
    const kpis = service.summary({ from: now - 30 * DAY, to: now }).kpis;
    expect(kpis.jobs).toBe(4);
    expect(kpis.unknownCostRuns).toBe(1);
    expect(tileValue(page, "Known cost")).toBe(money(kpis.knownUsd));
    expect(money(kpis.knownUsd)).toBe("$0.0723");
    expect(tileValue(page, "Runs")).toBe(String(kpis.jobs));
    expect(tileValue(page, "Unknown-cost runs")).toContain(`>${kpis.unknownCostRuns}<`);
    expect(page).toContain('role="img"');
    expect(page).toContain("<title");
    expect(page).toContain("Top models");
    expect(page).toContain("gemini-3-pro-image");
    expect(page).toContain('action="/dashboard/balances/refresh"');
  });

  it("shows each balance with its unit, the time it was read and the unattributed part", async () => {
    const { browser, service } = await signedIn();
    const at = Date.now() - 2 * HOUR;
    const read = (checkedAt: number, remaining: number) => ({
      provider: "fal",
      status: "ok" as const,
      checkedAt,
      kind: "cash" as const,
      unit: "USD",
      remaining,
      used: null,
      limit: null,
      detail: null,
      observedAt: checkedAt,
      source: "api.fal.ai/v1/account/billing",
      keySavedAt: 1,
    });
    const failed = {
      ...read(at + HOUR + 60_000, 0),
      status: "error" as const,
      kind: null,
      unit: null,
      remaining: null,
      observedAt: null,
      detail: "The provider could not be reached",
    };
    service.saveBalances([read(at, 20)], "t");
    service.saveBalances([read(at + HOUR, 17.5)], "t");
    service.saveBalances([failed], "t");
    const page = await (await browser.request("/dashboard/overview")).text();
    const row = /<tr><td>fal<\/td>.*?<\/tr>/s.exec(page)?.[0] ?? "";
    expect(row).toContain('<td class="num">$17.50</td>');
    expect(row).toContain(`<td>${timeText(at + HOUR)}</td>`);
    expect(row).toContain("$2.50");
    expect(row).toContain("down $2.50, recorded $0.00");
    expect(row).toContain(`Last tried ${timeText(at + HOUR + 60_000)}.`);
    const vi = await browser.request("/dashboard/overview?lang=vi");
    expect(vi.status).toBeLessThan(400);
  });

  it("lists runs with filters, marks estimates and unknown costs, and pages with Older", async () => {
    const { browser, service } = await signedIn();
    seed(service);
    const page = await (await browser.request("/dashboard/usage?range=7d")).text();
    expect(page).toContain('<option value="7d" selected>');
    expect(page).toContain(">unknown</span>");
    expect(page).toContain(">est.</span>");
    expect(page).toContain("$0.0400");
    for (const dim of ["By provider", "By model", "By client", "By status"]) {
      expect(page).toContain(dim);
    }
    expect(page).toContain("client-a");
    expect(page).toContain("client-b");
    expect(page).toContain("/dashboard/usage/export?range=7d&#38;format=csv");

    const filtered = await (await browser.request("/dashboard/usage?provider=openai")).text();
    expect(tileValue(filtered, "Runs")).toBe("1");

    for (let i = 0; i < 55; i++) {
      remoteJob(service, Date.now() - 6 * DAY + i, {
        provider: "gemini",
        model: "m",
        client: "client-a",
        cost: 0.01,
      });
    }
    const first = await (await browser.request("/dashboard/traces")).text();
    const older = /href="(\/dashboard\/traces\?[^"]*cursor=[^"]+)" rel="next"/.exec(first)?.[1];
    expect(older).toBeTruthy();
    const second = await browser.request((older ?? "").replaceAll("&#38;", "&"));
    expect(second.status).toBe(200);
    expect(await second.text()).toContain(">Newest</a>");
  });

  it("reports a bad filter instead of failing", async () => {
    const { browser } = await signedIn();
    const response = await browser.request(
      "/dashboard/usage?range=custom&from=2026-02-01&to=2025-01-01",
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Filters not applied: from must be before to.");
  });

  it("exports the filtered runs as a CSV download", async () => {
    const { browser, service } = await signedIn();
    seed(service);
    const response = await browser.request("/dashboard/usage/export?format=csv&provider=gemini");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="multix-usage-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    const lines = (await response.text()).trim().split("\n");
    expect(lines[0]).toBe(CSV_COLUMNS.join(","));
    expect(lines).toHaveLength(3);
    const json = await browser.request("/dashboard/usage/export?format=json");
    expect(((await json.json()) as { items: unknown[] }).items).toHaveLength(4);
    expect((await browser.request("/dashboard/usage/export?format=xml")).status).toBe(400);
    const kinds = service.activities({ kind: "usage.exported" }).items.map((a) => a.meta.format);
    expect(kinds.sort()).toEqual(["csv", "json"]);
  });

  it("asks a signed-out visitor to sign in", async () => {
    const usage = memoryUsageNamespace();
    const env = oauthEnv({ MULTIX_USAGE: usage.namespace });
    const browser = newBrowser(env, githubFetch(OCTOCAT).fetch);
    const response = await browser.request("/dashboard/usage");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/dashboard");
  });

  it("shows a notice instead of failing when the usage ledger is not bound", async () => {
    const { browser, csrf } = await signedIn({ ledger: false });
    for (const path of TABS) {
      const response = await browser.request(path);
      expect(response.status, path).toBe(200);
      expect(await response.text()).toContain("usage ledger is not configured");
    }
    const post = await browser.post("/dashboard/budgets", { csrf, intent: "create" });
    expect(post.status).toBe(503);
    expect((await browser.request("/dashboard/usage/export?format=csv")).status).toBe(503);
  });
});

describe("usage dashboard languages, time zones and data", () => {
  it("renders every tab in Vietnamese and stores the switch", async () => {
    const { browser, service } = await signedIn();
    const { paidJob } = seed(service);
    const headings: Record<string, string> = {
      "/dashboard/overview": "Tổng quan sử dụng",
      "/dashboard/usage": "Sử dụng &#38; chi phí",
      "/dashboard/budgets": "Ngân sách",
      "/dashboard/traces": "Lượt chạy",
      "/dashboard/activities": "Hoạt động",
    };
    for (const [path, heading] of Object.entries(headings)) {
      const response = await browser.request(`${path}?lang=vi&theme=dark`);
      const page = await response.text();
      expect(page, path).toContain('<html lang="vi" data-theme="dark">');
      expect(page, path).toContain(`<h1>${heading}</h1>`);
      expect(response.headers.getSetCookie().some((c) => c.startsWith("multix-lang=vi"))).toBe(
        true,
      );
    }
    const trace = await (await browser.request(`/dashboard/traces/${paidJob}`)).text();
    expect(trace).toContain("Dòng thời gian");
    expect(trace).toContain("nhà cung cấp báo");
  });

  it("shows days and times at the chosen UTC offset and keeps it in links", async () => {
    const { browser, service } = await signedIn();
    const at = Date.UTC(2026, 8, 10, 20, 0); // 03:00 the next day at UTC+7
    const id = remoteJob(service, at, { provider: "gemini", model: "m", client: "c", cost: 1 });
    const query = "range=custom&from=2026-09-11&to=2026-09-11";
    const utc = await (await browser.request(`/dashboard/usage?${query}`)).text();
    expect(tileValue(utc, "Runs")).toBe("0");
    const local = await (await browser.request(`/dashboard/usage?${query}&tz=420`)).text();
    expect(tileValue(local, "Runs")).toBe("1");
    expect(local).toContain("Started (UTC+7)");
    expect(local).toContain(`/dashboard/traces/${id}?tz=420">2026-09-11 03:00</a>`);
    expect(local).toContain('type="date" name="from" value="2026-09-11"');
    const csv = await browser.request(`/dashboard/usage/export?${query}&tz=420&format=csv`);
    expect((await csv.text()).trim().split("\n")).toHaveLength(2);
    const trace = await (await browser.request(`/dashboard/traces/${id}?tz=420`)).text();
    expect(trace).toContain("2026-09-11 03:00 UTC+7");
  });

  it("finds every run of one workflow by its trace id", async () => {
    const { browser, service } = await signedIn();
    const traceId = "run_workflow_1";
    for (const n of [1, 2]) {
      service.begin({
        jobId: nextJobId(),
        source: "mcp",
        command: "gemini image",
        provider: "gemini",
        traceId,
        price: NO_PRICE,
        startedAt: Date.now() - n * HOUR,
      });
    }
    remoteJob(service, Date.now() - HOUR, { provider: "gemini", model: "m", client: "c" });
    const page = await (await browser.request(`/dashboard/usage?q=${traceId}`)).text();
    expect(tileValue(page, "Runs")).toBe("2");
    const first = service.events({ from: 0, to: Date.now(), q: traceId }, null, 10);
    const id = first.ok ? first.value.items[0]?.id : "";
    const trace = await (await browser.request(`/dashboard/traces/${id}`)).text();
    expect(trace).toContain(`&#38;q=${traceId}">Other runs of this trace</a>`);
  });

  it("shows the same figures as the REST API and the agent digest", async () => {
    const { browser, csrf, service } = await signedIn();
    seed(service);
    const created = await browser.post("/dashboard/api-keys", {
      csrf,
      name: "reader",
      scope: "usage",
      intent: "create",
    });
    const key = /readonly value="(mxk_[^"]+)"/.exec(await created.text())?.[1] ?? "";
    const query = `from=${new Date(Date.now() - 30 * DAY).toISOString()}`;
    const response = await browser.request(`/api/v1/usage/summary?${query}`, {
      headers: { authorization: `Bearer ${key}` },
    });
    expect(response.status).toBe(200);
    const { kpis } = (await response.json()) as { kpis: UsageKpis };
    const digest = service.digest({ from: Date.now() - 30 * DAY, to: Date.now() });
    expect(digest.kpis).toEqual(kpis);
    const page = await (await browser.request("/dashboard/usage")).text();
    expect(tileValue(page, "Known cost")).toBe(money(kpis.knownUsd));
    expect(tileValue(page, "Runs")).toBe(String(kpis.jobs));
    expect(tileValue(page, "Unknown-cost runs")).toContain(`>${kpis.unknownCostRuns}<`);
    expect(tileValue(page, "Cost per output")).toBe(money(kpis.costPerOutputUsd ?? -1));
  });

  it("deletes usage records only when confirmed, and logs it", async () => {
    const { browser, csrf, service } = await signedIn();
    seed(service);
    const path = "/dashboard/usage/delete";
    const refused = await browser.post(path, { csrf });
    expect(refused.headers.get("location")).toBe("/dashboard/usage?notice=usage-not-confirmed");
    const range = { from: 0, to: Date.now() + 1 };
    expect(service.summary(range).kpis.jobs).toBe(4);
    const done = await browser.post(path, { csrf, confirm: "1" });
    expect(done.headers.get("location")).toBe("/dashboard/usage?notice=usage-deleted");
    expect(service.summary(range).kpis.jobs).toBe(0);
    expect(service.activities({ kind: "usage.deleted" }).items[0]?.meta).toEqual({ events: 4 });
  });
});

describe("usage dashboard traces", () => {
  it("shows a run's spans, facts and outputs", async () => {
    const { browser, service } = await signedIn();
    const { paidJob } = seed(service);
    const response = await browser.request(`/dashboard/traces/${paidJob}`);
    expect(response.status).toBe(200);
    const page = await response.text();
    for (const span of ["queue", "inputs", "command", "upload"]) {
      expect(page).toContain(`>${span}</text>`);
    }
    expect(page).toMatch(/<svg [^>]*role="img"/);
    expect(page).toContain("gemini-3-pro-image");
    expect(page).toContain("resp_1");
    expect(page).toContain("b".repeat(64));
    expect(page).toContain("reported by the provider");
    expect(withoutCopyScript(page)).not.toMatch(/<script/i);
  });

  it("shows unknown cost as unknown and returns 404 for another account's or a malformed id", async () => {
    const { browser, service, usage } = await signedIn();
    const { unknownJob } = seed(service);
    const unknown = await (await browser.request(`/dashboard/traces/${unknownJob}`)).text();
    expect(unknown).toContain(">unknown</span>");
    expect(unknown).not.toMatch(/cost \$0\.00/);

    const foreign = remoteJob(usage.service("gh-999"), Date.now() - HOUR, {
      provider: "gemini",
      model: "m",
      client: "c",
      cost: 1,
    });
    expect(usage.service("gh-999").event(foreign)).not.toBeNull();
    expect((await browser.request(`/dashboard/traces/${foreign}`)).status).toBe(404);
    expect((await browser.request("/dashboard/traces/bad%20id")).status).toBe(404);
    expect((await browser.request(`/dashboard/traces/${"x".repeat(129)}`)).status).toBe(404);
  });

  it("adds an adjustment and shows a validation error from the ledger", async () => {
    const { browser, csrf, service } = await signedIn();
    const { paidJob } = seed(service);
    const added = await browser.post(`/dashboard/traces/${paidJob}/adjustments`, {
      csrf,
      kind: "refund",
      amount_usd: "0.01",
      reason: "Refund for a blurry image",
    });
    expect(added.headers.get("location")).toBe(`/dashboard/traces/${paidJob}?notice=adjusted`);
    expect(service.event(paidJob)?.adjustments).toHaveLength(1);
    const rejected = await browser.post(`/dashboard/traces/${paidJob}/adjustments`, {
      csrf,
      kind: "refund",
      amount_usd: "0.01",
      reason: "",
    });
    expect(rejected.status).toBe(400);
    expect(await rejected.text()).toContain(
      "Adjustment not added: reason must be 1 to 200 characters.",
    );
  });

  it("shows a captured debug log on POST and records the view", async () => {
    const { browser, csrf, service } = await signedIn();
    const on = await browser.post("/dashboard/debug-capture", { csrf, enabled: "1" });
    expect(on.headers.get("location")).toBe("/dashboard/budgets?notice=debug-on");
    const jobId = nextJobId();
    const at = Date.now() - HOUR;
    service.begin({
      jobId,
      source: "mcp",
      command: "gemini image",
      provider: "gemini",
      price: NO_PRICE,
      startedAt: at,
    });
    service.settle({
      jobId,
      status: "failed",
      createdAt: at,
      finishedAt: at + 5_000,
      exitCode: 1,
      outputs: [],
      stderrTail: "Error: <quota exceeded>",
    });
    const trace = await (await browser.request(`/dashboard/traces/${jobId}`)).text();
    expect(trace).toContain("Show debug log");
    expect(trace).not.toContain("quota exceeded");
    const shown = await browser.post(`/dashboard/traces/${jobId}/debug-log`, { csrf });
    const page = await shown.text();
    expect(page).toContain("&#60;quota exceeded&#62;");
    expect(service.activities({ kind: "debug_log.viewed" }).items).toHaveLength(1);
  });
});

describe("usage dashboard budgets", () => {
  it("creates, edits and deletes a budget", async () => {
    const { browser, csrf, service } = await signedIn();
    const created = await browser.post("/dashboard/budgets", {
      csrf,
      intent: "create",
      name: "Gemini monthly",
      scope: "provider",
      scope_value: "gemini",
      period: "month",
      limit_usd: "25",
      mode: "block",
      reserve_usd: "0.5",
      unknown_price: "block",
      thresholds: "50, 90",
    });
    expect(created.headers.get("location")).toBe("/dashboard/budgets?notice=budget-created");
    const [status] = service.budgets();
    expect(status?.budget).toMatchObject({
      name: "Gemini monthly",
      scope: "provider",
      scopeValue: "gemini",
      limitUsd: 25,
      mode: "block",
      reserveUsd: 0.5,
      unknownPrice: "block",
      thresholds: [50, 90],
    });
    const id = status?.budget.id ?? "";
    const page = await (await browser.request("/dashboard/budgets")).text();
    expect(page).toContain("Gemini monthly");
    expect(page).toContain(
      "A blocking budget only stops jobs multix starts (MCP and REST). It cannot stop spend made directly with a provider or by local CLI runs.",
    );

    const updated = await browser.post("/dashboard/budgets", {
      csrf,
      intent: "update",
      id,
      name: "Gemini monthly",
      scope: "provider",
      scope_value: "gemini",
      period: "month",
      limit_usd: "40",
      mode: "alert",
      reserve_usd: "",
      unknown_price: "allow",
      thresholds: "80",
    });
    expect(updated.headers.get("location")).toBe("/dashboard/budgets?notice=budget-updated");
    expect(service.budgets()[0]?.budget).toMatchObject({
      limitUsd: 40,
      mode: "alert",
      reserveUsd: null,
    });

    const deleted = await browser.post("/dashboard/budgets", { csrf, intent: "delete", id });
    expect(deleted.headers.get("location")).toBe("/dashboard/budgets?notice=budget-deleted");
    expect(service.budgets()).toHaveLength(0);
  });

  it("shows the ledger's validation error and keeps the typed values", async () => {
    const { browser, csrf, service } = await signedIn();
    const response = await browser.post("/dashboard/budgets", {
      csrf,
      intent: "create",
      name: "Too small <b>",
      scope: "account",
      period: "month",
      limit_usd: "0",
      mode: "alert",
      unknown_price: "allow",
    });
    expect(response.status).toBe(400);
    const page = await response.text();
    expect(page).toContain("Budget not created: limitUsd must be a number from 0.01 to 1000000.");
    expect(page).toContain('value="Too small &#60;b&#62;"');
    expect(service.budgets()).toHaveLength(0);
  });

  it("fails closed on unknown prices unless the owner chose otherwise", async () => {
    const { browser, csrf, service } = await signedIn();
    const form = { csrf, intent: "create", scope: "account", period: "day", limit_usd: "5" };
    await browser.post("/dashboard/budgets", {
      ...form,
      name: "a",
      mode: "block",
      unknown_price: "auto",
    });
    await browser.post("/dashboard/budgets", {
      ...form,
      name: "b",
      mode: "alert",
      unknown_price: "auto",
    });
    expect(service.budgets().map((s) => s.budget.unknownPrice)).toEqual(["block", "allow"]);
  });

  it("keeps the typed values of a rejected edit in that budget's form", async () => {
    const { browser, csrf, service } = await signedIn();
    const form = { csrf, name: "Daily", scope: "account", period: "day", limit_usd: "5" };
    await browser.post("/dashboard/budgets", { ...form, intent: "create" });
    const id = service.budgets()[0]?.budget.id ?? "";
    const rejected = await browser.post("/dashboard/budgets", {
      ...form,
      intent: "update",
      id,
      name: "Daily 2",
      thresholds: "0",
    });
    expect(rejected.status).toBe(400);
    const page = await rejected.text();
    expect(page).toContain("Budget not saved: thresholds must be");
    expect(page).toContain("<details open>");
    expect(page).toContain('value="Daily 2"');
    // The page answers a POST: a language link would reload and lose the typed values.
    expect(page).not.toContain('class="prefs"');
    expect(service.budgets()[0]?.budget.name).toBe("Daily");
  });

  it("refuses POSTs without the CSRF token or from another origin", async () => {
    const { browser, csrf, service } = await signedIn();
    const form = { intent: "create", name: "x", scope: "account", period: "month", limit_usd: "5" };
    for (const path of [
      "/dashboard/budgets",
      "/dashboard/usage/delete",
      "/dashboard/debug-capture",
      "/dashboard/balances/refresh",
      "/dashboard/traces/abc/adjustments",
      "/dashboard/traces/abc/debug-log",
    ]) {
      expect((await browser.post(path, form)).status, path).toBe(403);
      expect((await browser.post(path, { ...form, csrf: "wrong" })).status, path).toBe(403);
      expect(
        (await browser.post(path, { ...form, csrf }, "https://evil.example")).status,
        path,
      ).toBe(403);
    }
    expect(service.budgets()).toHaveLength(0);
    expect(service.debugCaptureUntil()).toBe(0);
  });
});

describe("usage dashboard activities", () => {
  it("records key and sign-in changes without key values and verifies the chain", async () => {
    const { browser, csrf, service } = await signedIn();
    const value = "AIzaSy-gemini-key-value-0123456789";
    await browser.post("/dashboard/secrets", {
      csrf,
      name: "GEMINI_API_KEY",
      value,
      intent: "save",
    });
    const created = await browser.post("/dashboard/api-keys", {
      csrf,
      name: "ci",
      scope: "account",
      intent: "create",
    });
    const apiKey = /readonly value="(mxk_[^"]+)"/.exec(await created.text())?.[1] ?? "";
    expect(apiKey).not.toBe("");
    await browser.post("/dashboard/secrets", { csrf, name: "GEMINI_API_KEY", intent: "delete" });

    const all = service.activities({}).items;
    const kinds = all.map((a) => a.kind);
    expect(kinds).toContain("auth.sign_in");
    expect(kinds).toContain("provider_key.saved");
    expect(kinds).toContain("provider_key.removed");
    expect(kinds).toContain("api_key.created");
    const saved = all.find((a) => a.kind === "provider_key.saved");
    expect(saved).toMatchObject({ actor: `dashboard:${USER_ID}`, target: "GEMINI_API_KEY" });
    const apiKeyActivity = all.find((a) => a.kind === "api_key.created" && a.meta.name === "ci");
    expect(apiKeyActivity?.target).toMatch(/^[0-9a-f-]{36}$/);
    const dump = JSON.stringify(all);
    expect(dump).not.toContain(value);
    expect(dump).not.toContain(apiKey);

    const page = await (await browser.request("/dashboard/activities?kind=provider_key.")).text();
    expect(page).toContain("provider_key.saved");
    expect(page).not.toContain(">api_key.created<");
    const verified = await (await browser.request("/dashboard/activities?verify=1")).text();
    expect(verified).toContain("Chain intact");
  });

  it("records an MCP client connecting and being disconnected", async () => {
    const { browser, csrf, service } = await signedIn();
    const clientId = await registerClient(browser, "Claude <Desktop>");
    await authorizeAndGetToken(browser, clientId);
    const connected = service.activities({ kind: "client.connected" }).items[0];
    expect(connected).toMatchObject({
      actor: `dashboard:${USER_ID}`,
      target: clientId,
      meta: { name: "Claude <Desktop>" },
    });
    const dashboard = await (await browser.request("/dashboard")).text();
    const grantId = hiddenField(dashboard, "grant_id");
    await browser.post("/dashboard/connections/revoke", { csrf, grant_id: grantId });
    expect(service.activities({ kind: "client.disconnected" }).items[0]?.target).toBe(clientId);
    const page = await (await browser.request("/dashboard/activities?kind=client.")).text();
    expect(page).toContain("name=Claude &#60;Desktop&#62;");
  });

  it("pages with Older and records sign-out", async () => {
    const { browser, csrf, service } = await signedIn();
    for (let i = 0; i < 60; i++) {
      service.recordActivity({ actor: "system", kind: "budget.alert", target: `b${i}` });
    }
    const first = await (await browser.request("/dashboard/activities")).text();
    const older = /href="(\/dashboard\/activities\?[^"]*before=\d+)" rel="next"/.exec(first)?.[1];
    expect(older).toBeTruthy();
    const second = await (await browser.request((older ?? "").replaceAll("&#38;", "&"))).text();
    expect(second).toContain(">Newest</a>");
    await browser.post("/dashboard/logout", { csrf });
    expect(service.activities({ kind: "auth." }).items.map((a) => a.kind)).toContain(
      "auth.sign_out",
    );
  });
});

describe("money formatting", () => {
  it("keeps four significant decimals under a dollar", () => {
    expect(money(0.04)).toBe("$0.0400");
    expect(money(0.00012)).toBe("$0.00012");
    expect(money(0)).toBe("$0.00");
    expect(money(1234.5)).toBe("$1,234.50");
    expect(money(-0.5)).toBe("-$0.5000");
  });
});
