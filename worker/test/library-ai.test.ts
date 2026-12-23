/** Descriptions and tags by an AI model: what is sent, what it may cost, and what stays with the owner. */

import { describe, expect, it } from "vitest";
import type { AiStartRequest } from "../src/library/ai-types.js";
import { OWNER, type Sent, aiSetup, answer } from "./ai-setup.js";

const ALL = { max_usd: 1 };
const code = (of: string) => expect.objectContaining({ code: of });

describe("off by default", () => {
  it("sends nothing while files are added, found, edited and previewed", async () => {
    const { core, ai, add, sent, settle, clock, runs } = await aiSetup();
    const id = add("fox.png");
    core.api.editAssets([id], { addTags: ["mine"] });
    core.api.list({ query: "fox" });
    expect(await ai.preview()).toMatchObject({ files: 1, can_start: false, blocked_by: ["off"] });
    await expect(ai.start(ALL, "rest")).rejects.toEqual(code("ai_off"));
    for (let day = 0; day < 40; day++) {
      clock.advance(86_400_000);
      await settle();
    }
    expect(sent).toEqual([]);
    expect(runs()).toEqual([]);
    expect(core.api.aiJobs()).toEqual([]);
    expect((await ai.status()).settings).toMatchObject({ enabled: false, content: ["details"] });
  });

  it("still sends nothing when it is turned on, until a job is started", async () => {
    const { add, allow, sent, settle } = await aiSetup();
    add("fox.png");
    allow();
    await settle();
    expect(sent).toEqual([]);
  });
});

describe("preview", () => {
  it("shows exactly what is sent and the most it can cost", async () => {
    const { ai, core, add, allow, sent, settle } = await aiSetup();
    const id = add("fox.png");
    add("notes.txt");
    core.api.editAssets([id], { addTags: ["winter"] });
    allow();
    const preview = await ai.preview({ ids: [id] });
    expect(preview).toMatchObject({
      sends_to: "generativelanguage.googleapis.com",
      files: 1,
      images: 1,
      can_start: true,
      sample: { id, image: true },
      estimate: { rate: { source: "https://ai.google.dev/gemini-api/docs/pricing" } },
    });
    expect(preview.sample?.text).toContain("tags by the owner: winter");
    const { expected_usd: expected, highest_usd: highest } = preview.estimate;
    expect(expected).toBeGreaterThan(0);
    expect(highest).toBeGreaterThan(expected as number);
    expect(sent).toEqual([]);

    await ai.start({ ids: [id], max_usd: highest }, "rest");
    await settle();
    expect(sent).toHaveLength(1);
    const [{ inlineData }, { text }] = (sent[0] as Sent).body.contents[0].parts;
    expect(text).toBe(preview.sample?.text);
    expect(atob(inlineData.data)).toBe("bytes of fox.png");
    expect(sent[0]?.headers["x-goog-api-key"]).toBe("gemini-test-value-1");
  });

  it("sends only the kinds of content the owner chose", async () => {
    const { ai, add, allow, sent, settle, core } = await aiSetup();
    const id = add("secret-name.png", { runId: "run-1" });
    core.api.recordRun({
      id: "run-1",
      command: "gemini image",
      request: { args: [], options: { prompt: "a tiger" }, applied: {}, redacted: [], cli: null },
      inputs: [],
    });
    allow({ content: ["prompt"] });
    await ai.start({ ids: [id], ...ALL }, "rest");
    await settle();
    const body = JSON.stringify(sent[0]?.body);
    expect(body).toContain("a tiger");
    expect(body).not.toContain("secret-name");
    expect(body).not.toContain("inlineData");
  });

  it("never sends the files of a project the owner left out", async () => {
    const { ai, add, allow, core, sent, settle } = await aiSetup();
    const project = core.api.createProject("Client");
    if ("problem" in project) throw new Error(project.problem);
    const id = add("a.png");
    core.api.editAssets([id], { projectId: project.project.id });
    allow({ excludedProjects: [project.project.id] });
    expect(await ai.preview()).toMatchObject({ files: 0, skipped: { excluded: 1 } });

    // Left out while the job was waiting already.
    allow({ excludedProjects: [] });
    const job = await ai.start(ALL, "rest");
    allow({ excludedProjects: [project.project.id] });
    await settle();
    expect(sent).toEqual([]);
    expect(await ai.job(job.id)).toMatchObject({
      state: "done",
      items: [{ state: "skipped", error: "excluded" }],
    });
  });
});

describe("what comes back", () => {
  it("keeps the words of people and says who wrote what", async () => {
    const { ai, add, allow, core, settle, state } = await aiSetup();
    const id = add("fox.png");
    core.api.editAssets([id], { tags: ["winter", "fox"] });
    allow();
    state.respond = async () => answer("A fox.", ["Fox", "#Snow", "a,b", "animal"]);
    await ai.start(ALL, "rest");
    await settle();
    const asset = core.api.get(id);
    expect(asset).toMatchObject({
      tags: ["animal", "fox", "snow", "winter"],
      aiTags: ["animal", "snow"],
      description: { text: "A fox.", source: "ai", model: "gemini-3.5-flash-lite", version: 1 },
    });
    expect(core.api.list({ query: "animal" })?.assets).toHaveLength(1);

    // The owner takes one away, takes one over and writes a description.
    core.api.editAssets([id], {
      removeTags: ["animal"],
      addTags: ["snow"],
      description: "My fox",
    });
    state.respond = async () => answer("Something else.", ["animal", "red"]);
    await ai.start({ ...ALL, again: true }, "rest");
    await settle();
    expect(core.api.get(id)).toMatchObject({
      tags: ["fox", "red", "snow", "winter"],
      aiTags: ["red"],
      description: { text: "My fox", source: "user" },
    });

    // Everything a model wrote can be taken back; the rest stays.
    expect(await ai.clear()).toEqual({ files: 1 });
    expect(core.api.get(id)).toMatchObject({
      tags: ["fox", "snow", "winter"],
      aiTags: [],
      description: { text: "My fox" },
    });
  });

  it("charges for an answer it cannot use, and does not keep it", async () => {
    const { ai, add, allow, core, settle, state, runs } = await aiSetup();
    const id = add("fox.png");
    allow();
    state.respond = async () => {
      const reply = (await answer().json()) as { candidates: unknown };
      return Response.json({ ...reply, candidates: [{ content: { parts: [{ text: "no" }] } }] });
    };
    const job = await ai.start(ALL, "rest");
    await settle();
    expect(core.api.get(id)?.description).toBeNull();
    expect((await ai.job(job.id)).counts.failed).toBe(1);
    expect(runs()[0]).toMatchObject({ charge_state: "charged" });
  });
});

describe("budget", () => {
  it.each([
    ["no token counts", undefined],
    ["no count of the answer", { promptTokenCount: 1000 }],
  ])("counts the most an answer can have cost when it has %s", async (_name, usageMetadata) => {
    const { ai, add, allow, settle, state, runs, held } = await aiSetup();
    add("a.png");
    allow();
    const { highest_usd: highest } = (await ai.preview()).estimate;
    state.respond = async () =>
      Response.json({ ...((await answer().json()) as object), usageMetadata });
    const { id } = await ai.start(ALL, "rest");
    await settle();
    expect((await ai.job(id)).counts.done).toBe(1);
    expect(runs()).toMatchObject([{ charge_state: "charged" }]);
    expect(runs()[0]?.estimated_cost_usd).toBeCloseTo(highest as number, 5);
    expect(held()).toEqual([]);
    expect((await ai.status()).month.committed_usd).toBeCloseTo(highest as number, 5);
  });

  it("never lets concurrent jobs pass the monthly budget together", async () => {
    const { ai, add, allow, core, sent, settle, state, runs, held } = await aiSetup();
    const ids = Array.from({ length: 12 }, (_, i) => add(`f${i}.png`));
    allow();
    const { highest_usd: each } = (await ai.preview({ ids: ids.slice(0, 1) })).estimate;
    const budget = (each as number) * 4.5;
    allow({ monthlyBudgetUsd: budget });
    let most = 0;
    state.respond = async () => {
      most = Math.max(
        most,
        held().reduce((sum, { amount_usd }) => sum + amount_usd, 0),
      );
      await new Promise((done) => setTimeout(done, 5));
      // Each answer costs as much as was held for it.
      return Response.json({
        ...((await answer().json()) as object),
        usageMetadata: {
          promptTokenCount: 0,
          candidatesTokenCount: ((each as number) * 1e6) / 2.5,
        },
      });
    };
    // Each job alone fits; together they do not.
    for (let i = 0; i < 12; i += 3) {
      await ai.start({ ids: ids.slice(i, i + 3), max_usd: budget }, "rest");
    }
    await settle();
    expect(sent).toHaveLength(4);
    expect(most).toBeLessThanOrEqual(budget);
    const spent = runs().reduce((sum, run) => sum + (run.estimated_cost_usd ?? 0), 0);
    expect(spent).toBeGreaterThan(budget / 2);
    expect(spent).toBeLessThanOrEqual(budget);
    const jobs = core.api.aiJobs();
    expect(jobs.filter(({ reason }) => reason === "budget")).toHaveLength(3);
    // Nothing more goes until somebody decides.
    await settle();
    expect(sent).toHaveLength(4);
    allow({ monthlyBudgetUsd: 10 });
    for (const { id, state: now } of jobs) if (now === "paused") await ai.control(id, "resume");
    state.respond = async () => answer();
    await settle();
    expect(sent).toHaveLength(12);
  });

  it("holds a job to what its starter agreed to", async () => {
    const { ai, add, allow } = await aiSetup();
    add("a.png");
    add("b.png");
    allow();
    const { highest_usd } = (await ai.preview()).estimate;
    await expect(ai.start({}, "rest")).rejects.toEqual(code("bad_request"));
    await expect(ai.start({ max_usd: (highest_usd as number) / 2 }, "rest")).rejects.toEqual(
      code("ai_over_limit"),
    );
    allow({ monthlyBudgetUsd: (highest_usd as number) / 2 });
    await expect(ai.start(ALL, "rest")).rejects.toEqual(code("ai_over_limit"));
  });

  it("keeps the account's own budgets as well", async () => {
    const { ai, add, allow, sent, settle, ledger } = await aiSetup();
    add("a.png");
    allow();
    ledger.createBudget(
      {
        name: "Gemini",
        scope: "provider",
        scopeValue: "gemini",
        period: "day",
        limitUsd: 0.01,
        mode: "block",
      },
      "test",
    );
    ledger.begin({
      jobId: "other",
      source: "rest",
      command: "gemini image",
      provider: "gemini",
      startedAt: Date.UTC(2026, 11, 23, 11),
      price: { free: false, expectedUsd: 0.01, holdUsd: 0.01, upperBound: "proven" },
    });
    const job = await ai.start(ALL, "rest");
    await settle();
    expect(sent).toEqual([]);
    expect(await ai.job(job.id)).toMatchObject({
      state: "paused",
      reason: "budget",
      detail: expect.stringContaining('Budget "Gemini" would be exceeded'),
    });
  });

  it("sends nothing to a model without a known price, or once its price is too old", async () => {
    const { ai, add, allow, sent, settle, clock } = await aiSetup();
    add("a.png");
    allow({ model: "gemini-9-unheard-of" });
    expect(await ai.preview()).toMatchObject({
      estimate: { expected_usd: null, highest_usd: null },
      blocked_by: ["price_unknown"],
    });
    await expect(ai.start(ALL, "rest")).rejects.toEqual(code("ai_price_unknown"));

    allow({ model: "gemini-3.5-flash-lite" });
    const job = await ai.start(ALL, "rest");
    clock.advance(200 * 86_400_000);
    await settle();
    expect(sent).toEqual([]);
    expect(await ai.job(job.id)).toMatchObject({ state: "paused", reason: "unknown_price" });
  });

  it("sends nothing without a ledger, a key or an allowed account", async () => {
    const { ai, add, allow, sent, settle, state } = await aiSetup();
    add("a.png");
    allow();
    const { id } = await ai.start(ALL, "rest");
    const reasons: unknown[] = [];
    for (const change of [
      { ledger: false },
      { ledger: true, blocked: true },
      { blocked: false, keys: {} },
    ]) {
      Object.assign(state, change);
      await settle();
      reasons.push((await ai.job(id)).reason);
      await ai.control(id, "resume");
    }
    expect(reasons).toEqual(["no_ledger", "account_blocked", "no_key"]);
    expect(sent).toEqual([]);
  });
});

describe("jobs", () => {
  const five = async () => {
    const w = await aiSetup();
    for (let i = 0; i < 5; i++) w.add(`f${i}.png`);
    w.allow();
    return w;
  };

  it("does a version once for each model, whoever asks again", async () => {
    const { ai, add, allow, sent, settle, core, binding, runs, clock } = await aiSetup();
    const id = add("a.png");
    allow();
    await ai.start(ALL, "rest");
    await expect(ai.start(ALL, "mcp")).rejects.toEqual(code("ai_nothing_to_do"));
    await settle();
    await expect(ai.start(ALL, "mcp")).rejects.toEqual(code("ai_nothing_to_do"));
    // An alarm that runs again finds nothing to do, and the ledger is told once.
    await core.reconcile();
    await settle();
    expect(sent).toHaveLength(1);
    expect(runs()).toHaveLength(1);

    core.index.record(
      {
        bindingId: binding.id,
        key: "multix/x/new.png",
        name: "a.png",
        source: "uploaded",
        bytes: 3,
        mime: "text/plain",
        storedAt: clock.now(),
      },
      id,
    );
    await ai.start(ALL, "rest");
    allow({ model: "gemini-3.1-flash-lite" });
    await ai.start(ALL, "rest");
    await settle();
    expect(sent.map(({ url }) => url.split("/").at(-1))).toEqual([
      "gemini-3.5-flash-lite:generateContent",
      "gemini-3.1-flash-lite:generateContent",
    ]);
  });

  it("pauses, goes on, and gives up what was not sent", async () => {
    const { ai, sent, settle } = await five();
    const { id } = await ai.start(ALL, "rest");
    await ai.control(id, "pause");
    await settle();
    expect(sent).toEqual([]);
    await ai.control(id, "resume");
    await settle();
    expect(sent).toHaveLength(5);
    await expect(ai.control(id, "cancel")).rejects.toEqual(code("ai_job_finished"));
    const second = await ai.start({ ...ALL, again: true }, "rest");
    const ended = await ai.control(second.id, "cancel");
    expect(ended).toMatchObject({ state: "canceled", counts: { canceled: 5, queued: 0 } });
    await settle();
    expect(sent).toHaveLength(5);
  });

  it("stops at once when the owner turns it off, and holds nothing for what was not sent", async () => {
    const { ai, sent, settle, state, core, allow, held } = await five();
    const { id } = await ai.start(ALL, "rest");
    state.respond = async () => {
      if (sent.length === 1) core.api.saveAiSettings({ ...core.api.aiSettings(), enabled: false });
      return answer();
    };
    await settle();
    // Up to four leave together; the fifth never does.
    expect(sent.length).toBeLessThanOrEqual(4);
    expect(await ai.job(id)).toMatchObject({ state: "canceled", reason: "turned_off" });
    expect(held()).toEqual([]);
    allow();
    await settle();
    expect(sent.length).toBeLessThanOrEqual(4);
  });

  it.each([
    ["the job is canceled", 429],
    ["the job is canceled", 403],
    ["AI is turned off", 429],
    ["AI is turned off", 403],
  ])("does not keep a file waiting when %s and the answer is %i", async (how, status) => {
    const { ai, add, allow, settle, state, sent } = await aiSetup();
    const id = add("a.png");
    allow();
    const job = await ai.start(ALL, "rest");
    state.respond = async () => {
      if (how === "AI is turned off") await ai.updateSettings({ enabled: false });
      else await ai.control(job.id, "cancel");
      return new Response("no", { status });
    };
    await settle();
    expect(await ai.job(job.id)).toMatchObject({
      state: "canceled",
      counts: { queued: 0, canceled: 1 },
    });
    allow();
    state.respond = async () => answer();
    expect(await ai.preview({ ids: [id] })).toMatchObject({ files: 1 });
    const again = await ai.start({ ids: [id], ...ALL }, "rest");
    await settle();
    expect(sent).toHaveLength(2);
    expect((await ai.job(again.id)).counts.done).toBe(1);
  });

  it("is not held up by a waiting file of a job that ended", async () => {
    const { ai, core, add, allow } = await aiSetup();
    add("a.png");
    allow();
    const job = await ai.start(ALL, "rest");
    await ai.control(job.id, "cancel");
    core.index.sql.exec("UPDATE ai_items SET state = 'queued' WHERE job_id = ?", job.id);
    expect(await ai.preview()).toMatchObject({ files: 1 });
  });

  it("takes up the files the owner canceled, and not those a setting canceled", async () => {
    const { ai, sent, settle, state, allow } = await five();
    const { id } = await ai.start(ALL, "rest");
    state.respond = async () => {
      if (sent.length === 1) await ai.control(id, "cancel");
      return new Response("no", { status: 400 });
    };
    await settle();
    const { failed, canceled } = (await ai.job(id)).counts;
    expect(canceled).toBeGreaterThan(0);
    expect(failed + canceled).toBe(5);
    state.respond = async () => answer();
    await ai.control(id, "retry");
    await settle();
    expect(await ai.job(id)).toMatchObject({ state: "done", counts: { done: 5 } });

    const off = await ai.start({ ...ALL, again: true }, "rest");
    await ai.updateSettings({ enabled: false });
    allow();
    await expect(ai.control(off.id, "retry")).rejects.toEqual(code("ai_nothing_to_do"));
  });

  it.each([
    ["failed", "is queued in"],
    ["failed", "was done by"],
    ["was canceled", "is queued in"],
    ["was canceled", "was done by"],
  ])("does not pay again for a file that %s and %s another job", async (how, where) => {
    const { ai, add, allow, settle, state, sent, core } = await aiSetup();
    add("a.png");
    allow();
    const old = await ai.start(ALL, "rest");
    if (how === "failed") {
      state.respond = async () => new Response("no", { status: 400 });
      await settle();
      state.respond = async () => answer();
    } else {
      await ai.control(old.id, "cancel");
    }
    expect((await ai.job(old.id)).retryable).toBe(1);
    const before = sent.length;
    const next = await ai.start(ALL, "rest");
    if (where === "was done by") await settle();
    expect((await ai.job(old.id)).retryable).toBe(0);
    await expect(ai.control(old.id, "retry")).rejects.toEqual(code("ai_nothing_to_do"));
    await settle();
    expect(sent).toHaveLength(before + 1);
    expect((await ai.job(next.id)).counts.done).toBe(1);
    // Another version, model or an ended job is no reason to leave it out.
    core.index.sql.exec("UPDATE ai_items SET version = 9 WHERE job_id = ?", next.id);
    expect((await ai.job(old.id)).retryable).toBe(1);
  });

  it("does not pay again for a file that an older job has done since", async () => {
    const { ai, add, allow, settle, state, clock, sent } = await aiSetup();
    add("a.png");
    allow();
    state.respond = async () => new Response("no", { status: 400 });
    const first = await ai.start(ALL, "rest");
    await settle();
    clock.advance(1000);
    const second = await ai.start(ALL, "rest");
    await settle();
    clock.advance(1000);
    state.respond = async () => answer();
    await ai.control(first.id, "retry");
    await settle();
    await expect(ai.control(second.id, "retry")).rejects.toEqual(code("ai_nothing_to_do"));
    expect(sent).toHaveLength(3);
    // Asked for on purpose: what was done before that job does not count.
    clock.advance(1000);
    const third = await ai.start({ ...ALL, again: true }, "rest");
    await ai.control(third.id, "cancel");
    await ai.control(third.id, "retry");
    await settle();
    expect(sent).toHaveLength(4);
  });

  it("is done when it was paused during its last request", async () => {
    const { ai, add, allow, settle, state } = await aiSetup();
    add("a.png");
    allow();
    const { id } = await ai.start(ALL, "rest");
    state.respond = async () => {
      await ai.control(id, "pause");
      return answer();
    };
    await settle();
    expect(await ai.job(id)).toMatchObject({ state: "done", reason: null, counts: { done: 1 } });
  });

  it("keeps both of two settings that change at once", async () => {
    const { ai, allow, core } = await aiSetup();
    for (const changes of [
      [{ enabled: false }, { language: "vi" }],
      [{ language: "vi" }, { enabled: false }],
    ]) {
      allow({ language: "en" });
      await Promise.all(changes.map((change) => ai.updateSettings(change)));
      expect(core.api.aiSettings()).toMatchObject({ enabled: false, language: "vi" });
    }
    await ai.updateSettings({ provider: "openai" });
    expect(core.api.aiSettings()).toMatchObject({ provider: "openai", model: "gpt-6-luna" });
  });

  it("ends a job that sends more than is allowed now", async () => {
    const { ai, sent, settle, allow } = await five();
    const { id } = await ai.start(ALL, "rest");
    allow({ content: ["details"] });
    await settle();
    expect(sent).toEqual([]);
    expect(await ai.job(id)).toMatchObject({ state: "canceled", reason: "settings_changed" });
    await expect(ai.control(id, "retry")).rejects.toEqual(code("ai_off"));
  });

  it("does not send again by itself when no answer came, and keeps its hold", async () => {
    const { ai, add, allow, sent, settle, state, runs, held, clock } = await aiSetup();
    add("a.png");
    allow();
    state.respond = async () => {
      throw new TypeError("fetch failed");
    };
    const { id } = await ai.start(ALL, "rest");
    await settle();
    clock.advance(30 * 86_400_000);
    await settle();
    expect(sent).toHaveLength(1);
    expect(await ai.job(id)).toMatchObject({ state: "done", counts: { uncertain: 1 } });
    expect(runs()).toMatchObject([{ status: "failed", charge_state: "uncertain" }]);
    expect(held()).toHaveLength(1);
    expect((await ai.preview()).skipped).toEqual({ uncertain: 1 });

    state.respond = async () => answer();
    await ai.control(id, "retry");
    await settle();
    expect(await ai.job(id)).toMatchObject({ counts: { done: 1, uncertain: 0 } });
    expect(runs().map((run) => run.charge_state)).toEqual(["uncertain", "charged"]);
  });

  it("treats a request that was cut off by a restart as maybe charged", async () => {
    const { ai, add, allow, sent, state, runs, databases, open, settle } = await aiSetup();
    add("a.png");
    allow();
    const { id } = await ai.start(ALL, "rest");
    let hang: () => void = () => {};
    const left = new Promise<void>((resolve) => {
      hang = resolve;
    });
    state.respond = () => {
      hang();
      return new Promise(() => {});
    };
    void open(OWNER, databases[0]).reconcile();
    await left;
    // The process is gone; another one opens the same database.
    open(OWNER, databases[0]);
    await settle();
    expect(sent).toHaveLength(1);
    expect(runs()).toMatchObject([{ charge_state: "uncertain" }]);
    expect((await ai.job(id)).counts).toMatchObject({ uncertain: 1, sending: 0 });
  });

  it("settles later when the ledger does not answer, without sending or charging twice", async () => {
    const { ai, add, allow, sent, settle, ledger, runs, clock } = await aiSetup();
    add("a.png");
    allow();
    const real = ledger.settle.bind(ledger);
    let calls = 0;
    ledger.settle = (input) => {
      calls++;
      if (calls === 1) throw new Error("not reachable");
      const event = real(input);
      // The first success was not heard either.
      if (calls === 2) throw new Error("connection lost");
      return event;
    };
    await ai.start(ALL, "rest");
    for (let i = 0; i < 5; i++) {
      await settle();
      clock.advance(60_000);
    }
    expect(calls).toBe(3);
    expect(sent).toHaveLength(1);
    expect(runs()).toHaveLength(1);
    expect(runs()[0]?.estimated_cost_usd).toBeCloseTo((1000 * 0.3 + 100 * 2.5) / 1e6, 9);
  });

  it("waits when the provider is busy and stops for a key it refuses", async () => {
    const { ai, add, allow, sent, settle, state, clock, held, runs } = await aiSetup();
    add("a.png");
    allow();
    state.respond = async () =>
      new Response("slow down", { status: 429, headers: { "retry-after": "30" } });
    const { id } = await ai.start(ALL, "rest");
    await settle();
    expect(sent).toHaveLength(1);
    expect(held()).toEqual([]);
    state.respond = async () => new Response("bad key", { status: 403 });
    clock.advance(30_000);
    await settle();
    expect(sent).toHaveLength(2);
    expect(await ai.job(id)).toMatchObject({ state: "paused", reason: "key_refused" });
    expect(runs().map((run) => run.charge_state)).toEqual(["no_charge", "no_charge"]);
  });

  it("knows only files and jobs of its own account", async () => {
    const { ai, add, allow, core } = await aiSetup();
    add("a.png");
    allow();
    await ai.start(ALL, "rest");
    const request: AiStartRequest = { work: "describe", again: false, maxUsd: 1, source: "rest" };
    expect(core.api.startAi({ ...request, ids: [`med_${"0".repeat(32)}`] })).toEqual({
      problem: "nothing_to_do",
    });
    await expect(ai.job(`ai_${"0".repeat(32)}`)).rejects.toEqual(code("ai_job_not_found"));
  });
});
