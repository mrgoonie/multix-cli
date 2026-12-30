import { describe, expect, it } from "vitest";
import {
  type PlanInput,
  estimateRoute,
  noRouteError,
  parseProviders,
  planRoutes,
} from "../../../src/routing/route-plan.js";
import type { RouteEvidence } from "../../../src/routing/route-types.js";

const AT = new Date("2026-12-23T00:00:00Z");
const FAL = "fal:tripo3d/h3.1/image-to-3d";
const ATLAS = "atlas:tripo-h3.1/image-to-3d";
const WAVE = "wavespeed:tripo3d/h3.1/image-to-3d";

const plan3d = (extra: Partial<PlanInput> = {}) =>
  planRoutes({
    request: { task: "3d", model: "tripo-h3.1", image: "https://example.com/mug.png" },
    approved: ["wavespeed", "atlas", "fal"],
    ready: () => true,
    at: AT,
    ...extra,
  });

const planVideo = (extra: Partial<PlanInput> = {}, request: Partial<PlanInput["request"]> = {}) =>
  planRoutes({
    request: { task: "video", model: "kling-v3-pro", prompt: "a paper boat", ...request },
    approved: ["fal", "atlas"],
    ready: () => true,
    at: AT,
    ...extra,
  });

const seen = (offering: string, extra: Partial<RouteEvidence>): RouteEvidence => ({
  offering,
  operations: 20,
  completed: 20,
  success_rate: 1,
  p50_s: 30,
  p95_s: 60,
  cost_per_success_usd: 0.3,
  ...extra,
});

describe("planRoutes", () => {
  it("sends the same settings to three providers of one model version", () => {
    const { plan, bodies } = plan3d();
    expect(plan.candidates.map((c) => c.offering).sort()).toEqual([ATLAS, FAL, WAVE].sort());
    const standard = { texture: true, pbr: true, texture_quality: "standard", quad: false };
    for (const id of [ATLAS, FAL, WAVE]) expect(bodies.get(id)?.input).toMatchObject(standard);
    expect(plan.order).toEqual([WAVE, ATLAS, FAL]);
    expect(plan.note).toContain("sent nothing");
  });

  it("gives the same plan for the same inputs, whatever order the evidence comes in", () => {
    const evidence = [seen(FAL, {}), seen(WAVE, { p95_s: 10 })];
    const a = plan3d({ policy: "latency", evidence });
    const b = plan3d({ policy: "latency", evidence: [...evidence].reverse() });
    expect(JSON.stringify(a.plan)).toBe(JSON.stringify(b.plan));
  });

  it("excludes a provider without a key, one outside the region and a local file it cannot take", () => {
    const { plan } = plan3d({ ready: (p) => p !== "fal" });
    expect(plan.excluded).toContainEqual(
      expect.objectContaining({ offering: FAL, reasons: ["no fal key is set"] }),
    );
    expect(plan.order).not.toContain(FAL);
    const region = plan3d({
      request: { task: "3d", model: "tripo-h3.1", prompt: "a mug", region: "eu" },
    });
    expect(region.plan.candidates).toEqual([]);
    expect(region.plan.excluded[0]?.reasons[0]).toContain("does not state");
    const local = plan3d({ request: { task: "3d", model: "tripo-h3.1", image: "./mug.png" } });
    expect(local.plan.excluded).toContainEqual(
      expect.objectContaining({
        offering: ATLAS,
        reasons: ["atlas takes a public URL here, not a local file"],
      }),
    );
    expect(local.bodies.get(FAL)?.files).toEqual({ image_url: "./mug.png" });
  });

  it("keeps ordered references on fal, even when Atlas is first or fal is unavailable", () => {
    const request = {
      model: "kling-v4.5-preview",
      task: "image-to-video" as const,
      image_urls: ["https://example.com/b.png", "https://example.com/a.png"],
      prompt: "@image_2 carries @Image1",
      duration_s: 10,
      resolution: "480p",
      aspect_ratio: "9:16",
    };
    const fal = "fal:kling/v4.5-preview/reference-to-video";
    const { plan, bodies } = planVideo({ approved: ["atlas", "fal"], max_cost_usd: 0.66 }, request);
    expect(plan.order).toEqual([fal]);
    expect(plan.candidates).toMatchObject([{ price: { usd: 0.66, upper_bound: "proven" } }]);
    expect(bodies.get(fal)?.input).toEqual({
      prompt: request.prompt,
      image_urls: request.image_urls,
      duration: 10,
      resolution: "480p",
      aspect_ratio: "9:16",
    });
    expect(planVideo({ max_cost_usd: 0.65 }, request).plan.order).toEqual([]);
    expect(planVideo({ approved: ["atlas"] }, request).plan.order).toEqual([]);
    expect(planVideo({ ready: (p) => p !== "fal" }, request).plan.order).toEqual([]);
    expect(() => planVideo({}, { ...request, image: "a.png" })).toThrow(/exact frames/);
    expect(() => planVideo({}, { ...request, model: "kling-v3-pro" })).toThrow(/image_urls/);
    expect(() => planVideo({}, { ...request, prompt: "@Image3" })).toThrow(/@Image3/);
    expect(() => planVideo({}, { ...request, image_urls: [] })).toThrow(/image_urls/);
  });

  it("keeps the two existing Kling frame routes and their settings", () => {
    const request = {
      model: "kling-v4.5-preview",
      task: "image-to-video" as const,
      image: "https://example.com/start.png",
      end_image: "https://example.com/end.png",
    };
    const { plan, bodies } = planVideo({}, request);
    expect(plan.order).toEqual([
      "fal:kling/v4.5-preview/image-to-video",
      "atlas:kwaivgi/kling-v4.5-preview/image-to-video",
    ]);
    expect(bodies.get(plan.order[0] as string)?.input).toMatchObject({
      start_image_url: request.image,
      end_image_url: request.end_image,
      duration: 5,
      resolution: "1080p",
    });
  });

  it("never offers another tier or version as a substitute", () => {
    const { plan } = planVideo();
    const others = plan.excluded.filter((x) => x.reasons[0]?.startsWith("a different model"));
    expect(others.map((x) => x.model)).toEqual(
      expect.arrayContaining([
        "fal-ai/kling-video/v3/standard/text-to-video",
        "kling/v4.5-preview/text-to-video",
      ]),
    );
    expect(plan.candidates.every((c) => c.model.includes("pro"))).toBe(true);
  });

  it("keeps the requested sound, and refuses it where no provider can promise it", () => {
    const { bodies } = planVideo({}, { audio: false });
    expect(bodies.get("fal:fal-ai/kling-video/v3/pro/text-to-video")?.input).toMatchObject({
      generate_audio: false,
    });
    expect(bodies.get("atlas:kwaivgi/kling-v3.0-pro/text-to-video")?.input).toMatchObject({
      sound: false,
    });
    expect(() => planVideo({}, { model: "kling-v4.5-preview", audio: false })).toThrow(
      /no sound switch/,
    );
  });

  it.each([
    [{ duration_s: 16 }, /3 to 15 whole seconds, not 16/],
    [{ duration_s: 4.5 }, /whole seconds/],
    [{ resolution: "480p" }, /tier fixes it/],
    [{ aspect_ratio: "21:9" }, /offers 16:9, 9:16, 1:1/],
    [{ model: "fal:fal-ai/kling-video/v3/pro/text-to-video" }, /without routing/],
    [{ prompt: "" }, /needs a prompt/],
  ])("refuses %o instead of changing it", (request, message) => {
    expect(() => planVideo({}, request)).toThrow(message);
  });

  it("uses only approved providers, and none when none is approved", () => {
    const one = plan3d({ approved: ["wavespeed"], policy: "price" });
    expect(one.plan.order).toEqual([WAVE]);
    // The cheaper route stays visible, with the reason it would not run.
    expect(one.plan.candidates[0]?.offering).toBe(FAL);
    expect(one.plan.candidates[0]?.reasons).toContain("fal is not in your approved providers");
    const none = plan3d({ approved: [], policy: "price" });
    expect(none.plan.selected).toBeNull();
    expect(noRouteError(none.plan).code).toBe("CONFIG_ERROR");
  });

  it("ranks price by verifiable prices; an estimate counts only when accepted", () => {
    const strict = plan3d({ policy: "price" });
    expect(strict.plan.order).toEqual([FAL, WAVE]);
    const atlas = strict.plan.candidates.find((c) => c.offering === ATLAS);
    expect(atlas?.rank).toBeUndefined();
    expect(atlas?.reasons[0]).toContain("an estimate");
    const relaxed = plan3d({ policy: "price", cost_policy: "estimate" });
    expect(relaxed.plan.order).toEqual([ATLAS, FAL, WAVE]);
  });

  it("does not rank reliability or latency from a small sample", () => {
    const evidence = [
      seen(FAL, { operations: 3, completed: 3 }),
      seen(WAVE, { completed: 15, success_rate: 0.75, p95_s: 90 }),
    ];
    for (const policy of ["reliability", "latency"] as const) {
      const { plan } = plan3d({ policy, evidence });
      expect(plan.order).toEqual([WAVE]);
      const fal = plan.candidates.find((c) => c.offering === FAL);
      expect(fal?.evidence.sample).toBe("low");
      expect(fal?.reasons[0]).toMatch(/3 runs seen/);
      const atlas = plan.candidates.find((c) => c.offering === ATLAS);
      expect(atlas?.evidence).toMatchObject({ sample: "none", success_rate: null, p95_s: null });
    }
  });

  it("orders by p95 and by success rate once every sample is large enough", () => {
    const evidence = [
      seen(FAL, { p95_s: 40, success_rate: 0.9, completed: 18 }),
      seen(ATLAS, { p95_s: 80, success_rate: 1 }),
      seen(WAVE, { p95_s: 20, success_rate: 0.8, completed: 16 }),
    ];
    expect(plan3d({ policy: "latency", evidence }).plan.order).toEqual([WAVE, FAL, ATLAS]);
    expect(plan3d({ policy: "reliability", evidence }).plan.order).toEqual([ATLAS, FAL, WAVE]);
  });

  it("blocks every route whose price is unknown or only estimated under a strict cap", () => {
    const { plan } = planVideo(
      { max_cost_usd: 50, policy: "priority", approved: ["fal"] },
      { model: "seedance-2.5" },
    );
    expect(plan.selected).toBeNull();
    expect(noRouteError(plan).code).toBe("BUDGET_UNPROVEN");
    const cheap = plan3d({ max_cost_usd: 0.25, policy: "priority" });
    expect(cheap.plan.order).toEqual([]);
    expect(noRouteError(cheap.plan).code).toBe("BUDGET_EXCEEDED");
    expect(plan3d({ max_cost_usd: 0.31 }).plan.order).toEqual([FAL]);
  });

  it("shows shared reviews only from enough accounts and never ranks by them", () => {
    const rating = (account: number) => ({ offering: FAL, scope: "public" as const, score: 5 });
    const few = plan3d({ policy: "price", shared: [rating(1)] as never });
    const fal = few.plan.candidates.find((c) => c.offering === FAL);
    expect(fal?.reviews).toMatchObject({ average: null, counted: false });
    expect(few.plan.order).toEqual(plan3d({ policy: "price" }).plan.order);
    expect(plan3d().plan.candidates[0]).not.toHaveProperty("reviews");
  });

  it("applies the limits of the place that runs it", () => {
    const { plan } = planVideo({
      restrict: (r) => (r.provider === "atlas" ? "not on this server" : undefined),
    });
    expect(plan.excluded).toContainEqual(
      expect.objectContaining({ provider: "atlas", reasons: ["not on this server"] }),
    );
  });

  it("prices a file upload like the same request with a URL", () => {
    const route = { provider: "fal", model: "tripo3d/h3.1/image-to-3d" } as never;
    const url = estimateRoute(route, { input: { image_url: "https://example.com/a.png" } });
    const file = estimateRoute(route, { input: {}, files: { image_url: "a.png" } });
    expect(file.high_usd).toBe(url.high_usd);
  });

  it("reads provider lists in order and refuses unknown names", () => {
    expect(parseProviders(" Atlas, fal,atlas ")).toEqual(["atlas", "fal"]);
    expect(parseProviders(undefined)).toEqual([]);
    expect(() => parseProviders("fal,replicate")).toThrow(/replicate/);
  });
});
