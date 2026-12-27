/** Reject malformed uploads and reports containing extra fields or remote credentials. */
import { ValidationError } from "../core/errors.js";
import {
  HELIUM_MAX_INPUT_TOKENS,
  HELIUM_MAX_OUTPUT_TOKENS,
  heliumCostUsd,
} from "./helium-price.js";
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
export function combinedCost(run: QaRun, hybrid: NonNullable<QaRun["hybrid"]>) {
  return run.refinement_error === "provider" ||
    hybrid.frame_error === "provider" ||
    (hybrid.helium_error && !hybrid.helium)
    ? null
    : run.usage.cost_usd + (hybrid.helium?.cost_usd ?? 0);
}

export function parseQaRun(raw: unknown): QaRun {
  fields(
    raw,
    "format key sha256 model preset rubric_version created_at duration_s fps adaptive refinement_error action ranges usage hybrid",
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
      between(u.requests, 1, run.hybrid ? (run.adaptive ? 58 : 33) : 2) &&
      Number.isInteger(u.input_tokens) &&
      between(u.input_tokens, 0, 262144 * u.requests) &&
      u.output_tokens === 0 &&
      between(u.cost_usd, 0, run.hybrid ? 2 : 1),
    "usage",
  );
  check(Array.isArray(run.ranges) && run.ranges.length > 0 && run.ranges.length <= 128, "ranges");
  const h = run.hybrid;
  if (h !== undefined) {
    fields(
      h,
      "audio frame_questions missing_frames frame_error helium helium_error total_cost_usd",
    );
    check(
      ["present", "absent", "silent"].includes(h.audio) &&
        Array.isArray(h.frame_questions) &&
        h.frame_questions.length <= 8 &&
        new Set(h.frame_questions).size === h.frame_questions.length &&
        h.frame_questions.every(
          (k) =>
            typeof k === "string" &&
            /^[a-zA-Z0-9_-]{1,64}$/.test(k) &&
            !Object.hasOwn(Object.prototype, k),
        ) &&
        Number.isInteger(h.missing_frames) &&
        between(h.missing_frames, 0, run.ranges.length) &&
        (h.frame_error === undefined ||
          (h.missing_frames > 0 && ["provider", "sampling"].includes(h.frame_error))) &&
        (h.helium_error === undefined || h.helium_error === "provider"),
      "hybrid",
    );
    const usage = h.helium;
    if (usage !== undefined) {
      fields(usage, "model input_tokens output_tokens cost_usd");
      check(
        usage.model === "gemini-helium" &&
          Number.isInteger(usage.input_tokens) &&
          between(usage.input_tokens, 0, HELIUM_MAX_INPUT_TOKENS) &&
          Number.isInteger(usage.output_tokens) &&
          between(usage.output_tokens, 0, HELIUM_MAX_OUTPUT_TOKENS) &&
          usage.cost_usd === heliumCostUsd(usage.input_tokens, usage.output_tokens),
        "Helium usage",
      );
    }
    check(h.total_cost_usd === combinedCost(run, h), "hybrid cost");
  }
  let prev = 0;
  let reviewed = 0;
  let observed = 0;
  for (const r of run.ranges) {
    fields(r, "start_s end_s score decision scores defects verified sample_times_s frame");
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
    if (r.frame !== undefined) {
      const f = r.frame;
      fields(f, "time_s labels decision_labels helium");
      check(h && between(f.time_s, r.start_s, r.end_s) && f.time_s < r.end_s, "frame timestamp");
      const valid = (labels: Record<string, string>) =>
        labels &&
        typeof labels === "object" &&
        !Array.isArray(labels) &&
        Object.entries(labels).every(
          ([k, v]) =>
            h.frame_questions.includes(k) &&
            typeof v === "string" &&
            Object.hasOwn(r.scores[k]?.probabilities ?? {}, v),
        );
      check(
        valid(f.labels) && Object.keys(f.labels).length === h.frame_questions.length,
        "frame labels",
      );
      if (f.decision_labels !== undefined)
        check(
          valid(f.decision_labels) &&
            Object.keys(f.decision_labels).length === h.frame_questions.length,
          "Decision labels",
        );
      observed++;
      if (f.helium !== undefined) {
        fields(f.helium, "summary answers");
        const { summary, answers } = f.helium;
        check(
          h.helium &&
            !h.helium_error &&
            ++reviewed <= 6 &&
            typeof summary === "string" &&
            summary.trim() &&
            summary.length <= 240 &&
            !/\p{Cc}|:\/\/|\b(?:www\.|data:|file:)|[?&](?:key|token|signature)=/iu.test(summary) &&
            valid(answers) &&
            Object.entries(answers).every(([k, v]) => f.labels[k] === v),
          "Helium evidence",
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
  if (h?.frame_questions.length)
    check(observed + h.missing_frames === run.ranges.length, "frame coverage");
  check(
    new TextEncoder().encode(JSON.stringify(run)).byteLength <= QA_MAX_BYTES,
    "size (max 256 KiB)",
  );
  return run;
}
