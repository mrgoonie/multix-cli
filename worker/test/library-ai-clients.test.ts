/** AI descriptions through every client: the same rules, answers and error codes. */

import { afterEach, describe, expect, it } from "vitest";
import { run as cliRun } from "../../src/agent/run-state.js";
import { aiClients } from "./ai-clients-setup.js";
import { READ } from "./library-rest.js";
import { hiddenField } from "./oauth-harness.js";

const originalFetch = globalThis.fetch;
const env = { ...process.env };
const ON = { enabled: true, content: ["details"], monthly_budget_usd: 0.5 };

afterEach(() => {
  process.env = { ...env };
  process.exitCode = undefined;
  globalThis.fetch = originalFetch;
  cliRun.json = false;
});

describe("API keys", () => {
  it("only read and preview unless they were made for this", async () => {
    const w = await aiClients();
    const id = w.add("fox.png");
    await w.rest("PATCH", "/library/ai", ON);
    const reader = await w.a.key(READ);
    const legacy = await w.a.key(["account", "jobs", "skills", "workflows"]);
    const writer = await w.a.key(["library:read", "library:write", "usage", "jobs"]);
    const starter = await w.a.key(["library:read", "library:ai"]);
    const start = { ids: [id], max_usd: 0.1 };
    const status = async (method: string, path: string, body: object | undefined, as: string) =>
      (await w.rest(method, path, body, as)).status;

    expect(await status("GET", "/library/ai", undefined, legacy)).toBe(403);
    expect(await status("GET", "/library/ai", undefined, reader)).toBe(200);
    expect(await status("POST", "/library/ai/preview", { ids: [id] }, reader)).toBe(200);
    for (const key of [legacy, reader, writer]) {
      expect(await status("POST", "/library/ai/jobs", start, key)).toBe(403);
      expect(await status("PATCH", "/library/ai", ON, key)).toBe(403);
      expect(await status("DELETE", "/library/ai/results", undefined, key)).toBe(403);
    }
    // A key that may spend within the budget cannot raise the budget.
    const refused = await w.rest("PATCH", "/library/ai", { monthly_budget_usd: 9 }, starter);
    expect(refused).toMatchObject({ status: 403, body: { error: { code: "insufficient_scope" } } });
    await w.settle();
    expect(w.sent).toEqual([]);
    expect(await status("POST", "/library/ai/jobs", start, starter)).toBe(202);
    await w.settle();
    expect(w.sent).toHaveLength(1);
  });
});

describe("clients", () => {
  it("say the same about settings, a preview, a job and the file", async () => {
    const w = await aiClients();
    const id = w.add("fox.png");
    expect(await w.mcp({ action: "status" })).toMatchObject({ settings: { enabled: false } });
    expect(await w.mcp({ action: "start", ids: [id], max_usd: 0.1 })).toMatchObject({
      error: { code: "ai_off" },
    });
    expect(await w.cli("ai", "start", id, "--max-usd", "0.1")).toBe("ai_off");
    expect(await w.cliText("ai")).toContain("AI descriptions are off. Nothing is sent.");

    const args = ["--on", "--content", "details,image", "--monthly-budget", "0.5"];
    expect(await w.cli("ai", "settings", ...args)).toMatchObject({
      enabled: true,
      content: ["details", "image"],
      monthly_budget_usd: 0.5,
    });
    const status = (await w.rest("GET", "/library/ai")).body;
    expect(status).toMatchObject({ key_saved: true, month: { remaining_usd: 0.5 } });
    expect(await w.mcp({ action: "status" })).toEqual(status);
    expect(await w.cli("ai")).toEqual(status);

    const preview = (await w.rest("POST", "/library/ai/preview", { kind: "image" })).body;
    expect(preview).toMatchObject({ files: 1, images: 1, can_start: true, blocked_by: [] });
    expect(await w.mcp({ action: "preview", kind: "image" })).toEqual(preview);
    expect(await w.cli("ai", "preview", "--kind", "image")).toEqual(preview);
    expect(w.sent).toEqual([]);

    expect(await w.cli("ai", "start", id)).toBe("USAGE");
    expect(await w.mcp({ action: "start", ids: [id] })).toMatchObject({
      error: { code: "bad_request" },
    });
    expect(await w.mcp({ action: "start", ids: [id], max_usd: 0.000001 })).toMatchObject({
      error: { code: "ai_over_limit" },
    });
    const max_usd = preview.estimate.highest_usd;
    const job = await w.mcp({ action: "start", ids: [id], max_usd });
    await w.settle();
    expect(w.sent).toHaveLength(1);
    const done = (await w.rest("GET", `/library/ai/jobs/${job.id}`)).body;
    expect(done).toMatchObject({ state: "done", counts: { done: 1 }, items: [] });
    expect(await w.mcp({ action: "job", id: job.id })).toEqual(done);
    expect(await w.cli("ai", "job", job.id)).toEqual(done);

    const file = (await w.rest("GET", `/library/assets/${id}`)).body;
    expect(file).toMatchObject({
      ai_tags: ["fox", "snow"],
      description: { text: "A red fox in the snow.", source: "ai" },
    });
    expect(await w.mcp({ action: "get", id }, "multix_library")).toEqual(file);
    expect((await w.rest("GET", "/library/assets?q=snow")).body.assets).toHaveLength(1);
    // Asking again finds nothing to pay for.
    expect(await w.cli("ai", "start", id, "--max-usd", "1")).toBe("ai_nothing_to_do");
    expect(await w.cli("ai", "job", `ai_${"0".repeat(32)}`)).toBe("ai_job_not_found");
    expect(w.sent).toHaveLength(1);
  });

  it("pause, go on, cancel and retry", async () => {
    const w = await aiClients();
    await w.rest("PATCH", "/library/ai", ON);
    const files = ["a.png", "b.png"].map((name) => w.add(name));
    const start = async () => (await w.rest("POST", "/library/ai/jobs", { max_usd: 0.2 })).body;
    const job = await start();
    expect(await w.mcp({ action: "pause", id: job.id })).toMatchObject({ state: "paused" });
    await w.settle();
    expect(w.sent).toEqual([]);
    expect(await w.cli("ai", "resume", job.id)).toMatchObject({ state: "running" });
    w.provider.respond = async () => new Response("no", { status: 400 });
    await w.settle();
    const failed = (await w.rest("GET", `/library/ai/jobs/${job.id}`)).body;
    expect(failed.items.map((item: { id: string }) => item.id).sort()).toEqual([...files].sort());
    expect(await w.cliText("ai", "job", job.id)).toContain("2 failed");
    const again = await w.rest("POST", `/library/ai/jobs/${job.id}/retry`);
    expect(again.body).toMatchObject({ state: "running", counts: { queued: 2 } });
    expect(await w.cli("ai", "cancel", job.id)).toMatchObject({ state: "canceled" });
    expect((await w.rest("POST", `/library/ai/jobs/${job.id}/pause`)).body).toMatchObject({
      error: { code: "ai_job_finished" },
    });
    await w.settle();
    expect(w.sent).toHaveLength(2);
  });

  it("edit a description, and take back only what a model wrote", async () => {
    const w = await aiClients();
    await w.rest("PATCH", "/library/ai", ON);
    const [mine, other] = [w.add("mine.png"), w.add("other.png")];
    await w.cli("edit", mine, "--description", "My own words", "--add-tags", "keep");
    await w.rest("POST", "/library/ai/jobs", { max_usd: 0.2 });
    await w.settle();
    // My description is not sent for another one, and stays.
    expect(w.sent).toHaveLength(1);
    await w.mcp(
      { action: "edit", ids: [other], changes: { add_tags: ["fox"] } },
      "multix_library_organize",
    );
    expect(await w.cli("ai", "clear")).toEqual({ files: 1 });
    expect((await w.rest("GET", `/library/assets/${mine}`)).body).toMatchObject({
      description: { text: "My own words", source: "user" },
      tags: ["keep"],
    });
    expect((await w.rest("GET", `/library/assets/${other}`)).body).toMatchObject({
      description: null,
      tags: ["fox"],
      ai_tags: [],
    });
  });

  it("count what it cost as enrichment of the file, once", async () => {
    const w = await aiClients();
    await w.rest("PATCH", "/library/ai", ON);
    const id = w.add("fox.png");
    await w.rest("POST", "/library/ai/jobs", { max_usd: 0.2 });
    await w.settle();
    const report = (await w.rest("GET", "/library/costs?by=asset")).body;
    const [work] = report.work;
    expect(work).toMatchObject({ work: "enrichment", runs: 1, status: "estimated" });
    expect(work.known_usd).toBeGreaterThan(0);
    expect(report.rows).toMatchObject([{ key: id, known_usd: work.known_usd }]);
    expect(report.totals.known_usd).toBe(work.known_usd);
    expect((await w.rest("GET", `/library/assets/${id}/costs`)).body).toMatchObject({
      enrichment: { known_usd: work.known_usd, runs: 1 },
      total: { runs: 0 },
    });
    expect((await w.rest("GET", "/library/ai")).body.month.committed_usd).toBeCloseTo(
      work.known_usd,
      8,
    );
  });
});

describe("dashboard", () => {
  it("offers to try a job again only while it has files that are not taken over", async () => {
    const w = await aiClients();
    w.add("fox.png");
    await w.rest("PATCH", "/library/ai", ON);
    const start = async () =>
      (await w.rest("POST", "/library/ai/jobs", { max_usd: 0.1 })).body.id as string;
    const page = async () => (await w.a.browser.request("/dashboard/library/ai")).text();
    const old = await start();
    expect((await w.rest("POST", `/library/ai/jobs/${old}/cancel`)).body.retryable).toBe(1);
    expect(await page()).toContain("Try the rest again");
    await start();
    expect(await page()).not.toContain("Try the rest again");
  });

  it("turns it on, previews, starts, controls and clears without script", async () => {
    const w = await aiClients();
    const { browser } = w.a;
    const id = w.add("fox & co.png");
    const PAGE = "/dashboard/library/ai";
    const open = async (path = PAGE) => (await browser.request(path)).text();
    const first = await open();
    expect(first).not.toMatch(/name="enabled" value="true" checked/);
    const csrf = hiddenField(first, "csrf");
    const post = async (fields: [string, string][], path = PAGE) =>
      browser.post(path, [["csrf", csrf], ...fields]);

    const off = await (await post([["ids", id]], `${PAGE}/preview`)).text();
    expect(off).toContain("AI descriptions are off. Turn them on above first.");
    expect(off).not.toContain('value="start"');

    const saved = await post([
      ["intent", "settings"],
      ["enabled", "true"],
      ["model", "gemini/gemini-3.5-flash-lite"],
      ["content", "details"],
      ["language", "vi"],
      ["monthly_budget_usd", "0.25"],
      ["batch_size", "10"],
    ]);
    expect(saved.headers.get("location")).toBe(`${PAGE}?notice=library-saved`);
    expect((await w.rest("GET", "/library/ai")).body.settings).toMatchObject({
      enabled: true,
      content: ["details"],
      language: "vi",
      monthly_budget_usd: 0.25,
    });

    const preview = await (await post([["ids", id]], `${PAGE}/preview`)).text();
    expect(preview).toContain("Only this file: fox &#38; co.png");
    expect(preview).toContain("Files to send to generativelanguage.googleapis.com: 1,");
    expect(w.sent).toEqual([]);
    const max = /name="max_usd" value="([0-9.]+)"/.exec(preview)?.[1] as string;
    const started = await post([
      ["intent", "start"],
      ["ids", id],
      ["max_usd", max],
    ]);
    expect(started.headers.get("location")).toBe(`${PAGE}?notice=ai-started#jobs`);
    const running = await open(`${PAGE}?notice=ai-started`);
    const job = /name="id" value="(ai_[0-9a-f]{32})"/.exec(running)?.[1] as string;
    const control = (action: string) =>
      post([
        ["intent", "control"],
        ["id", job],
        ["action", action],
      ]);
    await control("pause");
    expect(await open()).toContain("You stopped it.");
    await control("resume");
    await w.settle();
    expect(w.sent).toHaveLength(1);
    expect(await open()).toContain("1 done");

    const file = await open(`/dashboard/library?file=${id}`);
    expect(file).toContain("A red fox in the snow.</textarea>");
    expect(file).toContain("Written by gemini-3.5-flash-lite.");
    // Saving the form as it was shown does not make the words mine.
    const form = (description: string): [string, string][] => [
      ["id", id],
      ["name", "fox.png"],
      ["description", description],
      ["tags", "fox, snow"],
    ];
    await post(form("A red fox in the snow."), "/dashboard/library/edit");
    const asset = async () => (await w.rest("GET", `/library/assets/${id}`)).body;
    expect(await asset()).toMatchObject({
      description: { source: "ai" },
      ai_tags: ["fox", "snow"],
    });
    await post(form("My fox"), "/dashboard/library/edit");
    expect(await asset()).toMatchObject({ description: { text: "My fox", source: "user" } });

    const nothing = await post([
      ["intent", "start"],
      ["ids", id],
      ["max_usd", max],
    ]);
    expect(nothing.status).toBe(409);
    expect(await nothing.text()).toContain("There is no file to send");
    expect((await post([["intent", "clear"]])).headers.get("location")).toContain("ai-cleared");
    expect(await asset()).toMatchObject({ ai_tags: [], description: { text: "My fox" } });
    expect(w.sent).toHaveLength(1);
  });

  it("speaks Vietnamese", async () => {
    const w = await aiClients();
    const page = await (await w.a.browser.request("/dashboard/library/ai?lang=vi")).text();
    expect(page).toContain("Cho phép mô tả bằng AI");
    expect(page).not.toContain("Allow AI descriptions");
  });
});
