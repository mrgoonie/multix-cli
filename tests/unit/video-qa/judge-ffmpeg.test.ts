/** Real FFmpeg probe, decode and input packing. Only the paid HTTP response is injected. */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { run as cli } from "../../../src/agent/run-state.js";
import { registerVideoCommands } from "../../../src/commands/video/index.js";
import type { DecisionInput, DecisionQuestion } from "../../../src/providers/gemini/decisions.js";
import { type JudgeOptions, judgeVideo } from "../../../src/video-qa/judge.js";
import { parseQaRun } from "../../../src/video-qa/validation.js";

const available = ["ffprobe", "ffmpeg"].every((name) => spawnSync(name, ["-version"]).status === 0);
type Body = { model: string; input: DecisionInput[]; questions: Record<string, DecisionQuestion> };

describe.skipIf(!available)("film QA against decoded video", { timeout: 60_000 }, () => {
  let dir: string;
  const file = (name: string) => path.join(dir, name);
  const make = (...args: string[]) =>
    execFileSync("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", ...args]);
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-film-test-"));
    make("-f", "lavfi", "-i", "testsrc2=s=160x90:r=24:d=2", "-c:v", "mpeg4", file("test.mp4"));
    make(
      "-i",
      file("test.mp4"),
      "-f",
      "lavfi",
      "-i",
      "sine=d=3",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      file("sound.mp4"),
    );
    make("-i", file("test.mp4"), "-frames:v", "1", file("reference.jpg"));
  }, 60_000);
  afterAll(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  function options(name: string, bodies: Body[], faults: boolean): JudgeOptions {
    const sha256 = createHash("sha256")
      .update(fs.readFileSync(file(name)))
      .digest("hex");
    return {
      file: file(name),
      apiKey: "unit-test",
      preset: "action",
      adaptive: true,
      references: [file("reference.jpg")],
      action: "drops the bag",
      resolution: "medium",
      prompt: "keep bag in view https://example.com/bag?signature=sensitive",
      sha256,
      key: "a".repeat(64),
      windowSeconds: 1,
      fetch: async (_url, init) => {
        const body: Body = JSON.parse(String(init?.body));
        bodies.push(body);
        const answers = Object.fromEntries(
          Object.entries(body.questions).map(([id, q]) => {
            if (q.type === "noul") return [id, { type: q.type, noul: 0.99, confidence: 0.99 }];
            const broken =
              faults &&
              q.instructions.includes("teleportation") &&
              q.instructions.includes("from 1s ");
            return [
              id,
              {
                type: "choice",
                choice: broken ? "major" : "clean",
                confidence: 1,
                probabilities: {
                  clean: broken ? 0 : 1,
                  major: broken ? 1 : 0,
                  minor: 0,
                  unknown: 0,
                  na: 0,
                },
              },
            ];
          }),
        );
        return Response.json({
          answers,
          usage: { total_input_tokens: 1000, total_output_tokens: 0 },
        });
      },
    };
  }

  it.each(["ok", "missing", "confident"])(
    "anchors choice questions to decoded frames with %s review",
    async (mode) => {
      const bodies: Body[] = [];
      const opts = options("test.mp4", bodies, true);
      const temporal = opts.fetch;
      const stills: Body[] = [];
      const methods: string[] = [];
      const result = await judgeVideo({
        ...opts,
        hybrid: true,
        adaptive: false,
        frameQuestions: "bag",
        custom: {
          bag: {
            type: "choice",
            instructions: "Is there a bag?",
            criteria: { yes: "Present", no: "Absent" },
          },
        },
        fetch: async (url, init) => {
          if (String(url).endsWith(":countTokens")) {
            methods.push("count");
            return Response.json({ totalTokens: 100 });
          }
          if (String(url).endsWith(":generateContent")) {
            methods.push("review");
            const reviews = [0, 1].map((i) => ({
              id: `f${i}`,
              summary: "Empty frame.",
              answers: mode === "confident" ? [] : [{ key: "bag", label: "no" }],
            }));
            if (mode === "missing") return Response.json({}, { status: 400 });
            return Response.json({
              usageMetadata: {
                promptTokenCount: 100,
                candidatesTokenCount: 10,
                thoughtsTokenCount: 5,
              },
              candidates: [{ content: { parts: [{ text: JSON.stringify({ reviews }) }] } }],
            });
          }
          const body: Body = JSON.parse(String(init?.body));
          if (!body.questions.bag && temporal) return temporal(url, init);
          stills.push(body);
          const p = mode === "confident" ? 0.99 : 0.8;
          return Response.json({
            answers: {
              bag: {
                type: "choice",
                choice: "yes",
                confidence: p,
                probabilities: { yes: p, no: 1 - p },
              },
            },
            usage: { total_input_tokens: 100 },
          });
        },
      });
      expect(bodies).toHaveLength(1);
      expect(JSON.stringify(bodies[0]?.questions)).not.toContain("Is there a bag?");
      expect(stills).toHaveLength(2);
      for (const b of stills) expect(b.input.map((i) => i.type)).toEqual(["text", "image"]);
      expect(result.ranges.map((r) => r.frame?.time_s)).toEqual([0.5, 1.5]);
      expect(result.ranges[1]?.decision).toBe("reject");
      expect(result.usage).toMatchObject({ requests: 3, input_tokens: 1200 });
      expect(result.ranges[0]?.frame?.decision_labels?.bag).toBe("yes");
      expect(result.ranges[0]?.frame?.labels.bag).toBe(mode === "ok" ? "no" : "yes");
      expect(result.ranges[0]?.scores.bag?.probabilities?.yes).toBe(
        mode === "confident" ? 0.99 : 0.8,
      );
      expect(result.ranges[0]?.decision).toBe(mode === "confident" ? "keep" : "review");
      expect(methods).toEqual(mode === "confident" ? [] : ["count", "review"]);
      if (mode === "missing")
        expect(result.hybrid).toMatchObject({ helium_error: "provider", total_cost_usd: null });
      if (mode === "ok") {
        expect(result.hybrid?.helium?.output_tokens).toBe(15);
        expect(result.hybrid?.total_cost_usd).toBeCloseTo(0.0003825, 8);
        const f = result.ranges[0]?.frame;
        if (!f?.helium) throw Error("Expected Helium review");
        f.helium.summary = "https://example.org";
        expect(() => parseQaRun(result)).toThrow("Helium evidence");
        f.helium.summary = "A bag";
        f.time_s = 1;
        expect(() => parseQaRun(result)).toThrow("timestamp");
      }
    },
  );

  it.each(["provider", "overflow", "sampling"])(
    "retains paid evidence on midpoint %s",
    async (mode) => {
      const name = `extra-${mode}.mp4`;
      fs.copyFileSync(file("test.mp4"), file(name));
      const opts = options(name, [], false);
      let n = 0;
      const result = await judgeVideo({
        ...opts,
        hybrid: true,
        adaptive: false,
        windowSeconds: 0.25,
        frameQuestions: "bag",
        custom: {
          bag: {
            type: "choice",
            instructions: "Is there a bag?",
            criteria: { yes: "Bag", no: "No bag" },
          },
        },
        fetch: async (url, init) => {
          if (String(url).endsWith(":countTokens")) return Response.json({ totalTokens: 150 });
          if (String(url).endsWith(":generateContent")) {
            const reviews = Array.from({ length: 6 }, (_, i) => ({
              id: `f${i}`,
              summary: "A bag.",
              answers: [{ key: "bag", label: "yes" }],
            }));
            return Response.json({
              usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 30 },
              candidates: [{ content: { parts: [{ text: JSON.stringify({ reviews }) }] } }],
            });
          }
          const body: Body = JSON.parse(String(init?.body));
          if (!body.questions.bag && opts.fetch) {
            if (mode === "sampling") fs.unlinkSync(file(name));
            return opts.fetch(url, init);
          }
          n++;
          if (mode === "provider" && n === 2) return Response.json({}, { status: 400 });
          const p = mode === "provider" ? 0.99 : 0.8;
          return Response.json({
            answers: {
              bag: {
                type: "choice",
                choice: "yes",
                confidence: p,
                probabilities: { yes: p, no: 1 - p },
              },
            },
            usage: { total_input_tokens: 30 },
          });
        },
      });
      expect(result.ranges).toHaveLength(8);
      expect(result.ranges[0]?.scores.action).toBeDefined();
      if (mode === "overflow") {
        expect(result.ranges.filter((r) => r.frame?.helium)).toHaveLength(6);
        expect(result.ranges.filter((r) => r.decision === "review")).toHaveLength(2);
      } else {
        const failed = mode === "provider";
        expect(n).toBe(failed ? 2 : 0);
        expect(result.hybrid).toMatchObject({
          frame_error: mode,
          missing_frames: failed ? 7 : 8,
          total_cost_usd: failed ? null : 0.0001,
        });
        expect(result.ranges.at(-1)?.decision).toBe("review");
        expect(result.usage.requests).toBe(failed ? 2 : 1);
      }
    },
  );

  it("reuses identical local reports, keeps a forced rerun and exports a complete hosted job", async () => {
    const bodies: Body[] = [];
    const opts = options("test.mp4", bodies, true);
    vi.stubGlobal("fetch", opts.fetch);
    vi.stubEnv("GEMINI_API_KEY", "unit-test");
    vi.stubEnv("MULTIX_JOB_OUTPUT", "0");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const original = cli.json;
    cli.json = true;
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      log.mockRestore();
      cli.json = original;
    });
    const invoke = async (...args: string[]) => {
      const program = new Command().exitOverride();
      registerVideoCommands(program);
      await program.parseAsync(["node", "multix", "video", ...args]);
      return JSON.parse(String(log.mock.calls.at(-1)?.[0]));
    };
    const args = ["judge", opts.file, "--action", "drops the bag", "--window-seconds", "1"];
    const first = await invoke(...args);
    expect(first.cached).toBe(false);
    expect((await invoke(...args)).cached).toBe(true);
    expect(bodies).toHaveLength(1);
    const again = await invoke(...args, "--refresh");
    expect(first.qa.key).not.toEqual(again.qa.key);
    expect((await invoke(...args)).qa.key).toBe(again.qa.key);
    expect((await invoke("qa-history", opts.file)).runs).toHaveLength(2);
    expect(
      (await invoke("search", "--local", dir, "--verified", "--action", "drops the bag")).segments,
    ).toMatchObject([{ start_s: 0, end_s: 1 }]);
    expect((await invoke("salvage", opts.file, "--planner")).takes[0].defects[0]).toMatchObject({
      t0: 1,
      t1: 2,
      severity: "major",
    });
    expect(bodies).toHaveLength(2);
    vi.stubEnv("MULTIX_JOB_OUTPUT", "1");
    vi.stubEnv("MULTIX_OUTPUT_DIR", file("out"));
    const hosted = await invoke("defects", ...args.slice(1));
    const full = JSON.parse(fs.readFileSync(file("out/video-qa.json"), "utf8"));
    expect(hosted.qa.key).toEqual(full.key);
    expect(full.ranges[1].scores.motion).toHaveProperty("probabilities");
    expect(full.usage.requests).toBe(2);
    expect(bodies).toHaveLength(4);
  });

  it("retains coarse evidence and discloses missing refinement when the provider fails", async () => {
    const bodies: Body[] = [];
    const opts = options("test.mp4", bodies, true);
    const result = await judgeVideo({
      ...opts,
      fetch: async (url, init) => {
        if (bodies.length) throw new Error("network error");
        if (!opts.fetch) throw new Error("Expected an injected fetch");
        return opts.fetch(url, init);
      },
    });
    expect(result.refinement_error).toBe("provider");
    expect(result.usage.requests).toBe(1);
    expect(result.ranges.map((r) => r.decision)).toEqual(["keep", "reject"]);
  });

  it("uses video duration rather than the longer audio and skips a second call on clean input", async () => {
    const bodies: Body[] = [];
    const run = await judgeVideo(options("sound.mp4", bodies, false));
    expect(bodies).toHaveLength(1);
    expect(bodies[0].model).toBe("gemini-decision-2");
    expect(bodies[0].input.map((i) => i.type)).toContain("video");
    expect(bodies[0].input.filter((i) => i.type === "image")).toHaveLength(1);
    expect(JSON.stringify(bodies[0])).not.toContain("sensitive");
    expect(run).toMatchObject({
      duration_s: 2,
      fps: 24,
      usage: { requests: 1, input_tokens: 1000 },
    });
    expect(run.ranges).toHaveLength(2);
    expect(run.ranges[0].scores.audio).toBeDefined();
    expect(run.ranges[0].scores.prompt_adherence).toBeDefined();
    expect(run.ranges.every((r) => r.verified && r.decision === "keep")).toBe(true);
  });

  it("sends source frames only from the suspect second, with a bounded second request", async () => {
    const bodies: Body[] = [];
    const run = await judgeVideo(options("test.mp4", bodies, true));
    expect(bodies).toHaveLength(2);
    expect(run.usage).toMatchObject({ requests: 2, input_tokens: 2000, output_tokens: 0 });
    expect(run.usage.cost_usd).toBeCloseTo(0.0002, 8);
    expect(run.ranges[0].scores.audio).toBeUndefined();
    expect(run.ranges[0]).toMatchObject({ start_s: 0, end_s: 1, decision: "keep" });
    expect(run.ranges).toHaveLength(5);
    expect(run.ranges[1]).toMatchObject({ start_s: 1, end_s: 1.25, decision: "reject" });
    expect(run.ranges[2]).toMatchObject({ start_s: 1.25, decision: "keep" });
    expect(run.ranges.at(-1)?.end_s).toBe(2);
    const times = run.ranges.flatMap((r) => r.sample_times_s ?? []);
    expect(times).toHaveLength(12);
    expect(times.every((t) => t >= 1 && t < 2)).toBe(true);
    const images = bodies[1].input.filter((p) => p.type === "image");
    expect(images.length).toBe(times.length + 1);
    expect(images.every((p) => p.type === "image" && p.data?.startsWith("/9j/"))).toBe(true);
    expect(JSON.stringify(run)).not.toMatch(/\/9j\/|sensitive|unit-test|reference.jpg/);
  });

  it("preserves the coarse veto without adaptive sampling and rejects non-image references up front", async () => {
    const bodies: Body[] = [];
    const opts = options("test.mp4", bodies, true);
    const run = await judgeVideo({ ...opts, adaptive: false });
    expect(run.ranges.map((r) => r.decision)).toEqual(["keep", "reject"]);
    expect(run.ranges[1].sample_times_s).toBeUndefined();
    await expect(judgeVideo({ ...opts, references: [file("test.mp4")] })).rejects.toThrow(
      /references/,
    );
    expect(bodies).toHaveLength(1);
  });
});
