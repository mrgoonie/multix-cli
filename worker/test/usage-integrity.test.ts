/**
 * What must hold however runs reach the ledger: a blocking budget stays closed,
 * an uploaded history cannot lower what the server recorded, and one provider
 * operation is counted once.
 */

import { describe, expect, it } from "vitest";
import { budgetsPage } from "../src/pages/budgets-page.js";
import { DEFAULT_PREFERENCES } from "../src/pages/preferences.js";
import type { RunCost, RunPrice } from "../src/usage/run-cost.js";
import { UsageService } from "../src/usage/usage-service.js";
import type { CliImportEntry, SettleInput } from "../src/usage/usage-types.js";
import { memorySql, testClock } from "./usage-sql.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OPERATION = "minimax:task-1";
const FREE: RunPrice = { free: true, expectedUsd: 0, holdUsd: 0, upperBound: "proven" };
const UNPRICED: RunPrice = { free: false, expectedUsd: null, holdUsd: null, upperBound: "none" };
const priced = (usd: number): RunPrice => ({
  free: false,
  expectedUsd: usd,
  holdUsd: usd,
  upperBound: "estimated",
});

function setup() {
  const clock = testClock();
  const usage = new UsageService(memorySql(), clock.now);
  let seq = 0;
  const start = (price: RunPrice, command = "minimax video") => {
    const jobId = `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
    const result = usage.begin({
      jobId,
      source: "rest",
      clientId: "api_key:k1",
      command,
      provider: "minimax",
      price,
      startedAt: clock.now() - HOUR + seq * 60_000,
    });
    return { jobId, result };
  };
  /** A finished server job of the operation. */
  const job = (price: RunPrice, cost?: Partial<RunCost>, over: Partial<SettleInput> = {}) => {
    const { jobId } = start(price, cost?.role === "observation" ? "minimax status" : undefined);
    const createdAt = clock.now() - HOUR + seq * 60_000;
    usage.settle({
      jobId,
      status: "succeeded",
      createdAt,
      runningAt: createdAt + 1000,
      finishedAt: createdAt + 41_000,
      exitCode: 0,
      outputs: [],
      timings: { inputsMs: 0, cliMs: 40_000, uploadMs: 0 },
      run: {
        command: "minimax video",
        provider: "minimax",
        ok: true,
        exitCode: 0,
        durationMs: 39_000,
        cost: { operation_id: OPERATION, role: "charge", status: "unknown", ...cost },
      },
      ...over,
    });
    return jobId;
  };
  const upload = (id: string, cost: Partial<RunCost>, over: Partial<CliImportEntry> = {}) =>
    usage.importCli(
      [
        {
          id,
          ts: new Date(clock.now() - 30 * 60_000).toISOString(),
          duration_ms: 1000,
          command: "minimax status",
          provider: "minimax",
          ok: true,
          exit_code: 0,
          cost: { operation_id: OPERATION, role: "observation", status: "settled", ...cost },
          ...over,
        },
      ],
      undefined,
      "api_key:import",
    );
  const known = () => usage.summary({ from: clock.now() - 390 * DAY, to: clock.now() + DAY }).kpis;
  return { clock, usage, start, job, upload, known };
}

const CAP = { name: "cap", scope: "account", period: "month", limitUsd: 1, mode: "block" };

describe("switching a budget to blocking", () => {
  it("refuses unpriced jobs unless the change allows them", () => {
    const { usage, start } = setup();
    const created = usage.createBudget({ ...CAP, mode: "alert" }, "t");
    if (!created.ok) throw new Error(created.error);
    const { id } = created.value;
    expect(created.value.unknownPrice).toBe("allow");
    expect(usage.updateBudget(id, { mode: "block" }, "t")).toMatchObject({
      ok: true,
      value: { mode: "block", unknownPrice: "block" },
    });
    expect(start(UNPRICED).result).toMatchObject({ ok: false, reason: "unknown_price" });

    usage.updateBudget(id, { mode: "alert" }, "t");
    usage.updateBudget(id, { mode: "block", unknownPrice: "allow" }, "t");
    expect(start(UNPRICED).result.ok).toBe(true);
    // An open block stays as chosen when something else changes.
    expect(usage.updateBudget(id, { limitUsd: 2 }, "t")).toMatchObject({
      value: { unknownPrice: "allow" },
    });
  });

  it("offers the default, not the stored value, in the edit form of an alert budget", () => {
    const { usage, clock } = setup();
    const form = () =>
      budgetsPage(
        { csrf: "c", login: "octocat", prefs: DEFAULT_PREFERENCES },
        { statuses: usage.budgets(), debugUntil: 0, now: clock.now() },
      );
    const created = usage.createBudget({ ...CAP, mode: "alert" }, "t");
    if (!created.ok) throw new Error(created.error);
    const selected = /name="unknown_price">.*?<option value="(\w+)" selected/s;
    expect(selected.exec(form())?.[1]).toBe("auto");
    usage.updateBudget(created.value.id, { mode: "block", unknownPrice: "allow" }, "t");
    expect(selected.exec(form())?.[1]).toBe("allow");
  });
});

describe("imported history and what the server recorded", () => {
  it("cannot lower a job's cost to get past a blocking budget", () => {
    const { usage, start, job, upload, known } = setup();
    usage.createBudget(CAP, "t");
    const paid = job(priced(0.95), { status: "settled", actual_usd: 0.95 });
    expect(start(priced(0.95)).result.ok).toBe(false);
    upload("h_zero", { actual_usd: 0 });
    upload("h_less", { actual_usd: 0.1 });
    expect(usage.event(paid)?.event).toMatchObject({
      actualCostUsd: 0.95,
      countedElsewhere: false,
    });
    expect(known().actualUsd).toBe(0.95);
    expect(usage.budgets()[0]?.committedUsd).toBe(0.95);
    expect(start(priced(0.95)).result.ok).toBe(false);
  });

  it("cannot move a cost out of the budget's window with an older submit", () => {
    const { clock, usage, job, upload } = setup();
    usage.createBudget(CAP, "t");
    job(FREE, { role: "observation", status: "settled", actual_usd: 0.9 });
    upload(
      "h_old",
      { role: "charge", status: "unknown" },
      { ts: new Date(clock.now() - 300 * DAY).toISOString() },
    );
    expect(usage.budgets()[0]?.committedUsd).toBe(0.9);
  });

  it("adds a cost to an unknown one without freeing any of the hold", () => {
    const { usage, job, upload, known } = setup();
    usage.createBudget(CAP, "t");
    const uncertain = job(priced(0.8), { status: "uncertain" });
    expect(usage.budgets()[0]).toMatchObject({ heldUsd: 0.8, committedUsd: 0.8 });
    upload("h_zero", { actual_usd: 0 });
    expect(usage.event(uncertain)?.event.actualCostUsd).toBeNull();
    upload("h_some", { actual_usd: 0.3 });
    expect(known().actualUsd).toBe(0.3);
    expect(usage.budgets()[0]).toMatchObject({ actualUsd: 0.3, heldUsd: 0.5, committedUsd: 0.8 });
    // A later, lower upload does not undo it; a higher one counts once.
    upload("h_lower", { actual_usd: 0.05 });
    expect(usage.budgets()[0]).toMatchObject({ actualUsd: 0.3, committedUsd: 0.8 });
    upload("h_higher", { actual_usd: 0.9 });
    expect(usage.budgets()[0]).toMatchObject({ actualUsd: 0.9, heldUsd: 0, committedUsd: 0.9 });
    // The provider's own answer to this server, and the owner's invoice, still settle it.
    usage.adjust(uncertain, { kind: "billed", amountUsd: 0.2, reason: "invoice" }, "t");
    expect(usage.budgets()[0]?.committedUsd).toBe(0.2);
  });

  it("gives the same totals when the upload arrives first", () => {
    const { usage, job, upload } = setup();
    usage.createBudget(CAP, "t");
    upload("h_first", { actual_usd: 0.1 });
    job(priced(0.8), { status: "settled", actual_usd: 0.7 });
    expect(usage.budgets()[0]).toMatchObject({ actualUsd: 0.7, committedUsd: 0.7 });
  });
});

describe("a billed amount on a run that does not carry the cost", () => {
  const amount = (usd: number) => ({ kind: "billed", amountUsd: usd, reason: "invoice" });

  it("is counted once for the operation, in the totals and in budgets", () => {
    for (const reportedBy of ["poll", "submit"] as const) {
      const { usage, job, known } = setup();
      usage.createBudget({ ...CAP, limitUsd: 10 }, "t");
      const paid = { status: "settled", actual_usd: 1 } as const;
      const submit = job(priced(1), reportedBy === "submit" ? paid : {});
      const poll = job(FREE, {
        role: "observation",
        ...(reportedBy === "poll" ? paid : {}),
      });
      usage.adjust(poll, amount(1.25), "t");
      expect(known().actualUsd, reportedBy).toBe(1.25);
      expect(usage.budgets()[0]?.committedUsd, reportedBy).toBe(1.25);
      expect(usage.event(submit)?.event).toMatchObject({
        actualCostUsd: null,
        countedElsewhere: true,
      });
      // The last amount entered wins, on whichever run it is entered.
      usage.adjust(submit, amount(1.5), "t");
      expect(known().actualUsd, reportedBy).toBe(1.5);
      usage.adjust(poll, amount(2), "t");
      expect(known().actualUsd, reportedBy).toBe(2);
    }
  });

  it("still adds up the invoices of two real submits", () => {
    const { usage, job, known } = setup();
    const first = job(priced(1), {});
    job(priced(1), { status: "settled", actual_usd: 1 });
    usage.adjust(first, amount(0.5), "t");
    expect(known().actualUsd).toBe(1.5);
  });
});

describe("timeline, scenes and activities", () => {
  it("places the provider phases inside the command and ignores malformed ones", () => {
    const { usage, job } = setup();
    const run = {
      command: "minimax video",
      provider: "minimax",
      ok: true,
      exitCode: 0,
      durationMs: 39_000,
    };
    const timed = job(UNPRICED, undefined, {
      run: {
        ...run,
        http: {
          requests: 5,
          errors: 0,
          ms: 900,
          phases: { submit: [100, 600], poll: [2000, 30_000], download: [30_100, 99_000] },
        },
      },
    });
    const { spans, startedAt } = usage.event(timed)?.event ?? { spans: [], startedAt: 0 };
    expect(spans.map((s) => [s.name, s.start - startedAt, s.end - startedAt])).toEqual([
      ["queue", 0, 1000],
      ["inputs", 1000, 1000],
      ["cli", 1000, 41_000],
      // The command's last 39 s are the run itself; the download is cut at its end.
      ["submit", 2100, 2600],
      ["poll", 4000, 32_000],
      ["download", 32_100, 41_000],
      ["upload", 41_000, 41_000],
    ]);
    const odd = job(UNPRICED, undefined, {
      run: {
        ...run,
        http: { requests: 1, errors: 0, ms: 1, phases: { poll: [9, 1], submit: "x" } as never },
      },
    });
    expect(usage.event(odd)?.event.spans.map((s) => s.name)).toEqual([
      "queue",
      "inputs",
      "cli",
      "upload",
    ]);
  });

  it("breaks cost down by scene for remote and synced renders", () => {
    const { clock, usage, job, upload } = setup();
    const render = (scene: string, usd: number) =>
      job(UNPRICED, undefined, {
        run: {
          command: "scene render",
          provider: "scene",
          ok: true,
          exitCode: 0,
          durationMs: 1000,
          usage: { cost_usd: usd },
          scene,
        },
      });
    render("s01", 0.2);
    render("s02", 0.5);
    upload(
      "h_scene",
      { operation_id: "run:h_scene", role: "charge", actual_usd: 0.1 },
      { command: "scene render", provider: "scene", scene: "s01" },
    );
    const filter = { from: clock.now() - DAY, to: clock.now() + DAY };
    const rows = usage.summary(filter).breakdown.scene.map((r) => [r.key, r.jobs, r.knownUsd]);
    expect(rows).toEqual([
      ["s02", 1, 0.5],
      ["s01", 2, 0.3],
    ]);
    expect(usage.summary({ ...filter, scene: "s01" }).kpis.jobs).toBe(2);
  });

  it("records each job's start, end and stored files", () => {
    const { usage, job, start } = setup();
    const done = job(priced(0.1), undefined, {
      outputs: [
        { name: "a.mp4", bytes: 500, stored: true },
        { name: "b.mp4", bytes: 20, stored: false },
      ],
    });
    const refused = start(priced(0.1)).jobId;
    usage.release(refused, "SERVER_BUSY", "server at capacity");
    const log = usage.activities({}).items.reverse();
    expect(log.map((a) => [a.kind, a.actor, a.target, a.meta])).toEqual([
      [
        "job.submitted",
        "api_key:k1",
        done,
        { command: "minimax video", provider: "minimax", project: null },
      ],
      ["job.finished", "system", done, { command: "minimax video", status: "succeeded" }],
      ["upload.stored", "system", done, { files: 1, bytes: 500 }],
      [
        "job.submitted",
        "api_key:k1",
        refused,
        { command: "minimax video", provider: "minimax", project: null },
      ],
      [
        "job.finished",
        "system",
        refused,
        { command: "minimax video", status: "rejected", errorCode: "SERVER_BUSY" },
      ],
    ]);
    expect(usage.verifyActivities().ok).toBe(true);
  });
});
