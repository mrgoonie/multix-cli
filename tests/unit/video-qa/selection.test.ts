import { expect, it } from "vitest";
import { selectFootage, summarize } from "../../../src/video-qa/selection.js";
import type { QaRange, QaRun } from "../../../src/video-qa/types.js";
import { parseQaRun } from "../../../src/video-qa/validation.js";

function range(start_s: number, end_s: number, extra: Partial<QaRange> = {}): QaRange {
  return {
    start_s,
    end_s,
    decision: "keep",
    score: 8,
    verified: true,
    defects: [],
    scores: { motion: { value: 8, confidence: 1, probabilities: { clean: 1, major: 0 } } },
    ...extra,
  };
}
function evidence(ref: string, ranges: QaRange[]) {
  const run: QaRun = {
    format: "multix.qa/v1",
    key: "a".repeat(64),
    sha256: "0".repeat(64),
    model: "gemini-decision-2",
    preset: "cinematic",
    rubric_version: "film-v1",
    created_at: "2026-01-01T00:00:00.000Z",
    duration_s: 5,
    fps: 24,
    adaptive: false,
    action: "draws sword",
    ranges,
    usage: { input_tokens: 1234, output_tokens: 0, cost_usd: 0.0001234, requests: 1 },
  };
  return { ref, name: ref, run: parseQaRun(run) };
}
it("never joins clean footage across a veto or an unscored gap, even on a high scoring take", () => {
  const files = [
    evidence("a", [
      range(0, 1),
      range(1, 2, {
        score: 10,
        defects: [{ type: "motion", severity: "major", probability: 1, start_s: 1, end_s: 2 }],
      }),
      range(2, 3),
      range(4, 5),
    ]),
  ];
  expect(selectFootage(files, "rank", { min_seconds: 1.5 }).segments).toEqual([]);
  const salvage = selectFootage(files, "salvage", { planner: true });
  expect(salvage.segments.map((s) => [s.start_s, s.end_s])).toEqual([
    [0, 0.916667],
    [2.083333, 2.916667],
    [4.083333, 5],
  ]);
  expect(salvage.takes?.[0]?.defects.map((d) => d.kind)).toEqual(["motion", "unscored"]);
});
it("ranks each take once and flags disputed observations even when a better span exists", () => {
  const a = evidence("a", [
    range(0, 2),
    range(2, 4, { decision: "review" }),
    range(4, 5, { score: 10, verified: false }),
  ]);
  const b = evidence("b", [range(0, 1, { score: 9 }), range(1, 2, { score: 9 })]);
  const result = selectFootage([a, b], "rank", { verified: true, top: 1, planner: true });
  expect(result).toMatchObject({
    matched: 2,
    review_required: true,
    segments: [{ ref: "b", seconds: 2, score: 9 }],
  });
  expect(result.takes?.[0]?.defects.map((d) => d.kind)).toEqual(["review", "unverified"]);
  expect(summarize(a.run, "full")).toBe(a.run);
  expect(summarize(a.run).ranges[0]).not.toHaveProperty("scores");
  expect(summarize(a.run, "standard").ranges[0]).toMatchObject({
    scores: { motion: { value: 8, confidence: 1 } },
  });
});
it("rejects invalid, overlapping, URL-bearing and unexpected data before storage", () => {
  const { run } = evidence("a", [range(0, 2)]);
  for (const delta of [
    { sha256: "bad" },
    { action: "https://example.org" },
    { ranges: [range(0, 2), range(1, 3)] },
    { ranges: [range(0, 6)] },
    { ranges: [range(0, 2, { score: 11 })] },
    { created_at: "yesterday" },
    { token: "unknown" },
    { usage: { ...run.usage, requests: 3 } },
  ]) {
    expect(() => parseQaRun({ ...run, ...delta })).toThrow(/Invalid video QA/);
  }
});
