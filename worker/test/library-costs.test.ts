/** What files cost: receipts of the ledger divided between files, and what nobody knows staying unknown. */

import { describe, expect, it } from "vitest";
import { split } from "../src/library/cost-allocation.js";
import { costSetup as setup } from "./cost-setup.js";
import { READ } from "./library-rest.js";
import { BUDGETS, RUNS, send } from "./library-runs.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON response bodies are untyped in tests
type Json = any;
const media = (id: string) => `multix://media/${id}`;
const sum = (rows: Json[], field = "known_usd") =>
  Math.round(rows.reduce((n, row) => n + (row?.[field] ?? 0), 0) * 1e9) / 1e9;
const FOUR = ["a.png", "b.png", "c.png", "d.png"];

describe("dividing a cost", () => {
  it("always gives parts that add up to it", () => {
    for (const [total, count] of [
      [1_000_000_000, 3],
      [-5, 2],
      [1, 4],
      [0, 3],
    ] as const) {
      const parts = split(total, count);
      expect(parts).toHaveLength(count);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
    }
  });
});

describe("costs of the library", () => {
  it("counts a $1 job with four outputs as $1 in total, however often they are used again", async () => {
    const w = await setup();
    const ref = w.add("ref.png", { sha256: "a".repeat(64) });
    const request = { ...w.image, inputs: { ref: media(ref) } };
    const made = await w.make(request, FOUR, 1);
    const before = await w.get("/costs?by=asset");
    expect(before.totals).toMatchObject({ known_usd: 1, status: "settled", runs: 1 });
    const paid = before.rows.filter((r: Json) => r.runs > 0);
    expect(paid.map((r: Json) => r.known_usd)).toEqual([0.25, 0.25, 0.25, 0.25]);

    const again = (await w.post("/jobs", { ...request, reuse: true })).body;
    expect(again.reuse).toMatchObject({ hit: true });
    for (const file of made.files.slice(0, 2)) {
      await w.make({ ...w.image, inputs: { ref: media(file) } }, ["e.png"], 0);
    }
    const after = await w.get("/costs?by=asset");
    expect(after.totals.known_usd).toBe(1);
    expect(sum([...after.rows, after.rest, ...Object.values(after.without_file)])).toBe(1);
    for (const by of ["project", "media_type", "provider", "model"]) {
      const report = await w.get(`/costs?by=${by}`);
      expect(sum([...report.rows, report.rest])).toBe(1);
      expect(report.totals.known_usd).toBe(1);
    }
    // Rows beyond the limit are still part of the total.
    const short = await w.get("/costs?by=asset&limit=1");
    expect(short.rows).toHaveLength(1);
    expect(sum([...short.rows, short.rest])).toBe(1);
  });

  it("reports runs of an unknown cost and never counts them as zero", async () => {
    const w = await setup();
    const { files } = await w.make(w.image, ["x.png"], null);
    const alone = await w.get("/costs?by=asset");
    expect(alone.totals).toMatchObject({ known_usd: null, status: "unknown", unknown_runs: 1 });
    expect(alone.rows).toMatchObject([
      { key: files[0], known_usd: null, status: "unknown", unknown_runs: 1 },
    ]);
    await w.make(w.image, ["y.png"], 0.5);
    const both = await w.get("/costs");
    expect(both.totals).toMatchObject({ known_usd: 0.5, status: "partial", unknown_runs: 1 });
    expect(await w.get(`/assets/${files[0]}/costs`)).toMatchObject({
      own: { known_usd: null, status: "unknown" },
      total: { known_usd: null, status: "unknown" },
    });
  });

  it("puts a shared input in the cost of each file made from it, but once in the report", async () => {
    const w = await setup();
    const source = await w.make(w.image, ["source.png"], 0.4);
    const input = { inputs: { ref: media(source.files[0] as string) } };
    const one = await w.make({ ...w.image, ...input }, ["one.png"], 0.1);
    await w.make({ ...w.image, ...input }, ["two.png"], 0.2);
    expect(await w.get(`/assets/${one.files[0]}/costs`)).toMatchObject({
      currency: "USD",
      own: { known_usd: 0.1 },
      run: { id: one.id, files: 1, noted_usd: 0.1 },
      sources: { files: 1, known_usd: 0.4 },
      total: { known_usd: 0.5, status: "settled", runs: 2 },
      runs_without_receipt: 0,
    });
    const report = await w.get("/costs?by=asset");
    expect(report.totals.known_usd).toBe(0.7);
    expect(sum(report.rows)).toBe(0.7);
  });

  it("says that history is partial when the ledger does not have a run, or never did", async () => {
    const w = await setup();
    const kept = await w.make(w.image, ["kept.png"], 0.3);
    expect((await w.get("/costs")).coverage).toMatchObject({ history: "complete" });
    const id = await w.start({ ...w.image, inputs: { ref: media(kept.files[0] as string) } });
    const [orphan] = await w.finish(id, ["orphan.png"], { costUsd: 0.9 });
    w.usage.service(w.a.userId).deleteUsage("test");
    const again = await w.make(w.image, ["later.png"], 0.2);
    const report = await w.get("/costs?by=asset");
    expect(report.totals.known_usd).toBe(0.2);
    expect(report.coverage).toMatchObject({
      history: "partial",
      files_without_receipt: 2,
      truncated: false,
    });
    expect(report.coverage.ledger_since).toBeTruthy();
    expect(report.rows.map((r: Json) => [r.key, r.known_usd])).toContainEqual([
      again.files[0],
      0.2,
    ]);
    // The library's own note is shown, but not taken for a receipt.
    expect(await w.get(`/assets/${orphan}/costs`)).toMatchObject({
      own: { known_usd: null, status: "unknown" },
      run: { noted_usd: 0.9 },
      runs_without_receipt: 2,
    });
  });

  it("knows nothing about the cost of a file nobody recorded a run for", async () => {
    const w = await setup();
    const upload = w.add("mine.png", { storedAt: Date.now() - 1000 });
    expect(await w.get(`/assets/${upload}/costs`)).toMatchObject({
      own: { status: "none", runs: 0 },
      run: null,
    });
    expect((await w.get("/costs")).coverage).toMatchObject({
      history: "complete",
      files_without_run: 1,
    });
  });

  it("gives every attempt at one provider job to its files, as the usage report counts them", async () => {
    const w = await setup();
    const job = (attempt: number) => ({ job: { id: "atlas:task-1", attempt } });
    const cost = (usd: number) => ({
      cost: {
        operation_id: "atlas:task-1",
        role: "charge" as const,
        status: "settled" as const,
        actual_usd: usd,
      },
    });
    const first = await w.start(w.image);
    w.settle(first, [], { ...job(1), ...cost(0.5) });
    await w.finish(first, []);
    const second = await w.make(w.image, ["done.png"], null, { ...job(2), ...cost(0.5) });
    const report = await w.get("/costs?by=asset");
    expect(report.totals.known_usd).toBe(w.spent().kpis.knownUsd);
    expect(report.totals.retries).toBe(1);
    expect(report.rows).toMatchObject([
      { key: second.files[0], known_usd: report.totals.known_usd },
    ]);
  });

  it("keeps money of missing and failed outputs apart instead of moving it to other files", async () => {
    const w = await setup();
    const id = await w.start(w.image);
    w.settle(id, ["small.png", "huge.png"], { usage: { cost_usd: 1 } });
    await w.finish(id, ["small.png"], { costUsd: 1 });
    const failed = await w.start(w.image);
    w.settle(failed, [], { ok: false, usage: { cost_usd: 0.2 } });
    await w.finish(failed, [], { status: "failed" });
    const report = await w.get("/costs?by=asset");
    expect(report.rows).toMatchObject([{ known_usd: 0.5 }]);
    expect(report.without_file).toMatchObject({
      not_in_library: { known_usd: 0.5 },
      no_output: { known_usd: 0.2 },
    });
    expect(report.totals.known_usd).toBe(1.2);
  });

  it("separates generation, editing and enrichment, and prices from bills", async () => {
    const w = await setup();
    const { files } = await w.make(w.image, ["pic.png"], null, {
      cost: {
        operation_id: "atlas:1",
        role: "charge",
        status: "computed",
        actual_usd: 0.1,
        rate_id: "seedream",
        actual_source: "tokens",
        rate_checked: "2026-10-01",
      },
    });
    const read = await w.start({
      command: "gemini analyze",
      options: { prompt: "what is it" },
      inputs: { files: [media(files[0] as string)] },
    });
    w.settle(read, [], {
      command: "gemini analyze",
      provider: "gemini",
      usage: { cost_usd: 0.01 },
    });
    await w.finish(read, []);
    const report = await w.get("/costs?by=asset");
    expect(report.work.map((x: Json) => [x.work, x.known_usd])).toEqual([
      ["editing", 0.1],
      ["enrichment", 0.01],
    ]);
    expect(report.totals).toMatchObject({
      estimated_usd: 0.1,
      settled_usd: 0.01,
      status: "mixed",
    });
    expect(report.rows).toMatchObject([{ key: files[0], known_usd: 0.11 }]);
    expect(report.prices).toContainEqual({
      kind: "estimated",
      source: "tokens",
      version: "seedream",
      date: "2026-10-01",
      runs: 1,
    });
    expect(report.period.from < report.period.to).toBe(true);
    expect(await w.get(`/assets/${files[0]}/costs`)).toMatchObject({
      total: { known_usd: 0.1, status: "estimated" },
      enrichment: { known_usd: 0.01 },
    });
  });

  it("groups by the project a file is in now and filters by it", async () => {
    const w = await setup();
    const { files } = await w.make({ ...w.image, project: "Old" }, ["p.png"], 0.6);
    const project = await w.project("New");
    await w.edit(files[0] as string, { project_id: project });
    await w.make(w.image, ["q.png"], 0.1);
    const { rows } = await w.get("/costs");
    expect(rows.map((r: Json) => [r.name, r.known_usd])).toEqual([
      ["New", 0.6],
      [null, 0.1],
    ]);
    const one = await w.get(`/costs?by=asset&project=${project}`);
    expect(one.totals).toMatchObject({ known_usd: 0.6, storage: { files: 1 } });
  });

  it("estimates storage by itself, from the price of the bucket", async () => {
    const w = await setup();
    w.add("big.bin", { bytes: 10e9, storedAt: Date.now() - 60 * 86_400_000 });
    const report = await w.get("/costs?by=media_type");
    expect(report.totals.known_usd).toBe(0);
    expect(report.totals.status).toBe("none");
    expect(report.totals.storage.gb_months).toBeCloseTo(10, 3);
    expect(report.totals.storage.estimated_usd).toBeCloseTo(0.185, 4);
    expect(report.storage_rates).toMatchObject([
      { usd_per_gb_month: 0.0185, source: "list_price", source_url: expect.any(String) },
    ]);
    const set = (usd: unknown) =>
      w.call("/library/storage-rate", send("PUT", { usd_per_gb_month: usd }));
    expect((await set(0.1)).body).toMatchObject({ usd_per_gb_month: 0.1, source: "set" });
    expect((await w.get("/costs")).totals.storage.estimated_usd).toBeCloseTo(1, 3);
    expect((await set("cheap")).status).toBe(400);
    expect((await set(null)).body).toMatchObject({ source: "list_price" });
  });

  it("says that the price of another provider's bucket is not known", async () => {
    const w = await setup();
    await w.a.connect({
      endpoint: "https://s3.example.com",
      region: "eu-1",
      addressing: "path",
      bucket: "media",
      accessKeyId: "LIBRARYACCESSKEY0001",
      secretAccessKey: "library-secret-access-key-0123456789",
    } as never);
    const { index } = w.core(w.a.userId);
    index.saveBinding({
      id: "b2",
      endpoint: "https://s3.example.com",
      region: "eu-1",
      addressing: "path",
      bucket: "media",
    });
    index.record({
      bindingId: "b2",
      key: "k/f.png",
      name: "f.png",
      source: "uploaded",
      bytes: 5000,
      storedAt: Date.now() - 1000,
    });
    expect((await w.get("/costs")).totals.storage).toMatchObject({
      bytes: 5000,
      estimated_usd: null,
      monthly_usd: null,
      partly_unknown: true,
    });
  });

  it("needs the usage scope for the account's spending and refuses unknown ids and filters", async () => {
    const w = await setup();
    const { files } = await w.make(w.image, ["x.png"], 0.1);
    const reader = await w.a.key(READ);
    const status = async (path: string, as = w.key) =>
      (await w.call(`/library${path}`, {}, as)).status;
    for (const path of ["/costs", "/cost-alerts"]) expect(await status(path, reader)).toBe(403);
    expect(await status(`/assets/${files[0]}/costs`, reader)).toBe(200);
    expect(await status("/costs/unused", reader)).toBe(200);
    expect(await status("/costs", await w.a.key(BUDGETS))).toBe(403);
    expect(await status("/costs?by=colour")).toBe(400);
    expect(await status("/costs?from=never")).toBe(400);
    expect(await status(`/costs?project=prj_${"0".repeat(32)}`)).toBe(404);
    expect(await status(`/assets/med_${"0".repeat(32)}/costs`)).toBe(404);
    const hubot = await w.account({ id: 2, login: "hubot" });
    const other = await hubot.call(
      "/library/costs?by=asset",
      {},
      await hubot.key([...RUNS, "usage"]),
    );
    expect(other.body).toMatchObject({ rows: [], totals: { runs: 0 } });
  });
});

describe("cost alerts", () => {
  const create = async (w: Awaited<ReturnType<typeof setup>>, body: object) =>
    w.call("/library/cost-alerts", send("POST", { name: "Limit", ...body }));

  it("tell crossed, ok and not known apart", async () => {
    const w = await setup();
    await w.make(w.image, ["x.png"], 2);
    for (const body of [
      { metric: "spend_usd", threshold: 2 },
      { metric: "spend_usd", threshold: 5 },
      { metric: "unknown_runs", threshold: 1 },
      { metric: "storage_bytes", threshold: 1 },
    ]) {
      expect((await create(w, body)).status).toBe(201);
    }
    const states = async () =>
      (await w.get("/cost-alerts")).alerts.map((a: Json) => [a.state, a.value]);
    expect((await states()).slice(0, 3)).toEqual([
      ["crossed", 2],
      ["ok", 2],
      ["ok", 0],
    ]);
    await w.make(w.image, ["y.png"], null);
    // Under the limit as far as anybody knows is not the same as under the limit.
    expect(await states()).toMatchObject([
      ["crossed", 2],
      ["not_known", 2],
      ["crossed", 1],
      ["crossed", expect.any(Number)],
    ]);
  });

  it("can be changed and deleted, and refuse what they cannot measure", async () => {
    const w = await setup();
    const { body: alert } = await create(w, { metric: "spend_usd", threshold: 3 });
    const path = `/library/cost-alerts/${alert.id}`;
    const changed = await w.call(path, send("PATCH", { threshold: 9, days: 7 }));
    expect(changed.body).toMatchObject({
      name: "Limit",
      metric: "spend_usd",
      threshold: 9,
      days: 7,
    });
    for (const bad of [
      { metric: "mood", threshold: 1 },
      { metric: "spend_usd", threshold: 0 },
      { metric: "spend_usd" },
    ]) {
      expect((await create(w, bad)).status).toBe(400);
    }
    const nowhere = { metric: "spend_usd", threshold: 1, project_id: `prj_${"0".repeat(32)}` };
    expect((await create(w, nowhere)).body.error.code).toBe("project_not_found");
    expect((await w.call(path, { method: "DELETE" })).status).toBe(200);
    expect((await w.call(path, { method: "DELETE" })).body.error.code).toBe("alert_not_found");
  });
});

describe("unused files", () => {
  const DAY = 86_400_000;

  it("are only those whose whole time was watched without a use", async () => {
    const w = await setup();
    const old = { storedAt: Date.now() - DAY };
    const [idle, opened, source] = [
      w.add("idle.png", { ...old, bytes: 900 }),
      w.add("opened.png", old),
      w.add("source.png", old),
    ];
    const counts = async (query = "") => {
      const { unused, in_use, not_known, files } = await w.get(`/costs/unused${query}`);
      return { unused: unused.files, in_use, not_known, files: files.map((f: Json) => f.id) };
    };
    // Nothing was watched long enough yet, so nothing may be called unused.
    expect(await counts()).toMatchObject({ unused: 0, not_known: { too_new: 3 } });
    w.clock.advance(40 * DAY);
    const library = w.core(w.a.userId).api;
    const look = (days: number) =>
      library.costUnused(
        days,
        { bindingId: w.bindingId, public: false },
        { projectId: null, limit: 9 },
      );
    library.markUsed(opened as string);
    library.recordRun({
      id: "cli_1",
      command: "ffmpeg",
      request: null,
      inputs: [{ input: "in", file: { assetId: source as string, version: 1 } }],
    });
    expect(look(30)).toMatchObject({ unused: { files: 1, bytes: 900 }, inUse: 2 });
    expect(look(30).files).toMatchObject([{ assetId: idle, lastUsedAt: null }]);
    expect(look(60)).toMatchObject({ unused: { files: 0 }, notKnown: { too_new: 1 } });
    // Files anybody can open from the web leave no trace here.
    expect(
      library.costUnused(
        30,
        { bindingId: w.bindingId, public: true },
        { projectId: null, limit: 9 },
      ),
    ).toMatchObject({ unused: { files: 0 }, notKnown: { public: 1 } });
    expect(library.costUnused(30, null, { projectId: null, limit: 9 })).toMatchObject({
      unused: { files: 0 },
      notKnown: { disconnected: 1 },
    });
    // A working public link is a use, whoever opens it.
    const link = library.createShare({
      tokenHash: "a".repeat(64),
      target: { assetId: idle as string, version: 1 },
      title: "Idle",
      pinned: true,
      password: null,
      lifetime: null,
    });
    expect(look(30)).toMatchObject({ unused: { files: 0 }, inUse: 3 });
    if (!("share" in link)) throw new Error("no link was made");
    library.revokeShare(link.share.id);
    expect(look(30)).toMatchObject({ unused: { files: 1 }, inUse: 2 });
  });
});
