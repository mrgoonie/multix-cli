/** Reject malformed uploads and reports containing extra fields or remote credentials. */
import { ValidationError } from "../core/errors.js";
import type { QaRun } from "./types.js";

export const QA_MAX_BYTES = 256 * 1024;
export const KEY = /^[a-f0-9]{64}$/;
export const PRESET = /^[a-zA-Z0-9_-]{1,48}$/;
const label = /^[a-zA-Z0-9_.:-]{1,80}$/;

function check(ok: unknown, what: string): asserts ok {
  if (!ok) throw new ValidationError(`Invalid video QA ${what}`);
}
function fields(x: unknown, allowed: string) {
  check(
    x &&
      typeof x === "object" &&
      !Array.isArray(x) &&
      Object.keys(x).every((k) => allowed.split(" ").includes(k)),
    "fields",
  );
}
function between(x: number, min: number, max: number) {
  return Number.isFinite(x) && x >= min && x <= max;
}
function probability(x: number) {
  return between(x, 0, 1);
}
export function validateAction(value: unknown): string {
  check(
    typeof value === "string" &&
      value.length <= 200 &&
      value.trim() &&
      !/\p{Cc}|:\/\/|[?&](?:key|token|signature)=/iu.test(value),
    "action",
  );
  return value.trim();
}
export function parseQaRun(raw: unknown): QaRun {
  fields(
    raw,
    "format key sha256 model preset rubric_version created_at duration_s fps adaptive refinement_error action ranges usage",
  );
  const run = raw as QaRun;
  check(
    run.format === "multix.qa/v1" &&
      run.model === "gemini-decision-2" &&
      typeof run.key === "string" &&
      KEY.test(run.key) &&
      typeof run.sha256 === "string" &&
      KEY.test(run.sha256),
    "identity",
  );
  check(
    typeof run.preset === "string" &&
      PRESET.test(run.preset) &&
      typeof run.rubric_version === "string" &&
      label.test(run.rubric_version) &&
      typeof run.created_at === "string" &&
      between(Date.parse(run.created_at), 0, Date.UTC(9999, 11, 31, 23, 59, 59, 999)) &&
      new Date(run.created_at).toISOString() === run.created_at,
    "metadata",
  );
  check(
    between(run.duration_s, 0.000001, 86400) &&
      between(run.fps, 0.01, 1000) &&
      typeof run.adaptive === "boolean",
    "timing",
  );
  if (run.refinement_error !== undefined)
    check(
      run.adaptive && ["sampling", "request_size", "provider"].includes(run.refinement_error),
      "refinement",
    );
  if (run.action !== undefined) check(validateAction(run.action) === run.action, "action");
  const u = run.usage;
  fields(u, "input_tokens output_tokens cost_usd requests");
  check(
    Number.isInteger(u.requests) &&
      between(u.requests, 1, 2) &&
      Number.isInteger(u.input_tokens) &&
      between(u.input_tokens, 0, 262144 * u.requests) &&
      u.output_tokens === 0 &&
      between(u.cost_usd, 0, 1),
    "usage",
  );
  check(Array.isArray(run.ranges) && run.ranges.length > 0 && run.ranges.length <= 128, "ranges");
  let prev = 0;
  for (const r of run.ranges) {
    fields(r, "start_s end_s score decision scores defects verified sample_times_s");
    check(
      between(r.start_s, prev, run.duration_s) &&
        r.start_s >= 0 &&
        r.end_s > r.start_s &&
        between(r.end_s, 0, run.duration_s + 0.000001) &&
        between(r.score, 0, 10) &&
        ["keep", "trim", "reject", "review"].includes(r.decision),
      "range",
    );
    prev = r.end_s;
    check(
      r.verified === undefined || (run.action && typeof r.verified === "boolean"),
      "verification",
    );
    if (r.sample_times_s !== undefined)
      check(
        Array.isArray(r.sample_times_s) &&
          r.sample_times_s.length <= 128 &&
          r.sample_times_s.every((x) => between(x, 0, run.duration_s)),
        "samples",
      );
    check(
      r.scores &&
        typeof r.scores === "object" &&
        !Array.isArray(r.scores) &&
        Object.keys(r.scores).length <= 64,
      "scores",
    );
    for (const [key, s] of Object.entries(r.scores)) {
      fields(s, "value confidence probabilities");
      check(label.test(key) && Number.isFinite(s.value) && probability(s.confidence), "score");
      if (s.probabilities !== undefined) {
        check(
          s.probabilities &&
            typeof s.probabilities === "object" &&
            !Array.isArray(s.probabilities) &&
            Object.entries(s.probabilities).every(
              ([k, p]) => k.length <= 128 && !k.includes("://") && probability(p),
            ),
          "probabilities",
        );
      }
    }
    check(Array.isArray(r.defects) && r.defects.length <= 64, "defects");
    for (const d of r.defects) {
      fields(d, "type start_s end_s severity probability");
      check(
        typeof d.type === "string" &&
          label.test(d.type) &&
          ["minor", "major"].includes(d.severity) &&
          between(d.start_s, r.start_s, r.end_s) &&
          d.end_s > d.start_s &&
          between(d.end_s, r.start_s, r.end_s) &&
          probability(d.probability),
        "defect",
      );
    }
  }
  check(
    new TextEncoder().encode(JSON.stringify(run)).byteLength <= QA_MAX_BYTES,
    "size (max 256 KiB)",
  );
  return run;
}
