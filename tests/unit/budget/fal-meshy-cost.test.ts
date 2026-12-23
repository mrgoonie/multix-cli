/**
 * Meshy 7.5 on fal: the price of a configuration from fal's published list,
 * the options that leave it unknown, and the budget check over it. No network.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { preflightCost } from "../../../src/agent/cost-preflight.js";
import { run } from "../../../src/agent/run-state.js";
import { checkBudget, estimateCommand } from "../../../src/budget/command-cost.js";

const at = new Date("2026-12-24T00:00:00Z");
const IMAGE = "meshy/v7.5/image-to-3d";
const TEXT = "meshy/v7.5/text-to-3d";
const estimate = (input: Record<string, unknown>, model = IMAGE) =>
  estimateCommand("fal run", { input: JSON.stringify(input) }, { model, at });

/** The configuration of a run fal billed 1.75 units of $0.80. */
const RIGGED_4K = {
  image_url: "https://cdn.example.com/a.png",
  should_remesh: true,
  topology: "quad",
  target_polycount: 50000,
  should_texture: true,
  texture_resolution: "4k",
  enable_pbr: true,
  enable_rigging: true,
};

describe("Meshy 7.5 list price", () => {
  it.each([
    ["untextured base", { should_texture: false }, 0.8],
    ["default 2K textures", {}, 1.2],
    ["4K textures", { texture_resolution: "4k" }, 1.2],
    ["8K textures", { texture_resolution: "8k" }, 1.4],
    [
      "texture size ignored when untextured",
      { should_texture: false, texture_resolution: "8k" },
      0.8,
    ],
    ["Ultra geometry", { geometry_resolution: "2k" }, 1.4],
    ["standard geometry", { geometry_resolution: "standard" }, 1.2],
    ["nullable options left null", { geometry_resolution: null, texture_model: null }, 1.2],
    ["4K textures and a rig", RIGGED_4K, 1.4],
    [
      "fal's own worked example",
      {
        texture_resolution: "2k",
        add_low_poly: true,
        should_remesh: true,
        enable_rigging: true,
        enable_animation: true,
      },
      1.92,
    ],
  ])("prices %s", (_, input, usd) => {
    expect(estimate(input)).toMatchObject({
      status: "estimated",
      high_usd: usd,
      expected_usd: usd,
      upper_bound: "proven",
      rate: { source: `https://fal.ai/models/${IMAGE}`, last_checked: "2026-12-23" },
    });
  });

  it("leaves the low-poly model out of the low end, since fal may not bill it", () => {
    expect(estimate({ add_low_poly: true })).toMatchObject({ low_usd: 1.2, high_usd: 1.6 });
  });

  it("prices text-to-3D preview without textures and the multi-image endpoint like the others", () => {
    expect(estimate({ prompt: "a chest" }, TEXT).high_usd).toBe(1.2);
    expect(estimate({ prompt: "a chest", mode: "preview" }, TEXT).high_usd).toBe(0.8);
    expect(estimate({ image_urls: ["a", "b"] }, "meshy/v7.5/multi-image-to-3d").high_usd).toBe(1.2);
  });

  it.each([
    ["an unknown field", { hd_mode: true }, /does not list hd_mode/],
    ["a texture model without a price", { texture_model: "meshy-n1" }, /texture_model meshy-n1/],
    ["an unlisted value", { texture_resolution: "16k" }, /texture_resolution="16k"/],
    ["a flag that is not a boolean", { add_low_poly: "yes" }, /add_low_poly="yes"/],
    ["a null flag", { enable_rigging: null }, /enable_rigging=null/],
    ["an animation without a rig", { enable_animation: true }, /needs enable_rigging/],
    ["a field of another endpoint", { mode: "preview" }, /does not list mode/],
  ])("leaves %s unknown and names it", (_, input, detail) => {
    const e = estimate(input);
    expect(e).toMatchObject({ status: "unknown", high_usd: null, upper_bound: "none" });
    expect(e.detail).toMatch(detail);
    expect(() => checkBudget(e, 100, "estimate")).toThrow(detail);
  });

  it("does not price a rigged preview, unreadable input or an old price", () => {
    expect(estimate({ mode: "preview", enable_rigging: true }, TEXT).status).toBe("unknown");
    for (const input of ["@body.json", "{", "[]", ""]) {
      expect(estimateCommand("fal run", { input }, { model: IMAGE, at })).toMatchObject({
        status: "unknown",
        reason: "missing_input",
      });
    }
    const later = new Date("2027-06-01T00:00:00Z");
    expect(estimateCommand("fal run", {}, { model: IMAGE, at: later }).reason).toBe("stale");
  });

  it("gives the fal 3d preset the same price, and none for its other models", () => {
    const options = { model: IMAGE, ref: ["a.png"], input: JSON.stringify(RIGGED_4K) };
    expect(estimateCommand("fal 3d", options, { at }).high_usd).toBe(1.4);
    expect(estimateCommand("fal 3d", { ref: ["a.png"] }, { at })).toMatchObject({
      status: "unknown",
      reason: "no_price",
      model: "tripo3d/h3.1/image-to-3d",
    });
    expect(estimateCommand("fal 3d", { model: "meshy/v7.1/text-to-3d" }, { at }).status).toBe(
      "unknown",
    );
  });

  it("names the fal run models that have a price when another one is asked for", () => {
    const e = estimateCommand("fal run", { input: "{}" }, { model: "fal-ai/other", at });
    expect(e).toMatchObject({ status: "unknown", reason: "no_price" });
    expect(e.detail).toMatch(
      /no verified price for fal-ai\/other.*Kling 4\.5 Preview.*meshy\/v7\.5/,
    );
  });

  it("tells an unknown price from an exceeded budget", () => {
    const priced = estimate(RIGGED_4K);
    expect(() => checkBudget(priced, 1.4, "strict")).not.toThrow();
    expect(() => checkBudget(priced, 1.39, "strict")).toThrow(
      expect.objectContaining({ code: "BUDGET_EXCEEDED" }),
    );
    expect(() => checkBudget(estimate({ hd_mode: true }), 5, "strict")).toThrow(
      expect.objectContaining({ code: "BUDGET_UNPROVEN" }),
    );
  });
});

describe("the CLI preflight", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "meshy-cost-"));
    run.estimate = undefined;
  });
  afterEach(() => {
    run.command = "";
    run.options = {};
    run.estimate = undefined;
    run.budget = undefined;
    run.maxCost = undefined;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("reads an @file body and the fields --file sets", async () => {
    const body = path.join(tmp, "body.json");
    fs.writeFileSync(body, JSON.stringify({ texture_resolution: "8k" }));
    run.command = "fal run";
    run.options = { input: `@${body}`, file: ["image_url=./a.png"], maxCost: "1.4" };
    await preflightCost([IMAGE]);
    expect(run.estimate).toMatchObject({ high_usd: 1.4, upper_bound: "proven" });

    run.options = { file: ["enable_rigging=./a.png"], maxCost: "5" };
    await expect(preflightCost([IMAGE])).rejects.toMatchObject({ code: "BUDGET_UNPROVEN" });
  });

  it("caps the preset", async () => {
    run.command = "fal 3d";
    run.options = { model: IMAGE, ref: ["a.png"], maxCost: "1" };
    await expect(preflightCost()).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
  });
});
