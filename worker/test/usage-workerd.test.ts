/**
 * The usage ledger on the real Workers runtime (workerd, started by Wrangler)
 * with SQLite-backed Durable Objects: node:sqlite, which the other ledger
 * tests use, accepts statements that Durable Object storage refuses.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Unstable_DevWorker, unstable_dev } from "wrangler";

const src = (path: string) => fileURLToPath(new URL(`../src/${path}`, import.meta.url));

const ENTRY = `
import { DurableObject } from "cloudflare:workers";
import { AccountUsage as Ledger } from ${JSON.stringify(src("usage/account-usage.ts"))};
export { AccountLibrary } from ${JSON.stringify(src("library/account-library.ts"))};
export class AccountUsage extends Ledger {
  // Clients cannot call alarm() by its name.
  ring() {
    return this.alarm();
  }
}
export { AccountJobQuota } from ${JSON.stringify(src("jobs/account-job-quota.ts"))};
export class Probe extends DurableObject {
  async run(query) {
    try {
      this.ctx.storage.sql.exec(query).toArray();
      return "ok";
    } catch (error) {
      return String(error);
    }
  }
}
export default {
  async fetch(request, env) {
    const { binding, name, method, args } = await request.json();
    try {
      const value = await env[binding].getByName(name)[method](...args);
      return Response.json({ value: value ?? null });
    } catch (error) {
      return Response.json({ error: String(error) });
    }
  },
};
`;

let dir: string;
let worker: Unstable_DevWorker;

const start = () =>
  unstable_dev(join(dir, "entry.ts"), {
    config: join(dir, "wrangler.json"),
    local: true,
    persistTo: join(dir, "state"),
    logLevel: "error",
    experimental: { disableExperimentalWarning: true },
  });

async function rpc(binding: string, name: string, method: string, ...args: unknown[]) {
  const response = await worker.fetch("http://ledger.test/", {
    method: "POST",
    body: JSON.stringify({ binding, name, method, args }),
  });
  const body = (await response.json()) as { value?: unknown; error?: string };
  if (body.error) throw new Error(body.error);
  // biome-ignore lint/suspicious/noExplicitAny: each call returns its own shape.
  return body.value as any;
}

const usage = (name: string, method: string, ...args: unknown[]) =>
  rpc("MULTIX_USAGE", name, method, ...args);
const guarded = (name: string) => rpc("MULTIX_JOB_QUOTA", name, "blockingBudget");

const price = (usd: number) => ({
  expectedUsd: usd,
  holdUsd: usd,
  upperBound: "proven",
  free: false,
});
const begin = (jobId: string, usd = 0.6) => ({
  jobId,
  source: "rest",
  command: "gemini image",
  provider: "gemini",
  price: price(usd),
  startedAt: Date.now(),
});

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "multix-usage-workerd-"));
  await writeFile(join(dir, "entry.ts"), ENTRY);
  const bindings = {
    MULTIX_USAGE: "AccountUsage",
    MULTIX_JOB_QUOTA: "AccountJobQuota",
    MULTIX_LIBRARY: "AccountLibrary",
    PROBE: "Probe",
  };
  await writeFile(
    join(dir, "wrangler.json"),
    JSON.stringify({
      name: "usage-ledger-test",
      main: "entry.ts",
      compatibility_date: "2026-09-01",
      durable_objects: {
        bindings: Object.entries(bindings).map(([name, class_name]) => ({ name, class_name })),
      },
      migrations: [{ tag: "v1", new_sqlite_classes: Object.values(bindings) }],
    }),
  );
  worker = await start();
}, 60_000);

afterAll(async () => {
  await worker?.stop();
  await rm(dir, { recursive: true, force: true });
});

describe("usage ledger on workerd", () => {
  it("cannot use PRAGMA user_version, so the schema version lives in a table", async () => {
    expect(await rpc("PROBE", "p", "run", "PRAGMA user_version")).toMatch(/not authorized/i);
    expect(await rpc("PROBE", "p", "run", "SELECT 1")).toBe("ok");
  });

  it("stores balance readings and compares them with the recorded spend", async () => {
    const read = (checkedAt: number, remaining: number) => ({
      provider: "gemini",
      status: "ok",
      checkedAt,
      kind: "cash",
      unit: "USD",
      remaining,
      used: null,
      limit: null,
      detail: null,
      observedAt: checkedAt,
      source: "example.test/balance",
      keySavedAt: null,
    });
    const now = Date.now();
    await usage("gh-balance", "saveBalances", [read(now - 2000, 5)], "t");
    await usage("gh-balance", "saveBalances", [read(now - 1000, 4)], "t");
    expect(await usage("gh-balance", "balances")).toMatchObject([
      { remaining: 4, reconciliation: { spent: 1, recorded: 0, unattributed: 1, topUps: 0 } },
    ]);
    await usage("gh-balance", "prune");
    await usage("gh-balance", "deleteUsage", "t");
    expect(await usage("gh-balance", "balances")).toEqual([]);
  });

  it("migrates, enforces a blocking budget atomically, settles and keeps data after a restart", async () => {
    const created = await usage(
      "gh-1",
      "createBudget",
      {
        name: "Cap",
        scope: "account",
        period: "month",
        limitUsd: 1,
        mode: "block",
      },
      "t",
    );
    expect(created.ok).toBe(true);
    const results = await Promise.all(
      ["j1", "j2", "j3"].map((id) => usage("gh-1", "begin", begin(id))),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const winner = ["j1", "j2", "j3"][results.findIndex((r) => r.ok)];

    await usage("gh-1", "hold", winner, "START_UNCERTAIN", "no answer");
    expect((await usage("gh-1", "budgets"))[0]).toMatchObject({ heldUsd: 0.6 });

    await worker.stop();
    worker = await start();

    const now = Date.now();
    await usage("gh-1", "settle", {
      jobId: winner,
      status: "succeeded",
      createdAt: now,
      finishedAt: now,
      exitCode: 0,
      outputs: [],
      run: {
        command: "gemini image",
        provider: "gemini",
        ok: true,
        exitCode: 0,
        durationMs: 5,
        usage: { cost_usd: 0.2 },
      },
    });
    expect((await usage("gh-1", "budgets"))[0]).toMatchObject({ actualUsd: 0.2, heldUsd: 0 });
    const range = { from: now - 86_400_000, to: now + 86_400_000 };
    const summary = await usage("gh-1", "summary", range);
    expect(summary.kpis ?? summary.value?.kpis).toMatchObject({ jobs: 3, actualUsd: 0.2 });
    const other = await usage("gh-2", "summary", range);
    expect(other.kpis ?? other.value?.kpis).toMatchObject({ jobs: 0 });
    expect(await usage("gh-1", "verifyActivities")).toMatchObject({ ok: true });
  });

  it("tells the job slots whether a budget may refuse jobs", async () => {
    expect(await guarded("gh-3")).toBe(false);
    const alert = { name: "A", scope: "account", period: "day", limitUsd: 1, mode: "alert" };
    const first = (await usage("gh-3", "createBudget", alert, "t")).value;
    expect(await guarded("gh-3")).toBe(false);
    await usage("gh-3", "updateBudget", first.id, { mode: "block" }, "t");
    expect(await guarded("gh-3")).toBe(true);
    const second = (await usage("gh-3", "createBudget", { ...alert, mode: "block" }, "t")).value;
    await usage("gh-3", "deleteBudget", first.id, "t");
    expect(await guarded("gh-3")).toBe(true);
    await usage("gh-3", "deleteBudget", second.id, "t");
    expect(await guarded("gh-3")).toBe(false);
    expect(await guarded("gh-1")).toBe(true);
  });

  it("divides receipts between the files of the library and notes a passed limit once", async () => {
    const library = (method: string, ...args: unknown[]) =>
      rpc("MULTIX_LIBRARY", "gh-costs", method, ...args);
    const now = Date.now();
    await usage("gh-costs", "begin", begin("job-1"));
    await usage("gh-costs", "settle", {
      jobId: "job-1",
      status: "succeeded",
      createdAt: now,
      finishedAt: now + 1000,
      exitCode: 0,
      outputs: [{ name: "a.png", bytes: 3, stored: true }],
      run: {
        command: "gemini image",
        provider: "gemini",
        ok: true,
        exitCode: 0,
        durationMs: 900,
        usage: { cost_usd: 0.5 },
      },
    });
    const page = await usage("gh-costs", "costReceipts", now - 60_000, now + 60_000, null);
    expect(page).toMatchObject({ receipts: [{ id: "job-1", settledUsd: 0.5 }], next: null });
    expect(await usage("gh-costs", "costReceiptsOf", ["job-1"])).toMatchObject({
      receipts: [{ id: "job-1" }],
    });
    expect(await usage("gh-costs", "costCoverage", ["job-1", "job-2"])).toMatchObject({
      missing: ["job-2"],
    });
    expect(await library("costFiles", ["job-1"], ["label"])).toEqual({ runs: [], labels: {} });
    expect(await library("costStoredRuns", 0, now)).toMatchObject({ runs: [], withoutRun: 0 });
    for (const by of ["asset", "project", "media_type", "provider", "model"]) {
      expect(await library("costStorage", by, 0, now, ["x"], null)).toMatchObject({ rows: [] });
    }
    const options = { projectId: null, limit: 5 };
    expect(await library("costUnused", 30, null, options)).toMatchObject({ files: [] });

    const alert = (metric: string, threshold: number) =>
      library("saveCostAlert", null, {
        name: metric,
        metric,
        threshold,
        projectId: null,
        days: 30,
      });
    const { id } = await alert("spend_usd", 0.4);
    await alert("unknown_runs", 1);
    await usage("gh-costs", "ring");
    await usage("gh-costs", "ring");
    const { items } = await usage("gh-costs", "activities", { kind: "library.cost_alert" });
    expect(items).toMatchObject([
      { actor: "system", target: id, meta: { metric: "spend_usd", threshold: 0.4, value: 0.5 } },
    ]);
    expect((await library("costAlerts"))[0].crossedAt).toBeGreaterThan(0);
  });
});
