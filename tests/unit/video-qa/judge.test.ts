import { describe, expect, it } from "vitest";
import type { DecisionAnswer, DecisionQuestion } from "../../../src/providers/gemini/decisions.js";
import { windows } from "../../../src/video-qa/frames.js";
import { filmQuestions, judgeVideo, validatePreset } from "../../../src/video-qa/judge.js";
import { assess, reconcile } from "../../../src/video-qa/scoring.js";

const rubric = filmQuestions({ preset: "anime" });
const span = { start_s: 1, end_s: 3 };
const grade = (choice: string, confidence = 1): DecisionAnswer => ({
  type: "choice",
  choice,
  probabilities: { clean: 0, minor: 0, major: 0, unknown: 0, na: 0, [choice]: confidence },
  confidence,
});
const clean = Object.fromEntries(Object.keys(rubric).map((id) => [id, grade("clean")]));
const scored = (overrides: Record<string, DecisionAnswer>) =>
  assess(span, rubric, { ...clean, ...overrides });

describe("film rubric", () => {
  it("focuses each preset while retaining the independent safety checks", () => {
    const styles = ["cinematic", "anime", "action", "dialogue", "product"].map((preset) => {
      const q = filmQuestions({ preset });
      expect(Object.keys(q)).toEqual(Object.keys(rubric));
      expect(q.prompt_adherence).toBeUndefined();
      return JSON.stringify(q);
    });
    expect(new Set(styles).size).toBe(5);
    const q = filmQuestions({ preset: "anime", prompt: "a walk", action: "turns right" });
    expect(q.prompt_adherence).toBeDefined();
    expect(q.action.type).toBe("noul");
  });

  it("supports project-specific questions without allowing replacement of the vetoes", () => {
    const custom = {
      linework: {
        type: "score",
        instructions: "Rate line quality",
        criteria: ["poor", "good", "excellent"],
      },
      palette: { type: "choice", instructions: "Palette?", criteria: { warm: "", cool: "" } },
      color: { type: "noul", instructions: "Is the object blue?" },
    } satisfies Record<string, DecisionQuestion>;
    const all = filmQuestions({ preset: "zuey", custom });
    const range = assess(
      span,
      all,
      {
        ...clean,
        linework: {
          type: "score",
          score: 1.5,
          probabilities: { 0: 0, 1: 0.5, 2: 0.5 },
          confidence: 0.8,
          legend: { 0: "poor", 1: "good", 2: "excellent" },
        },
        palette: {
          type: "choice",
          choice: "cool",
          probabilities: { warm: 0.2, cool: 0.8 },
          confidence: 0.8,
        },
        color: { type: "noul", noul: 0.9, confidence: 0.9 },
      },
      custom,
    );
    expect(range.scores.linework.value).toBe(7.5);
    expect(range.scores.palette.probabilities).toEqual({ warm: 0.2, cool: 0.8 });
    expect(range.score).toBeCloseTo((110 + 7.5 + 9) / 13, 4);
    expect(() => validatePreset("zuey")).toThrow(/rubric/);
    expect(() => validatePreset("anime", { anatomy: custom.color })).toThrow(/Reserved/);
    expect(() => validatePreset("custom", {})).toThrow();
    expect(() =>
      validatePreset("custom", { arbitrary: { ...custom.linework, criteria: ["one"] } }),
    ).toThrow();
  });

  it("vetoes a single major fault despite a high mean, and keeps probability evidence", () => {
    const r = scored({ anatomy: grade("major") });
    expect(r.score).toBeGreaterThan(9);
    expect(r.decision).toBe("reject");
    expect(r.defects).toEqual([{ ...span, type: "anatomy", probability: 1, severity: "major" }]);
    expect(r.scores.anatomy.probabilities?.major).toBe(1);
    expect(scored({ audio: grade("minor") }).decision).toBe("trim");
    expect(scored({ anatomy: grade("na") })).toMatchObject({ decision: "keep", score: 10 });
  });

  it("routes uncertain, unknown and contradictory evidence to review", () => {
    expect(scored({ composition: grade("unknown") }).decision).toBe("review");
    expect(scored({ motion: grade("major", 0.71) }).decision).toBe("review");
    expect(scored({ motion: grade("clean", 0.6) }).decision).toBe("review");
    expect(
      scored(Object.fromEntries(Object.keys(rubric).map((k) => [k, grade("na")]))).decision,
    ).toBe("review");
    const bad = scored({ motion: grade("major") });
    const good = scored({});
    expect(reconcile(bad, [good])[0]).toMatchObject({ decision: "review", defects: bad.defects });
    expect(reconcile(bad, [good, bad])).toEqual([good, bad]);
    expect(() => assess(span, rubric, {})).toThrow(/Missing/);
  });

  it("keeps action verification independent of aesthetic merit", () => {
    const q = filmQuestions({ preset: "anime", action: "raises both hands" });
    const action = (noul: number, confidence: number) =>
      assess(span, q, { ...clean, action: { type: "noul", noul, confidence } });
    expect(action(0.98, 0.98)).toMatchObject({ score: 10, verified: true });
    expect(action(0.01, 0.99)).toMatchObject({ score: 10, verified: false });
    expect(action(0.6, 0.6)).toMatchObject({ verified: false, decision: "review" });
    expect(scored({}).verified).toBeUndefined();
  });

  it("keeps the last partial window and refuses oversized batches before a request", async () => {
    expect(windows(4.25, 2)).toEqual([
      { start_s: 0, end_s: 2 },
      { start_s: 2, end_s: 4 },
      { start_s: 4, end_s: 4.25 },
    ]);
    expect(windows(2.1, 0.3)).toHaveLength(7);
    expect(() => windows(65, 2)).toThrow(/32/);
    expect(() => windows(1, 0.01)).toThrow();
    await expect(
      judgeVideo({
        file: "missing.mp4",
        apiKey: "",
        preset: "anime",
        references: [],
        resolution: "medium",
        key: "",
        sha256: "",
        maxCostUsd: 0.03,
        adaptive: true,
        windowSeconds: 2,
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
  });
});
