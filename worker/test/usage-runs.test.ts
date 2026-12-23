/**
 * The catalogue's usage view against the CLI's: the same runs give the same
 * rows, whether they were synced from a machine or ran as jobs here.
 */

import { describe, expect, it } from "vitest";
import type { CostReceipt } from "../../src/budget/cost-receipt.js";
import { type LedgerRun, USAGE_GROUPS, aggregateUsage } from "../../src/catalog/usage-aggregate.js";
import { mergeRemoteRuns } from "../../src/catalog/usage-run.js";
import { MIGRATIONS } from "../src/usage/usage-schema.js";
import { UsageService } from "../src/usage/usage-service.js";
import type { CliImportEntry, SettleInput } from "../src/usage/usage-types.js";
import { memorySql } from "./usage-sql.js";

const T0 = Date.UTC(2026, 9, 26, 12);
const now = () => T0;
let seq = 0;

type Run = LedgerRun & { exit_code: number };

function entry(over: Partial<Run> = {}): Run {
  seq++;
  return {
    id: `h_remote${seq}`,
    ts: new Date(T0 - 3_600_000 + seq * 1000).toISOString(),
    duration_ms: 500 * seq,
    command: "fal video",
    provider: "fal",
    model_resolved: "bytedance/seedance-2.5/text-to-video",
    ok: true,
    exit_code: 0,
    http: { requests: 1, errors: 0, ms: 10 } as LedgerRun["http"],
    ...over,
  };
}

const receipt = (operation_id: string, over: Partial<CostReceipt> = {}): CostReceipt => ({
  schema: "multix.cost/v1",
  operation_id,
  role: "charge",
  status: "settled",
  currency: "USD",
  provider_reported: { cost_usd: null, credits: null },
  actual_usd: 0.5,
  actual_source: "provider_reported",
  variance_usd: null,
  at: new Date(T0).toISOString(),
  ...over,
});

/** The CLI's own mapping, as `multix history sync` sends it (loaded untyped: it needs Node types). */
const sync = (await import(
  /* @vite-ignore */ new URL("../../src/commands/agent/history-sync.ts", import.meta.url).pathname
)) as { toImportEntry: (e: unknown) => CliImportEntry };

const synced = (e: Run): CliImportEntry =>
  JSON.parse(
    JSON.stringify(
      sync.toImportEntry({ v: 1, version: "1.0.0", cwd: "/home/alice", argv: ["secret"], ...e }),
    ),
  );

function ledger(): Run[] {
  return [
    entry({
      job: { id: "j1", attempt: 2 },
      cost: receipt("fal:j1", { status: "uncertain", actual_usd: null, actual_source: null }),
    }),
    entry({
      command: "fal status",
      model_resolved: null,
      cost: receipt("fal:j1", { role: "observation" }),
    }),
    entry({
      ok: false,
      exit_code: 5,
      error: { code: "JOB_FAILED" },
      cost: receipt("fal:j2", { status: "unknown", actual_usd: null, actual_source: null }),
    }),
    entry({ ok: false, exit_code: 130, error: { code: "CANCELLED" } }),
    entry({
      ok: false,
      exit_code: 3,
      http: undefined,
      cost: receipt("run:none", { role: "none", actual_usd: 0, actual_source: "no_request" }),
    }),
    entry({
      provider: "leonardo",
      command: "leonardo image",
      model_resolved: "phoenix",
      cost: receipt("leonardo:g1", {
        actual_usd: null,
        actual_source: null,
        provider_reported: { cost_usd: null, credits: 9 },
      }),
    }),
    entry({
      provider: "gemini",
      command: "gemini image",
      model_resolved: "gemini-3-pro-image",
      usage: { cost_usd: 0.04 },
      provider_ids: ["resp-1"],
    }),
  ];
}

describe("catalogue usage of synced runs", () => {
  it.each([...USAGE_GROUPS])("equals multix catalog usage --by %s", (by) => {
    const runs = ledger();
    const usage = new UsageService(memorySql(), now);
    expect(usage.importCli(runs.map(synced), undefined, "test")).toMatchObject({
      ok: true,
      value: { accepted: runs.length, rejected: [] },
    });
    const view = usage.catalogUsage(by, {});
    expect(view.usage).toEqual(aggregateUsage(runs, by));
    // The run that never reached the provider is not a request.
    expect(view).toMatchObject({ runs: runs.length - 1, truncated: false });
  });

  it("does not double a run synced twice, and filters by provider and time", () => {
    const runs = ledger();
    const usage = new UsageService(memorySql(), now);
    usage.importCli(runs.map(synced), undefined, "test");
    usage.importCli(runs.map(synced), undefined, "test");
    expect(usage.catalogUsage("provider", { provider: "gemini" }).usage).toEqual(
      aggregateUsage(
        runs.filter((r) => r.provider === "gemini"),
        "provider",
      ),
    );
    const since = Date.parse((runs[5] as Run).ts);
    expect(usage.catalogUsage("provider", { since }).runs).toBe(2);
  });

  it("rejects only the run that ends after the last date, and keeps the rest", () => {
    const usage = new UsageService(memorySql(), now);
    const cost = receipt("op-endless");
    const endless = { ...synced(entry({ cost })), duration_ms: 1e20 };
    (endless.cost as { at?: string }).at = undefined;
    const good = synced(entry());
    expect(usage.importCli([endless, good], undefined, "test")).toMatchObject({
      ok: true,
      value: { accepted: 1, rejected: [{ id: endless.id }] },
    });
    expect(usage.catalogUsage("provider", {}).runs).toBe(1);
  });
});

describe("catalogue usage of jobs", () => {
  const jobId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  function job(usage: UsageService, n: number, over: Partial<SettleInput>) {
    usage.begin({
      jobId: jobId(n),
      source: "mcp",
      command: "fal video",
      provider: "fal",
      startedAt: T0 - 60_000 + n,
      price: { free: false, expectedUsd: null, holdUsd: null, upperBound: "none" },
    });
    usage.settle({
      jobId: jobId(n),
      status: "succeeded",
      createdAt: T0 - 60_000 + n,
      runningAt: T0 - 59_000,
      finishedAt: T0,
      exitCode: 0,
      outputs: [],
      ...over,
    } as SettleInput);
  }
  const ran = (over: Record<string, unknown> = {}) =>
    ({
      command: "fal video",
      provider: "fal",
      model: "bytedance/seedance-2.5/text-to-video",
      modelResolved: "bytedance/seedance-2.5/text-to-video",
      ok: true,
      exitCode: 0,
      durationMs: 4000,
      http: { requests: 2, errors: 0, ms: 1 },
      ...over,
    }) as SettleInput["run"];

  it("counts finished, timed out and canceled jobs, and leaves out what never ran", () => {
    const usage = new UsageService(memorySql(), now);
    job(usage, 1, {
      run: ran({
        cost: {
          operation_id: "fal:a",
          role: "charge",
          status: "settled",
          actual_usd: 0.3,
          actual_source: "provider_reported",
        },
      }),
    });
    job(usage, 2, { status: "timed_out", exitCode: null });
    job(usage, 3, { status: "canceled", exitCode: null });
    // Refused by the CLI before a request.
    job(usage, 4, {
      status: "failed",
      exitCode: 3,
      run: ran({
        ok: false,
        exitCode: 3,
        http: undefined,
        cost: {
          operation_id: "run:b",
          role: "none",
          status: "settled",
          actual_usd: 0,
          actual_source: "no_request",
        },
      }),
    });
    const { usage: rows, runs } = usage.catalogUsage("provider", {});
    expect(runs).toBe(3);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ requests: 3, operations: 3, completed: 1, canceled: 1 });
    // The two jobs that may have been charged are counted, never added as $0.
    expect(rows[0]?.cost).toMatchObject({ known_usd: 0.3 });
    expect(rows[0]?.cost.uncertain_operations).toBe(2);
  });

  it("lets a synced status read raise the cost of a job, never lower it", () => {
    const charge = (operation_id: string, actual_usd: number | null) =>
      ran({
        cost: {
          operation_id,
          role: "charge",
          status: actual_usd === null ? "uncertain" : "settled",
          ...(actual_usd === null ? {} : { actual_usd, actual_source: "provider_reported" }),
        },
      });
    const read = (over: Partial<Run>) =>
      entry({
        ts: new Date(T0 - 1000 + seq).toISOString(),
        command: "fal status",
        model_resolved: null,
        ...over,
      });
    const claiming = (operation_id: string, actual_usd: number) =>
      read({ cost: receipt(operation_id, { role: "observation", actual_usd }) });
    const cases: Array<[number | null, Run[], number, number]> = [
      [0.4, [claiming("fal:x", 0)], 0.4, 0],
      [0.4, [claiming("fal:x", 0.1)], 0.4, 0],
      // An entry without a receipt joins the operation by its job id.
      [0.4, [read({ usage: { cost_usd: 0 }, job: { id: "x", attempt: 1 } })], 0.4, 0],
      [0.4, [claiming("fal:x", 0.9), claiming("fal:x", 0.5)], 0.9, 0],
      // $0 claimed by a machine does not prove that an uncertain job was free.
      [null, [claiming("fal:x", 0)], 0, 1],
      [null, [claiming("fal:x", 0.2)], 0.2, 0],
    ];
    for (const [recorded, reads, known, uncertain] of cases) {
      const usage = new UsageService(memorySql(), now);
      job(usage, 1, { run: charge("fal:x", recorded) });
      expect(usage.importCli(reads.map(synced), undefined, "test")).toMatchObject({
        value: { rejected: [] },
      });
      const [row] = usage.catalogUsage("provider", {}).usage;
      expect(row).toMatchObject({ requests: 1 + reads.length, operations: 1 });
      expect(row?.cost).toMatchObject({ known_usd: known, uncertain_operations: uncertain });
      // `multix catalog usage --remote` counts the same runs the same way, on any machine
      // and on the one that made the reads, before and after it synced them.
      const page = usage.usageRuns({}, null);
      if (!page.ok) throw new Error("page failed");
      const { runs } = page.value;
      const jobs = runs.filter((r) => !r.id.startsWith("h_"));
      expect(jobs).toHaveLength(1);
      for (const [local, remote] of [
        [[], runs],
        [reads, runs],
        [reads.slice(0, 1), runs],
        [reads, jobs],
      ] as const) {
        expect(aggregateUsage(mergeRemoteRuns(local, remote).entries, "provider")).toEqual([row]);
      }
    }
  });

  it("pages newest first without gaps, and rejects a made-up cursor", () => {
    const usage = new UsageService(memorySql(), now);
    const at = new Date(T0 - 1000).toISOString();
    // Same start time: the id breaks the tie.
    usage.importCli(
      Array.from({ length: 5 }, () => synced(entry({ ts: at }))),
      undefined,
      "test",
    );
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = usage.usageRuns({}, cursor, 2);
      if (!page.ok) throw new Error("page failed");
      seen.push(...page.value.runs.map((r) => r.id));
      cursor = page.value.next;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(usage.usageRuns({}, "1' OR 1=1", 2)).toMatchObject({ ok: false });
  });
});

describe("ledgers written before runs were kept", () => {
  it("open, keep their events and count only the newer runs", () => {
    const sql = memorySql();
    sql.exec("CREATE TABLE ledger_schema (id INTEGER PRIMARY KEY, version INTEGER)");
    for (const statement of (MIGRATIONS.slice(0, -1) as string[][]).flat()) sql.exec(statement);
    sql.exec("INSERT INTO ledger_schema (id, version) VALUES (1, ?)", MIGRATIONS.length - 1);
    const usage = new UsageService(sql, now);
    usage.importCli([synced(entry())], undefined, "test");
    expect(sql.exec("SELECT version FROM ledger_schema")).toEqual([{ version: MIGRATIONS.length }]);
    expect(usage.catalogUsage("provider", {}).runs).toBe(1);
  });
});
