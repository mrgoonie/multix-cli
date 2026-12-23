import { describe, expect, it } from "vitest";
import { checkBudget } from "../../../../src/budget/command-cost.js";
import { estimateSumeCost } from "../../../../src/providers/sume/cost.js";
import { SUME_CATALOG_URL, parseCatalog } from "../../../../src/providers/sume/models.js";
import { planSumeRequest, withMedia } from "../../../../src/providers/sume/request-plan.js";

// The public row lists only the omitted prompt. The router schema supplies the nested fields.
const row = {
  id: "topaz-video",
  kind: "video",
  modes: ["video-to-video"],
  capabilities: {
    video_to_video: true,
    video_tool: "upscale",
    resolutions: ["720p", "1080p", "4K"],
    duration_seconds: { min: 2, max: 60 },
  },
  constraints: [
    "upscale.factor 1–4 (default 2); upscale.fps 16–60 interpolates frames",
    "upscale.model one of Proteus (default Proteus)",
  ],
  request_fields: { prompt: { omit: true } },
  pricing: {
    currency: "USD",
    unit: "second",
    options: [
      { label: "1080p", resolution: "1080p", usd: "0.0186" },
      { label: "4K", resolution: "4K", usd: "0.0746" },
    ],
  },
};
function parse(raw: unknown) {
  const [parsed] = parseCatalog({ data: { models: [raw] } }).models;
  if (!parsed) throw new Error("Topaz catalog row missing");
  return parsed;
}
const model = parse(row);
const flags = { video: "clip.mp4", duration: "30", resolution: "1080p" };
const make = (param: string[], target = model) =>
  planSumeRequest({ command: "video", model: target, flags: { ...flags, param } });

describe("Sume Topaz Video", () => {
  it("sends numeric controls and the listed profile in a single nested object", () => {
    const plan = make(["upscale.factor=2.5", "upscale.fps=24", "upscale.model=Proteus"]);
    expect(withMedia(plan, new Map())).toEqual({
      model: row.id,
      video_url: flags.video,
      duration: 30,
      resolution: "1080p",
      upscale: { factor: 2.5, fps: 24, model: "Proteus" },
    });
    expect(make([]).body).not.toHaveProperty("upscale");
  });

  it.each([
    "factor=0.9",
    "factor=4.1",
    "factor=NaN",
    "factor=0x2",
    "fps=15",
    "fps=61",
    "fps=29.97",
    "model=bad",
    "model=Gaia CG",
    "other=3",
  ])("rejects invalid upscale.%s", (p) => {
    expect(() => make([`upscale.${p}`])).toThrow(/upscale/);
  });

  it("takes the profiles from the row's constraints and falls back to Proteus", () => {
    const listing = (constraints?: string[]) => parse({ ...row, constraints });
    const wide = listing(["upscale.model one of Proteus, Nyx Fast, Gaia CG (default Proteus)"]);
    expect(make(["upscale.model=Gaia CG"], wide).body).toMatchObject({
      upscale: { model: "Gaia CG" },
    });
    expect(() => make(["upscale.model=Nyx"], wide)).toThrow(/Use one of: Proteus, Nyx Fast, Gaia/);
    for (const none of [listing(), listing(["upscale.factor 1–4"])]) {
      expect(make(["upscale.model=Proteus"], none).body).toMatchObject({
        upscale: { model: "Proteus" },
      });
      expect(() => make(["upscale.model=Gaia CG"], none)).toThrow(/Use one of: Proteus$/);
    }
  });

  it("requires the clip duration before upload", () => {
    expect(() =>
      planSumeRequest({ command: "video", model, flags: { video: flags.video } }),
    ).toThrow(/--duration/);
  });

  it("does not grant controls to other video models or override an omission", () => {
    expect(() => make(["upscale.factor=2"], parse({ ...row, id: "other" }))).toThrow(
      /not a request field/,
    );
    expect(() =>
      make(
        ["upscale.fps=24"],
        parse({ ...row, request_fields: { "upscale.fps": { omit: true } } }),
      ),
    ).toThrow(/does not take/);
  });

  const catalog = { fetched_at: new Date().toISOString(), source: SUME_CATALOG_URL, model };
  function quote(fps?: number) {
    return estimateSumeCost({
      command: "video",
      model: model.id,
      options: { ...flags, param: fps === undefined ? [] : [`upscale.fps=${fps}`] },
      catalog,
    });
  }

  it("prices the default 4K tier and rounds the charge up to the cent", () => {
    const q = estimateSumeCost({
      command: "video",
      model: model.id,
      options: { video: flags.video, duration: "2", param: ["upscale.fps=24"] },
      catalog,
    });
    expect(q).toMatchObject({ low_usd: 0.15, high_usd: 0.15, upper_bound: "proven" });
    expect(() => checkBudget(q, 0.14, "strict")).toThrow(/exceeds/);
  });

  it.each([16, 24, 30])("prices the standard tier at %s fps", (fps) => {
    const q = quote(fps);
    expect(q).toMatchObject({
      status: "estimated",
      low_usd: 0.56,
      expected_usd: 0.56,
      high_usd: 0.56,
      upper_bound: "proven",
    });
    expect(() => checkBudget(q, 0.56, "strict")).not.toThrow();
  });

  it.each([31, 60, undefined])("refuses unlisted rates for fps %s under both policies", (fps) => {
    const q = quote(fps);
    expect(q).toMatchObject({
      status: "unknown",
      reason: "no_price",
      high_usd: null,
      upper_bound: "none",
    });
    expect(() => checkBudget(q, 100, "strict")).toThrow(/unknown/);
    expect(() => checkBudget(q, 100, "estimate")).toThrow(/unknown/);
  });
});
