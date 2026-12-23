import { describe, expect, it } from "vitest";
import { estimateRateCardRun, isRateCardRun } from "../../../src/budget/rate-card-cost.js";

const at = new Date("2026-12-23T00:00:00Z");
const price = (command: string, model: string, input: Record<string, unknown>) =>
  estimateRateCardRun({ command, model, input, at });

describe("rate-card prices of pass-through runs", () => {
  it("caps a per-second list price at the length and sound of the request", () => {
    const model = "fal-ai/kling-video/v3/pro/text-to-video";
    const silent = price("fal run", model, { duration: "10", generate_audio: false });
    const sound = price("fal run", model, { duration: "10" });
    expect(silent).toMatchObject({ status: "estimated", upper_bound: "proven" });
    expect(sound?.high_usd).toBeGreaterThan(silent?.high_usd ?? Number.NaN);
  });

  it("prices one 3D model on each provider, proven only where the list price is final", () => {
    const text = (command: string, model: string) => price(command, model, { prompt: "a mug" });
    expect(text("fal run", "tripo3d/h3.1/text-to-3d")).toMatchObject({
      high_usd: 0.2,
      upper_bound: "proven",
    });
    expect(text("wavespeed run", "tripo3d/h3.1/text-to-3d")).toMatchObject({
      high_usd: 0.24,
      upper_bound: "proven",
    });
    expect(text("atlas run", "tripo-h3.1/text-to-3d")).toMatchObject({
      high_usd: 0.22,
      upper_bound: "estimated",
    });
  });

  it.each([
    ["fal run", "bytedance/seedance-2.5/text-to-video", { resolution: "720p" }],
    ["fal run", "fal-ai/kling-video/v3/pro/text-to-video", { multi_prompt: [] }],
    ["fal run", "fal-ai/kling-video/v3/pro/text-to-video", { duration: 99 }],
    ["fal run", "tripo3d/h3.1/text-to-3d", { prompt: "a mug", texture_quality: "detailed" }],
  ])("leaves a request the cards do not cover unknown: %s %s %o", (command, model, input) => {
    const estimate = price(command, model, input);
    expect(estimate?.status).not.toBe("estimated");
    expect(estimate?.high_usd ?? null).toBeNull();
  });

  it("knows only the routed families", () => {
    expect(isRateCardRun("wavespeed run", "tripo3d/h3.1/image-to-3d")).toBe(true);
    expect(isRateCardRun("fal run", "fal-ai/flux/dev")).toBe(false);
    expect(isRateCardRun("fal video", "tripo3d/h3.1/image-to-3d")).toBe(false);
  });
});
