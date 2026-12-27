/**
 * Provider routing against dist/cli.js with the providers' APIs answered
 * locally (fixtures/fake-route-fetch.mjs): what is sent, to whom, and when a
 * routed run may try a second provider. Fake keys; nothing leaves the machine.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedEnv } from "./child-env.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(__dirname, "../../dist/cli.js");
const FAKE = pathToFileURL(path.resolve(__dirname, "fixtures/fake-route-fetch.mjs")).href;
const KEY = "test-route-key-not-real-0123456789";
const FAL_SUBMIT = "POST https://queue.fal.run/tripo3d/h3.1/text-to-3d";
const WAVE_SUBMIT = "POST https://api.wavespeed.ai/api/v3/tripo3d/h3.1/text-to-3d";
const ROUTED = ["generate", "3d", "a clay mug", "--model", "tripo-h3.1", "--route", "price"];
const FALLBACK = [...ROUTED, "--route-fallback", "--max-cost", "1", "--json"];

describe("provider routing (smoke)", { timeout: 60_000 }, () => {
  let tmp: string;
  let log: string;
  let history: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-route-smoke-"));
    log = path.join(tmp, "requests.log");
    history = path.join(tmp, "history.jsonl");
    fs.writeFileSync(log, "");
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const cli = async (args: string[], extra: NodeJS.ProcessEnv = {}) => {
    const r = await execa("node", ["--import", FAKE, CLI, ...args], {
      cwd: tmp,
      env: {
        ...isolatedEnv(tmp),
        FAL_KEY: KEY,
        WAVESPEED_API_KEY: KEY,
        MULTIX_CACHE_DIR: tmp,
        MULTIX_OUTPUT_DIR: path.join(tmp, "out"),
        MULTIX_HISTORY: "1",
        MULTIX_HISTORY_FILE: history,
        MULTIX_ROUTE_PROVIDERS: "fal,wavespeed",
        MULTIX_ROUTE_FALLBACK: "true",
        FAKE_ROUTE_LOG: log,
        FAKE_FAL: "ok",
        ...extra,
      },
      extendEnv: false,
      reject: false,
    });
    expect(`${r.stdout}${r.stderr}`).not.toContain(KEY);
    return { ...r, json: () => JSON.parse(r.stdout) };
  };
  const submits = () =>
    fs
      .readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("POST"));
  const entries = () =>
    fs.existsSync(history)
      ? fs
          .readFileSync(history, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : [];

  it("compares and dry-runs without sending anything", async () => {
    const plan = await cli(["catalog", "route", "3d", "--model", "tripo-h3.1", "--json"]);
    expect(plan.json().data.order).toEqual([
      "fal:tripo3d/h3.1/text-to-3d",
      "wavespeed:tripo3d/h3.1/text-to-3d",
    ]);
    const dry = await cli([...FALLBACK, "--dry-run"]);
    expect(dry.json()).toMatchObject({
      dry_run: true,
      routing: { applied: true, plan: { selected: "fal:tripo3d/h3.1/text-to-3d" } },
    });
    expect(submits()).toEqual([]);
  });

  it("routes ordered reference URLs only to fal, without falling back to exact frames", async () => {
    const flags = [
      "--model",
      "kling-v4.5-preview",
      "--reference-image",
      "https://example.com/b.png",
      "--reference-image",
      "https://example.com/a.png",
      "--duration",
      "10",
      "--resolution",
      "480p",
      "--json",
    ];
    const id = "fal:kling/v4.5-preview/reference-to-video";
    const plan = await cli(["catalog", "route", "video", ...flags]);
    expect(plan.json().data).toMatchObject({ order: [id], candidates: [{ price: { usd: 0.66 } }] });
    expect(plan.stdout).not.toContain("Missing prompt bindings");
    const args = [
      "generate",
      "video",
      "@image_2 carries @Image1",
      "--route",
      "priority",
      ...flags,
      "--dry-run",
    ];
    const dry = await cli(args);
    expect(dry.json().routing.plan.order).toEqual([id]);
    const refused = await cli([...args, "--provider", "atlas"]);
    expect(refused.exitCode).not.toBe(0);
    expect(submits()).toEqual([]);
  });

  it("runs once on the selected provider when fallback was not asked for", async () => {
    const r = await cli([...ROUTED, "--json"], { FAKE_FAL: "refused" });
    expect(r.exitCode).not.toBe(0);
    expect(submits()).toEqual([FAL_SUBMIT]);
  });

  it("leaves an explicit provider and an exact model alone", async () => {
    const base = ["generate", "3d", "a clay mug", "--route", "price", "--dry-run", "--json"];
    const exact = await cli([...base, "--model", "wavespeed:tripo3d/h3.1/text-to-3d"]);
    expect(exact.json()).toMatchObject({
      route: { provider: "wavespeed" },
      routing: { applied: false },
    });
    expect(submits()).toEqual([]);
  });

  it("tries the next approved provider after a definitive refusal, with one receipt each", async () => {
    const r = await cli(FALLBACK, { FAKE_FAL: "refused" });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(submits()).toEqual([FAL_SUBMIT, WAVE_SUBMIT]);
    const { routing, route, outputs } = r.json();
    expect(route.provider).toBe("wavespeed");
    expect(outputs).toHaveLength(1);
    expect(routing.outcome.attempts).toMatchObject([
      { state: "failed", receipt: { actual_source: "refused" }, verdict: { charge: "none" } },
      { state: "succeeded", cap_usd: 1 },
    ]);
    const runs = entries().filter((e) => e.routed);
    expect(runs.map((e) => [e.provider, e.routed.attempt])).toEqual([
      ["fal", 1],
      ["wavespeed", 2],
    ]);
    expect(new Set(runs.map((e) => e.routed.id)).size).toBe(1);
    expect(new Set(runs.map((e) => e.cost.operation_id)).size).toBe(2);
    // The routed command itself adds no entry, so no run is counted twice.
    expect(entries()).toHaveLength(2);
  });

  it.each(["timeout", "poll", "failed"])(
    "never submits twice when fal's answer is %s",
    async (mode) => {
      const r = await cli(FALLBACK, { FAKE_FAL: mode });
      expect(r.exitCode).not.toBe(0);
      expect(submits()).toEqual([FAL_SUBMIT]);
      const { routing, error } = r.json();
      expect(routing.outcome.attempts).toHaveLength(1);
      expect(routing.outcome.attempts[0].verdict).toMatchObject({
        charge: "unresolved",
        may_fall_back: false,
      });
      expect(routing.outcome.committed_usd).toBeNull();
      expect(error.retryable).toBe(false);
    },
  );

  it.each(["exit", "gone"])(
    "reports an attempt that ended without a result as failed (%s)",
    async (mode) => {
      const r = await cli(FALLBACK, { FAKE_FAL: mode });
      expect(r.exitCode).not.toBe(0);
      expect(submits()).toEqual([FAL_SUBMIT]);
      const { ok, routing, error } = r.json();
      expect(ok).toBe(false);
      expect(error).toMatchObject({ retryable: false });
      expect(routing.outcome).toMatchObject({
        attempts: [{ state: "failed", verdict: { charge: "unresolved", may_fall_back: false } }],
        committed_usd: null,
      });
    },
  );

  it("starts an Atlas Cloud route without its model list, and tries the next one after a refusal", async () => {
    const r = await cli(
      [
        ...["generate", "video", "a cat", "--model", "kling-v3-pro", "--duration", "5"],
        ...["--route", "priority", "--route-providers", "atlas,fal", "--route-fallback"],
        ...["--cost-policy", "estimate", "--max-cost", "3", "--json"],
      ],
      { ATLASCLOUD_API_KEY: KEY, FAKE_FAL: "refused" },
    );
    const { routing } = r.json();
    expect(submits()).toEqual([
      "POST https://api.atlascloud.ai/api/v1/model/generateVideo",
      "POST https://queue.fal.run/fal-ai/kling-video/v3/pro/text-to-video",
    ]);
    expect(routing.outcome.attempts[0]).toMatchObject({
      provider: "atlas",
      error: { code: "INVALID_KEY" },
      verdict: { charge: "none", may_fall_back: true },
    });
  });

  it.each([
    ["the switch is off", FALLBACK, { MULTIX_ROUTE_FALLBACK: "" }, "CONFIG_ERROR"],
    [
      "there is no cap",
      FALLBACK.filter((a) => a !== "--max-cost" && a !== "1"),
      {},
      "CONFIG_ERROR",
    ],
    ["no provider is approved", FALLBACK, { MULTIX_ROUTE_PROVIDERS: "" }, "CONFIG_ERROR"],
    ["the cap is below every price", [...FALLBACK, "--max-cost", "0.1"], {}, "BUDGET_EXCEEDED"],
  ])("refuses before any request when %s", async (_name, args, extra, code) => {
    const r = await cli(args, extra);
    expect(r.json().error.code).toBe(code);
    expect(submits()).toEqual([]);
  });

  it("does not take the fallback switch or the approved providers from a project .env", async () => {
    fs.writeFileSync(
      path.join(tmp, ".env"),
      "MULTIX_ROUTE_FALLBACK=true\nMULTIX_ROUTE_PROVIDERS=fal\n",
    );
    const r = await cli(FALLBACK, { MULTIX_ROUTE_FALLBACK: undefined });
    expect(r.json().error.code).toBe("CONFIG_ERROR");
    expect(submits()).toEqual([]);
  });
});
