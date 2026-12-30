/** Pure edit decisions, shared by local reports, REST and MCP. */
import { ValidationError } from "../core/errors.js";
import type { QaRange, QaRun } from "./types.js";
export type Evidence = { ref: string; name: string; run: QaRun };
export type Detail = "compact" | "standard" | "full";

export function detailLevel(level: unknown): Detail {
  if (level === undefined || level === "compact") return "compact";
  if (level === "standard" || level === "full") return level;
  throw new ValidationError("detail must be compact, standard or full");
}
export function summarize(run: QaRun, detail: Detail = "compact") {
  if (detail === "full") return run;
  return {
    key: run.key,
    model: run.model,
    preset: run.preset,
    action: run.action,
    created_at: run.created_at,
    duration_s: run.duration_s,
    usage: run.usage,
    hybrid: run.hybrid,
    refinement_error: run.refinement_error,
    ranges: run.ranges.map(({ scores, sample_times_s, ...range }) =>
      detail === "compact"
        ? range
        : {
            ...range,
            sample_times_s,
            scores: Object.fromEntries(
              Object.entries(scores).map(([k, v]) => [
                k,
                { value: v.value, confidence: v.confidence },
              ]),
            ),
          },
    ),
  };
}

type Interval = { start_s: number; end_s: number };
type Candidate = Interval & { score: number; verified: boolean; decision: "keep" | "trim" };
const round = (n: number) => Math.round(n * 1e6) / 1e6 || 0;
const blocked = (r: QaRange) =>
  r.decision === "review" ||
  r.decision === "reject" ||
  r.defects.some((d) => d.severity === "major");

/** No gap, rejected range, or unobserved action can extend a qualifying span. */
function spans(run: QaRun, verified: boolean, handles: number) {
  const candidates: Candidate[] = [];
  for (const r of run.ranges) {
    if (blocked(r) || (verified && r.verified !== true)) continue;
    const decision = r.decision === "trim" || r.defects.length ? "trim" : "keep";
    const previous = candidates.at(-1);
    if (
      previous &&
      previous.end_s === r.start_s &&
      previous.verified === (r.verified === true) &&
      previous.decision === decision
    ) {
      previous.end_s = r.end_s;
      previous.score = Math.min(previous.score, r.score);
    } else
      candidates.push({
        start_s: r.start_s,
        end_s: r.end_s,
        score: r.score,
        verified: r.verified === true,
        decision,
      });
  }
  const pad = handles / run.fps;
  return candidates
    .map((c) => {
      const start =
        c.start_s + (c.start_s > 0 && !candidates.some((x) => x.end_s === c.start_s) ? pad : 0);
      const end =
        c.end_s -
        (c.end_s < run.duration_s && !candidates.some((x) => x.start_s === c.end_s) ? pad : 0);
      const start_s = round(Math.ceil(start * run.fps - 1e-7) / run.fps);
      const end_s = round(Math.floor(end * run.fps + 1e-7) / run.fps);
      return { ...c, start_s, end_s, seconds: round(end_s - start_s) };
    })
    .filter((s) => s.seconds > 0);
}

/** Feed the existing anime-creator planner the original timeline and its exclusions. */
export function plannerTake({ ref, run }: Evidence, verified = false) {
  const defects: { t0: number; t1: number; severity: string; kind: string }[] = [];
  let cursor = 0;
  const exclude = (t0: number, t1: number, kind: string) => {
    if (t1 > t0) defects.push({ t0, t1, severity: "major", kind });
  };
  for (const r of run.ranges) {
    exclude(cursor, r.start_s, "unscored");
    if (verified && r.verified !== true) exclude(r.start_s, r.end_s, "unverified");
    else if (blocked(r))
      exclude(
        r.start_s,
        r.end_s,
        r.defects.find((d) => d.severity === "major")?.type ?? r.decision,
      );
    else {
      if (r.decision === "trim" && !r.defects.length)
        defects.push({ t0: r.start_s, t1: r.end_s, severity: "minor", kind: "trim" });
      for (const d of r.defects)
        defects.push({ t0: d.start_s, t1: d.end_s, severity: d.severity, kind: d.type });
    }
    cursor = r.end_s;
  }
  exclude(cursor, run.duration_s, "unscored");
  return { id: ref, clip: ref, duration: run.duration_s, fps: run.fps, defects };
}

export interface EditOptions {
  min_seconds?: number;
  top?: number;
  handle_frames?: number;
  verified?: boolean;
  planner?: boolean;
}
export function selectFootage(
  files: Evidence[],
  op: "salvage" | "rank" | "search",
  opts: EditOptions = {},
) {
  const {
    min_seconds: min = 0,
    top = 20,
    handle_frames: handles = op === "salvage" ? 2 : 0,
  } = opts;
  if (
    !Number.isFinite(min) ||
    min < 0 ||
    min > 86400 ||
    !Number.isInteger(top) ||
    top < 1 ||
    top > 200 ||
    !Number.isInteger(handles) ||
    handles < 0 ||
    handles > 120
  )
    throw new ValidationError("Expected min_seconds 0–86400, top 1–200 and handle_frames 0–120");
  const ranked = files.flatMap((file) => {
    const rows = spans(file.run, op === "search" || !!opts.verified, handles)
      .filter((s) => s.seconds >= min)
      .map((s) => ({
        ref: file.ref,
        name: file.name,
        key: file.run.key,
        preset: file.run.preset,
        action: file.run.action,
        ...s,
      }));
    return op === "rank" ? rows.sort(compare).slice(0, 1) : rows;
  });
  if (op !== "salvage") ranked.sort(compare);
  return {
    segments: ranked.slice(0, top),
    matched: ranked.length,
    review_required: files.some((f) => f.run.ranges.some((r) => r.decision === "review")),
    ...(opts.planner
      ? { takes: files.map((file) => plannerTake(file, op === "search" || !!opts.verified)) }
      : {}),
  };
}
function compare(
  a: Candidate & { seconds: number; ref: string },
  b: Candidate & { seconds: number; ref: string },
) {
  return (
    Number(a.decision === "trim") - Number(b.decision === "trim") ||
    b.score - a.score ||
    b.seconds - a.seconds ||
    a.ref.localeCompare(b.ref) ||
    a.start_s - b.start_s
  );
}
