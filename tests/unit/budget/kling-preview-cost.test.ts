/**
 * Kling 4.5 Preview on fal and Atlas Cloud: verified ids and inputs, rate
 * cards, pre-flight estimates (`fal run` / `atlas run`), --max-cost, Atlas's
 * own quote, and agreement between the catalogue views. fetch is stubbed; no
 * provider is called and nothing is billed.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { preflightCost } from "../../../src/agent/cost-preflight.js";
import { run } from "../../../src/agent/run-state.js";
import { checkBudget, estimateCommand } from "../../../src/budget/command-cost.js";
import {
  KLING_PREVIEW_ENDPOINTS,
  estimateKlingPreviewCost,
  klingPreviewDraftPlan,
} from "../../../src/budget/kling-preview-cost.js";
import { checkModelInput, findModelCapability } from "../../../src/capabilities/model-registry.js";
import { buildOfferings } from "../../../src/catalog/catalog-build.js";
import { catalogQuery } from "../../../src/catalog/catalog-query.js";
import { KLING_PREVIEW_RATE_CARDS, RATE_CARDS } from "../../../src/catalog/rate-cards.js";
import { BudgetError } from "../../../src/core/errors.js";

const AT = new Date("2026-12-27T12:00:00Z");
const FAL_T2V = "kling/v4.5-preview/text-to-video";
const FAL_I2V = "kling/v4.5-preview/image-to-video";
const FAL_REF = "kling/v4.5-preview/reference-to-video";
const FAL_DRAFT = "kling/v4.5-preview/draft-to-video";
const ATLAS_T2V = "kwaivgi/kling-v4.5-preview/text-to-video";
const ATLAS_I2V = "kwaivgi/kling-v4.5-preview/image-to-video";
const ATLAS_DRAFT = "kwaivgi/kling-v4.5-preview/draft-complete";
const IDS = [FAL_T2V, FAL_I2V, FAL_REF, FAL_DRAFT, ATLAS_T2V, ATLAS_I2V, ATLAS_DRAFT];

const fal = (model: string, input?: Record<string, unknown>) =>
  estimateKlingPreviewCost({ command: "fal run", model, ...(input ? { input } : {}), at: AT });
const atlas = (
  model: string,
  input: Record<string, unknown>,
  quote?: Parameters<typeof estimateKlingPreviewCost>[0]["quote"],
) =>
  estimateKlingPreviewCost({
    command: "atlas run",
    model,
    input,
    ...(quote ? { quote } : {}),
    at: AT,
  });

describe("verified Kling 4.5 Preview endpoints", () => {
  it("registers exact ids per provider as previews, with source and date", () => {
    for (const id of IDS) {
      const provider = id.startsWith("kwaivgi/") ? "atlas" : "fal";
      const cap = findModelCapability(id, provider);
      expect(cap, id).toBeDefined();
      expect(cap).toMatchObject({
        preview: true,
        command: `${provider} run`,
        source: { verified_at: provider === "fal" ? "2026-12-27" : "2026-12-16" },
      });
      expect(cap?.source.url).toMatch(/^https:\/\/(fal\.ai|static\.atlascloud\.ai)\//);
    }
    // fal ids are not derived from the v3 naming.
    expect(findModelCapability("fal-ai/kling-video/v4.5-preview/text-to-video")).toBeUndefined();
    expect(KLING_PREVIEW_ENDPOINTS.map((e) => e.model).sort()).toEqual([...IDS].sort());
  });

  it("maps each operation to its task and required inputs", () => {
    expect(findModelCapability(FAL_T2V)?.tasks).toEqual(["video"]);
    expect(findModelCapability(FAL_I2V)?.tasks).toEqual(["image-to-video"]);
    expect(findModelCapability(FAL_DRAFT)?.tasks).toEqual(["video-edit"]);
    const t2v = findModelCapability(FAL_T2V);
    expect(t2v && checkModelInput(t2v, {}).missing).toEqual(["prompt"]);
    const i2v = findModelCapability(ATLAS_I2V, "atlas");
    expect(i2v && checkModelInput(i2v, { prompt: "x" }).missing).toEqual(["image or last_image"]);
    const falI2v = findModelCapability(FAL_I2V);
    expect(falI2v && checkModelInput(falI2v, { prompt: "x" }).missing).toEqual([
      "start_image_url or end_image_url",
    ]);
    expect(falI2v && checkModelInput(falI2v, { end_image_url: "https://x/b.png" }).missing).toEqual(
      [],
    );
    const draft = findModelCapability(ATLAS_DRAFT, "atlas");
    expect(draft && checkModelInput(draft, { resolution: "720p" })).toMatchObject({
      missing: ["draft_id"],
      invalid: [{ field: "resolution" }],
    });
  });
});

describe("fal list prices", () => {
  it("prices a 5 s 480p draft, a direct 1080p run and draft plus completion", () => {
    const draft = fal(FAL_T2V, { prompt: "fox", duration: 5, resolution: "480p" });
    expect(draft).toMatchObject({ status: "estimated", high_usd: 0.33, upper_bound: "proven" });
    expect(draft.units.output_video_seconds).toEqual({ low: 5, expected: 5, high: 5 });
    expect(draft.assumptions.join(" ")).toMatch(
      /separate request billed about \$1\.23 \(\$1\.56 with this draft\).*never submits it/,
    );
    const direct = fal(FAL_I2V, {
      start_image_url: "https://x/a.png",
      duration: 5,
      resolution: "1080p",
    });
    expect(direct).toMatchObject({ high_usd: 1.23, upper_bound: "proven" });
    expect(direct.assumptions.join(" ")).not.toMatch(/Draft Mode/);
    expect(klingPreviewDraftPlan(FAL_T2V, 5, { at: AT })).toEqual({
      seconds: 5,
      draft_usd: 0.33,
      completion_usd: 1.23,
      total_usd: 1.56,
    });
  });

  it("applies the endpoint defaults (10 s, 1080p) and says so", () => {
    const e = fal(FAL_T2V, { prompt: "fox" });
    expect(e.high_usd).toBe(2.46);
    expect(e.assumptions[0]).toMatch(/resolution 1080p and duration 10 s/);
  });

  it("validates duration, resolution and required inputs per endpoint", () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      [FAL_T2V, { duration: 5 }, "missing_input"],
      [FAL_T2V, { prompt: "x", duration: 2 }, "unsupported"],
      [FAL_T2V, { prompt: "x", duration: 46 }, "unsupported"],
      [FAL_T2V, { prompt: "x", duration: "5" }, "unsupported"],
      [FAL_T2V, { prompt: "x", duration: 5.5 }, "unsupported"],
      [FAL_T2V, { prompt: "x", resolution: "720p" }, "unsupported"],
      [FAL_I2V, { prompt: "x", duration: 5 }, "missing_input"],
      [FAL_DRAFT, {}, "missing_input"],
      [FAL_DRAFT, { draft_id: "d", duration: 5 }, "unsupported"],
      [FAL_DRAFT, { draft_id: "d", resolution: "480p" }, "unsupported"],
    ];
    for (const [model, input, reason] of cases) {
      const e = fal(model, input);
      expect(e, JSON.stringify(input)).toMatchObject({ status: "unknown", reason, high_usd: null });
    }
    expect(fal(FAL_T2V)).toMatchObject({ status: "unknown", reason: "missing_input" });
    expect(fal(FAL_I2V, { prompt: "x" }).detail).toMatch(/start_image_url or end_image_url/);
    expect(fal(FAL_I2V, { end_image_url: "https://x/b.png", duration: 5 })).toMatchObject({
      status: "estimated",
      upper_bound: "proven",
    });
  });

  it("reports unknown when the billable duration cannot be known, and blocks a capped run", () => {
    const fromPrompt = fal(FAL_T2V, { prompt: "fox", duration: null });
    expect(fromPrompt).toMatchObject({ status: "unknown", reason: "unknown_duration" });
    const completion = fal(FAL_DRAFT, { draft_id: "abc" });
    expect(completion).toMatchObject({ status: "unknown", reason: "unknown_duration" });
    expect(completion.detail).toMatch(/draft's duration/);
    expect(() => checkBudget(completion, 100, "estimate")).toThrow(BudgetError);
    expect(() => checkBudget(fromPrompt, 100, "estimate")).toThrow(/unknown/);
  });

  it("enforces --max-cost on a proven list price", () => {
    const e = fal(FAL_T2V, { prompt: "fox", duration: 5, resolution: "1080p" });
    expect(() => checkBudget(e, 1.23, "strict")).not.toThrow();
    expect(() => checkBudget(e, 0.5, "strict")).toThrow(/exceeds --max-cost/);
  });

  it("says unknown for a missing or stale price instead of $0", () => {
    const input = { prompt: "fox", duration: 5 };
    const missing = estimateKlingPreviewCost({
      command: "fal run",
      model: FAL_T2V,
      input,
      cards: [],
      at: AT,
    });
    expect(missing).toMatchObject({ status: "unknown", reason: "no_price" });
    const stale = fal(FAL_T2V, input);
    expect(stale.status).toBe("estimated");
    const later = estimateKlingPreviewCost({
      command: "fal run",
      model: FAL_T2V,
      input,
      at: new Date("2027-09-01T00:00:00Z"),
    });
    expect(later).toMatchObject({ status: "unknown", reason: "stale" });
  });
});

describe("fal ordered references", () => {
  const urls = Array.from({ length: 10 }, (_, i) => `https://example.invalid/${i}.png`);
  const input = { prompt: "@Image1", image_urls: urls.slice(0, 1) };
  it("checks image count, both binding styles and known schema limits", () => {
    const nine = { prompt: "@Image9 with @image_1", image_urls: urls.slice(0, 9) };
    expect(fal(FAL_REF, nine).high_usd).toBe(2.46);
    expect(fal(FAL_REF, nine).assumptions.join(" ")).toContain(
      "Missing prompt bindings for @Image2",
    );
    expect(fal(FAL_REF, { ...input, prompt: "Unbound" }).assumptions.join(" ")).toContain(
      "Missing prompt bindings for @Image1",
    );
    for (const fields of [
      { prompt: " " },
      { prompt: "@image_0" },
      { prompt: "@Image2" },
      { prompt: "@image_10" },
      { image_urls: [] },
      { image_urls: urls },
      { image_urls: [null] },
      { image_urls: ["./file.png"] },
      { duration: 2 },
      { duration: 46 },
      { duration: 5.5 },
      { resolution: "720p" },
      { resolution: null },
      { aspect_ratio: "2:1" },
      { start_image_url: urls[0] },
      { prompt: "川".repeat(22001) },
    ]) {
      const result = fal(FAL_REF, { ...input, ...fields });
      expect(result).toMatchObject({ status: "unknown", reason: "unsupported", high_usd: null });
      expect(() => checkBudget(result, 5, "estimate")).toThrow(BudgetError);
    }
    expect(fal(FAL_REF, { prompt: "x" }).reason).toBe("missing_input");
    expect(fal(FAL_I2V, { ...input, start_image_url: urls[1] }).reason).toBe("unsupported");
  });
  it("shows defaults, unknown remote metadata and separate draft conversion without inferring a cap", () => {
    const hd = fal(FAL_REF, input);
    expect(hd).toMatchObject({ high_usd: 2.46, upper_bound: "proven" });
    expect(hd.assumptions.join(" ")).toMatch(
      /resolution 1080p and duration 10 s.*dimensions.*unknown/,
    );
    const draft = fal(FAL_REF, { ...input, resolution: "480p", duration: 10 });
    expect(draft.high_usd).toBe(0.66);
    expect(() => checkBudget(draft, 0.66, "strict")).not.toThrow();
    expect(() => checkBudget(draft, 0.65, "strict")).toThrow(BudgetError);
    expect(klingPreviewDraftPlan(FAL_REF, 10, { at: AT })).toEqual({
      seconds: 10,
      draft_usd: 0.66,
      completion_usd: 2.46,
      total_usd: 3.12,
    });
    const inferred = fal(FAL_REF, { ...input, duration: null });
    expect(inferred).toMatchObject({
      reason: "unknown_duration",
      high_usd: null,
      upper_bound: "none",
    });
    expect(() => checkBudget(inferred, 100, "estimate")).toThrow(BudgetError);
    expect(fal(FAL_DRAFT, { draft_id: "d", draft_expires_at: AT.getTime() }).detail).toMatch(
      /expired/,
    );
  });
});

describe("Atlas Cloud estimates and quotes", () => {
  it("prices from the listed per-second rows as an estimate, not a cap", () => {
    const e = atlas(ATLAS_T2V, { prompt: "fox", duration: 5, resolution: "480p" });
    expect(e).toMatchObject({ status: "estimated", high_usd: 0.3003, upper_bound: "estimated" });
    expect(atlas(ATLAS_T2V, { prompt: "fox", duration: 5 }).high_usd).toBe(1.1193);
    expect(e.assumptions.join(" ")).toMatch(/draft-complete is a separate request/);
    expect(() => checkBudget(e, 1, "strict")).toThrow(/Atlas Cloud quotes the final price/);
    expect(() => checkBudget(e, 1, "estimate")).not.toThrow();
  });

  it("uses Atlas's quote for exactly this request when it was read", () => {
    const quoted = atlas(
      ATLAS_I2V,
      { image: "https://x/a.png", duration: 5, resolution: "480p" },
      { price: 0.25, estimated: false, quoted_at: AT.toISOString() },
    );
    expect(quoted).toMatchObject({ high_usd: 0.25, upper_bound: "proven" });
    expect(quoted.assumptions.join(" ")).toMatch(/listed price .* is \$0\.3003; its quote/);
    expect(() => checkBudget(quoted, 0.3, "strict")).not.toThrow();
    expect(() => checkBudget(quoted, 0.2, "strict")).toThrow(/exceeds/);
  });

  it("prices a draft completion only from Atlas's quote", () => {
    const unquoted = atlas(ATLAS_DRAFT, { draft_id: "p1" });
    expect(unquoted).toMatchObject({ status: "unknown", reason: "unknown_duration" });
    const failed = atlas(ATLAS_DRAFT, { draft_id: "p1" }, { error: "HTTP 500" });
    expect(failed).toMatchObject({ status: "unknown", reason: "unknown_duration" });
    expect(failed.assumptions.join(" ")).toMatch(/could not be read \(HTTP 500\)/);
    const quoted = atlas(
      ATLAS_DRAFT,
      { draft_id: "p1" },
      { price: 1.1193, estimated: false, quoted_at: AT.toISOString() },
    );
    expect(quoted).toMatchObject({ status: "estimated", high_usd: 1.1193, upper_bound: "proven" });
  });

  it("checks required inputs and unsupported settings per Atlas endpoint", () => {
    expect(atlas(ATLAS_I2V, { duration: 5 })).toMatchObject({ reason: "missing_input" });
    expect(atlas(ATLAS_T2V, { prompt: "x", duration: null })).toMatchObject({
      reason: "unsupported",
    });
    expect(atlas(ATLAS_DRAFT, { draft_id: "p", duration: 5 })).toMatchObject({
      reason: "unsupported",
    });
    expect(atlas(ATLAS_DRAFT, { draft_id: "p", resolution: "1080p" }).reason).toBe(
      "unknown_duration",
    );
  });
});

describe("estimateCommand routing", () => {
  it("prices fal run and atlas run of a Kling 4.5 Preview id and nothing else", () => {
    const e = estimateCommand(
      "fal run",
      { input: '{"prompt":"fox","duration":5,"resolution":"480p"}' },
      { model: FAL_T2V, at: AT },
    );
    expect(e.high_usd).toBe(0.33);
    // A model id with the wrong command is not routed here.
    expect(estimateCommand("fal run", { input: "{}" }, { model: ATLAS_T2V, at: AT })).toMatchObject(
      {
        status: "unknown",
        reason: "no_price",
      },
    );
    // Kling v3 through fal run keeps its old answer (no pre-flight price).
    expect(
      estimateCommand(
        "fal run",
        { input: '{"prompt":"fox"}' },
        { model: "fal-ai/kling-video/v2.6/pro/text-to-video", at: AT },
      ),
    ).toMatchObject({ status: "unknown", reason: "no_price" });
  });
});

describe("catalogue agreement", () => {
  const ids = (provider: string, model: string) => `${provider}:${model}`;

  it("lists every Kling 4.5 Preview id as a verified preview with its rate cards", () => {
    const offerings = buildOfferings(AT);
    for (const e of KLING_PREVIEW_ENDPOINTS) {
      const o = offerings.find((x) => x.id === ids(e.provider, e.model));
      expect(o, e.model).toMatchObject({
        verified_capability: true,
        preview: true,
        family: "kling-v4.5-preview",
        price_status: "priced",
        command: e.command,
      });
      const shown = catalogQuery({ view: "show", offering: o?.id, at: AT }, () => false, []);
      expect((shown.offering as { rates: { id: string }[] }).rates.map((r) => r.id)).toEqual(
        o?.rates.map((r) => r.id),
      );
      const basis = new Set(o?.rates.map((r) => r.basis));
      expect([...basis]).toEqual([e.provider === "fal" ? "list" : "estimated"]);
    }
  });

  it("ranks fal list prices and leaves Atlas estimates unranked", () => {
    const res = catalogQuery(
      {
        view: "compare",
        family: "kling-v4.5-preview",
        task: "video",
        resolution: "480p",
        duration_s: 5,
        at: AT,
      },
      () => false,
      [],
    );
    const rows = (res.comparison as { rows: Array<Record<string, unknown>> }).rows;
    expect(rows.find((r) => r.provider === "fal")).toMatchObject({
      total_usd: 0.33,
      price_rank: 1,
    });
    const atlasRow = rows.find((r) => r.provider === "atlas");
    expect(atlasRow).toMatchObject({ total_usd: 0.3003, basis: "estimated" });
    expect(atlasRow?.price_rank).toBeUndefined();
  });

  it("keeps the Kling v3 rate cards unchanged", () => {
    const v3 = RATE_CARDS.filter((c) => c.provider === "fal" && c.family.startsWith("kling-v3"));
    expect(v3).toHaveLength(14);
    expect(v3.every((c) => c.last_checked === "2026-10-28")).toBe(true);
    expect(
      KLING_PREVIEW_RATE_CARDS.every(
        (c) => c.last_checked === (c.provider === "fal" ? "2026-12-27" : "2026-12-16"),
      ),
    ).toBe(true);
    expect(
      RATE_CARDS.find((c) => c.id === "fal/kling-v3-pro-text-to-video-audio-off@api"),
    ).toMatchObject({
      windows: [{ components: [{ usd: 0.112 }] }],
    });
  });
});

describe("CLI pre-flight", () => {
  const saved = { command: run.command, options: run.options, dryRun: run.dryRun };
  afterEach(() => {
    Object.assign(run, saved);
    run.estimate = undefined;
    run.budget = undefined;
    run.maxCost = undefined;
    run.costPolicy = undefined;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function stubCalculate(data: Record<string, unknown>) {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fn = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url: String(url),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(JSON.stringify({ code: 200, data }), {
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fn);
    return calls;
  }

  it("prices fal run with --max-cost from the --input and --file fields, without a request", async () => {
    const calls = stubCalculate({});
    run.command = "fal run";
    run.options = {
      input: '{"duration":5,"resolution":"480p"}',
      file: ["start_image_url=frame.png"],
      maxCost: "0.33",
    };
    expect(await preflightCost([FAL_I2V])).toBe(false);
    expect(run.estimate).toMatchObject({ high_usd: 0.33, upper_bound: "proven" });
    expect(run.budget?.ok).toBe(true);
    expect(calls).toEqual([]);
    run.options = { input: '{"draft_id":"d1"}', maxCost: "5" };
    await expect(preflightCost([FAL_DRAFT])).rejects.toThrow(/is unknown/);
  });

  it("validates reference bindings on CLI estimates without a request", async () => {
    const calls = stubCalculate({});
    run.command = "fal run";
    run.options = {
      input: JSON.stringify({ prompt: "@Image2", image_urls: ["https://example.invalid/one.png"] }),
      estimate: true,
    };
    await expect(preflightCost([FAL_REF])).rejects.toThrow(/out of range/);
    expect(calls).toEqual([]);
  });

  it("asks Atlas's calculate endpoint for an asked atlas run and never when not asked", async () => {
    vi.stubEnv("ATLASCLOUD_API_KEY", "test-key");
    const calls = stubCalculate({ price: "1.1193", origin_price: "1.599", discount: "70" });
    run.command = "atlas run";
    run.options = { input: '{"prompt":"fox","duration":5}' };
    expect(await preflightCost([ATLAS_T2V])).toBe(false);
    expect(calls).toEqual([]);
    expect(run.estimate).toMatchObject({ high_usd: 1.1193, upper_bound: "estimated" });

    run.options = { input: '{"draft_id":"p1"}', maxCost: "2" };
    expect(await preflightCost([ATLAS_DRAFT])).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toMatch(/\/api\/v1\/model\/calculate$/);
    expect(calls[0]?.body).toEqual({ draft_id: "p1", model: ATLAS_DRAFT });
    expect(run.estimate).toMatchObject({ high_usd: 1.1193, upper_bound: "proven" });
    expect(run.budget?.ok).toBe(true);
  });

  it("blocks a capped Atlas draft completion when the quote cannot be read", async () => {
    vi.stubEnv("ATLASCLOUD_API_KEY", "");
    const calls = stubCalculate({});
    run.command = "atlas run";
    run.options = { input: '{"draft_id":"p1"}', maxCost: "5" };
    await expect(preflightCost([ATLAS_DRAFT])).rejects.toThrow(/is unknown/);
    expect(calls).toEqual([]);
    expect(run.estimate?.assumptions.join(" ")).toMatch(/ATLASCLOUD_API_KEY is not set/);
  });
});
