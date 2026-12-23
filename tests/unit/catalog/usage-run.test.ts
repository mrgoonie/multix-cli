/**
 * The reduced run a multix server keeps: it must count exactly like the
 * ledger entry it came from, and carry nothing private.
 */

import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "../../../src/agent/history-store.js";
import type { CostReceipt } from "../../../src/budget/cost-receipt.js";
import { USAGE_GROUPS, aggregateUsage } from "../../../src/catalog/usage-aggregate.js";
import {
  type UsageRun,
  mergeRemoteRuns,
  parseUsageRun,
  toLedgerRun,
  toUsageRun,
} from "../../../src/catalog/usage-run.js";

const T0 = Date.parse("2026-10-27T10:00:00.000Z");
let seq = 0;

function entry(over: Partial<HistoryEntry> = {}): HistoryEntry {
  seq++;
  return {
    v: 1,
    id: `h_run${seq}`,
    ts: new Date(T0 + seq * 60_000).toISOString(),
    duration_ms: 1000 * seq,
    cwd: "/home/alice/private",
    version: "0.0.0",
    command: "fal video",
    provider: "fal",
    argv: ["fal", "video", "secret prompt"],
    ok: true,
    exit_code: 0,
    model_resolved: "bytedance/seedance-2.5/text-to-video",
    http: { requests: 1, errors: 0, ms: 1000 },
    ...over,
  };
}

function receipt(over: Partial<CostReceipt> & Pick<CostReceipt, "operation_id">): CostReceipt {
  return {
    schema: "multix.cost/v1",
    role: "charge",
    status: "settled",
    currency: "USD",
    provider_reported: { cost_usd: null, credits: null },
    actual_usd: null,
    actual_source: null,
    variance_usd: null,
    at: new Date(T0).toISOString(),
    ...over,
  };
}

/** What the server stores and sends back. */
function overTheWire(entries: HistoryEntry[]): UsageRun[] {
  return entries.flatMap((e) => {
    const run = toUsageRun(e);
    const back = run && parseUsageRun(JSON.parse(JSON.stringify(run)));
    return back ? [back] : [];
  });
}

const paid = (id: string, usd: number, at = T0) =>
  receipt({
    operation_id: id,
    actual_usd: usd,
    actual_source: "provider_reported",
    at: new Date(at).toISOString(),
  });

function mixedLedger(): HistoryEntry[] {
  return [
    // One operation: submit without a cost yet, a poll that settles it, a repeated poll.
    entry({
      job: { provider: "fal", id: "j1", attempt: 3 } as HistoryEntry["job"],
      cost: receipt({ operation_id: "fal:j1", status: "uncertain" }),
    }),
    entry({
      command: "fal status",
      cost: { ...paid("fal:j1", 0.5, T0 + 1000), role: "observation" },
    }),
    entry({
      command: "fal status",
      model_resolved: null,
      cost: { ...paid("fal:j1", 0.5, T0 + 2000), role: "observation" },
    }),
    // Provider verdict, cancel, refused before a request, dry run, estimate.
    entry({ ok: false, exit_code: 5, error: { code: "JOB_FAILED", message: "bad prompt" } }),
    entry({ ok: false, exit_code: 130, error: { code: "CANCELLED", message: "x" } }),
    entry({
      ok: false,
      exit_code: 3,
      http: undefined,
      cost: receipt({ operation_id: "run:x", role: "none", actual_usd: 0 }),
    }),
    entry({ dry_run: true }),
    entry({ estimate_only: true } as Partial<HistoryEntry>),
    // Credits, estimate only on the receipt, and runs older than receipts.
    entry({
      provider: "leonardo",
      command: "leonardo image",
      model_resolved: "phoenix",
      cost: receipt({
        operation_id: "leonardo:g1",
        provider_reported: { cost_usd: null, credits: 12 },
      }),
      outputs: [{ path: "/home/alice/a.png", bytes: 1 }],
    }),
    entry({
      provider: "gemini",
      command: "gemini image",
      model_resolved: "gemini-3-pro-image",
      cost: receipt({
        operation_id: "gemini:r1",
        status: "computed",
        actual_usd: 0.04,
        actual_source: "list_price",
        estimate: {
          status: "estimated",
          low_usd: 0.04,
          expected_usd: 0.05,
          high_usd: 0.06,
          upper_bound: "none",
        } as CostReceipt["estimate"],
      }),
    }),
    entry({ usage: { cost_usd: 0.2 }, provider_ids: ["old-1"], http: undefined }),
    entry({ usage: { cost_usd: 0.2 }, provider_ids: ["old-1"] }),
  ];
}

describe("usage runs", () => {
  it.each([...USAGE_GROUPS])("count like the ledger entries they came from, by %s", (by) => {
    const ledger = mixedLedger();
    const rows = aggregateUsage(ledger, by);
    expect(rows.length).toBeGreaterThan(0);
    expect(aggregateUsage(overTheWire(ledger).map(toLedgerRun), by)).toEqual(rows);
  });

  it("carry no argv, path, error text or working directory", () => {
    const text = JSON.stringify(overTheWire(mixedLedger()));
    for (const leak of ["secret prompt", "alice", "bad prompt", "argv", "cwd", "a.png"]) {
      expect(text).not.toContain(leak);
    }
  });

  it("drop values that are not identifiers, and refuse a run without the basics", () => {
    const good = toUsageRun(entry()) as UsageRun;
    const dirty = parseUsageRun({
      ...good,
      model: "https://cdn.example.com/x.png?sig=abc",
      error_code: "free text here",
      outputs: 1e12,
      provider_ids: ["ok-1", "https://signed.example.com/?token=1", { a: 1 }],
      cost_usd: -1,
      cost: { operation_id: "https://x.example.com", role: "charge", status: "settled" },
      prompt: "leak me",
    });
    expect(dirty).toEqual({ ...good, model: undefined, outputs: 1000, provider_ids: ["ok-1"] });
    expect(JSON.stringify(dirty)).not.toMatch(/https|leak/);
    for (const bad of [null, {}, { ...good, id: "../x" }, { ...good, ts: "soon" }]) {
      expect(parseUsageRun(bad)).toBeUndefined();
    }
  });

  it("refuse a run whose start or end is not a date, and drop such a cost time", () => {
    const good = toUsageRun(entry()) as UsageRun;
    const cost = { operation_id: "op-1", role: "charge", status: "settled" } as const;
    for (const bad of [
      { duration_ms: 1e20 },
      { duration_ms: Number.POSITIVE_INFINITY },
      { ts: "+012026-01-01T00:00:00.000Z" },
      { ts: "9999-12-31T23:59:59.000Z", duration_ms: 1_000 },
    ]) {
      expect(parseUsageRun({ ...good, cost, ...bad })).toBeUndefined();
    }
    const run = parseUsageRun({ ...good, cost: { ...cost, at: "+012026-01-01T00:00:00.000Z" } });
    expect(run?.cost).toEqual(cost);
    const end = new Date(Date.parse(good.ts) + good.duration_ms).toISOString();
    expect(toLedgerRun(run as UsageRun).cost?.at).toBe(end);
  });
});

describe("mergeRemoteRuns", () => {
  it("takes a synced run once", () => {
    const local = [entry({ cost: paid("fal:a", 1) }), entry({ cost: paid("fal:b", 2) })];
    const merged = mergeRemoteRuns(local, overTheWire(local));
    expect(merged).toMatchObject({ added: 0, duplicates: 2 });
    expect(aggregateUsage(merged.entries, "provider")).toEqual(aggregateUsage(local, "provider"));
  });

  it("counts an operation submitted here and polled on the server once, with one cost", () => {
    const local = [entry({ cost: receipt({ operation_id: "fal:j9", status: "uncertain" }) })];
    const remote = overTheWire([
      entry({
        command: "fal status",
        cost: { ...paid("fal:j9", 0.7, T0 + 5000), role: "observation" },
      }),
      entry({ cost: paid("fal:other", 0.3) }),
    ]);
    const merged = mergeRemoteRuns(local, remote);
    expect(merged).toMatchObject({ added: 2, duplicates: 0 });
    const [row] = aggregateUsage(merged.entries, "provider");
    expect(row).toMatchObject({ requests: 3, operations: 2, completed: 2 });
    expect(row?.cost.known_usd).toBeCloseTo(1.0);
  });

  it("lets a status read made here raise the cost of a server job, never lower it", () => {
    const read = (op: string, usd: number) =>
      entry({ command: "fal status", cost: { ...paid(op, usd, T0 + 5000), role: "observation" } });
    const [job] = overTheWire([entry({ cost: paid("fal:job", 0.4) })]);
    const remote = [{ ...(job as UsageRun), id: "job_1" }];
    const known = (local: HistoryEntry[]) =>
      aggregateUsage(mergeRemoteRuns(local, remote).entries, "provider")[0]?.cost.known_usd;
    expect(known([read("fal:job", 0)])).toBe(0.4);
    expect(known([read("fal:job", 0.9)])).toBe(0.9);
    // An operation the server did not submit stays as this machine recorded it.
    expect(known([entry({ cost: paid("fal:own", 2) }), read("fal:own", 0)])).toBe(0.4);
  });
});
