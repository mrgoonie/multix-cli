import { expect, it } from "vitest";
import { parseAnalysis } from "../../src/video-analysis/analysis-document.js";
import type { SegmentFilter } from "../src/library/analysis-store.js";
import { D1AnalysisStore } from "../src/library/d1-analysis-store.js";
import { analysisD1 } from "./analysis-d1.js";

function report(summary: string, count = 1, padding = "") {
  return parseAnalysis({
    summary,
    generation: { provider: "video", model: "v1", prompt: "Mưa" },
    analyzer: { model: "review", analyzed_at: "2026-01-01T00:00:00Z" },
    segments: Array.from({ length: count }, (_, i) => ({
      start_s: i,
      end_s: i + 1,
      description: `Cảnh ${i} ${padding}`,
      tags: ["máy"],
      verdict: i % 2 ? "minor" : "pass",
      issues: [{ type: "motion", at_s: i + 0.5, note: `Lắc ${padding}` }],
    })),
  });
}

const files = ["b", "a"].map((assetId) => ({
  assetId,
  version: 1,
  name: "Rừng.mp4",
  projectName: null,
  searchText: "rung.mp4",
}));

it("round-trips 300 ranges across D1 chunks and pages matching ranges in file order", async () => {
  const store = new D1AnalysisStore(await analysisD1(), "owner");
  const analysis = report("long", 300, "火".repeat(980));
  const source = { assetId: "b", version: 1, createdAt: 2, analysis };
  await store.put(source);
  await store.put({ assetId: "a", version: 1, createdAt: 1, analysis: report("short") });
  expect(await store.get("b", 1)).toEqual(analysis);

  const filter: SegmentFilter = {
    q: "canh may lac mua rung",
    verdicts: ["pass"],
    minSeconds: 1,
    provider: "video",
    model: "v1",
    offset: 149,
    limit: 2,
  };
  expect(await store.count(filter, files)).toBe(151);
  const page = await store.search(filter, files);
  expect(page.map((s) => [s.assetId, s.position])).toEqual([
    ["b", 298],
    ["a", 0],
  ]);
  await store.put({ ...source, analysis: report("shorter") });
  expect(await store.count(filter, files)).toBe(2);
});

it("rolls back a failed replacement and isolates the same file version across accounts", async () => {
  const db = await analysisD1();
  const first = new D1AnalysisStore(db, "first");
  const second = new D1AnalysisStore(db, "second");
  const source = { assetId: "b", version: 1, createdAt: 1, analysis: report("original") };
  await first.put(source);
  await first.put({ ...source, version: 2, analysis: report("next") });
  await second.put({ ...source, analysis: report("private") });

  // Force the second range to fail after the previous header and ranges were deleted.
  await db
    .prepare("CREATE UNIQUE INDEX one_range ON video_segments (account_id, asset_id, version)")
    .run();
  await expect(first.put({ ...source, analysis: report("replacement", 2) })).rejects.toThrow(
    /UNIQUE|SQLITE_CONSTRAINT/,
  );
  expect(await first.get("b", 1)).toEqual(source.analysis);
  await first.remove("b", 1);
  expect(await first.get("b", 1)).toBeNull();
  expect(await first.search({ limit: 1, offset: 0 }, files)).toEqual([]);
  expect(await first.get("b", 2)).toEqual(report("next"));
  expect(await second.get("b", 1)).toEqual(report("private"));
});
