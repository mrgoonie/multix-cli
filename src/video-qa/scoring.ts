import { ProviderError } from "../core/errors.js";
import type { DecisionAnswer, DecisionQuestion } from "../providers/gemini/decisions.js";
import type { Interval } from "./frames.js";
import type { QaDefect, QaRange, QaScore } from "./types.js";

const MIN_CONFIDENCE = 0.7;
const MAJOR_PROBABILITY = 0.75;
const round = (v: number) => Math.round(v * 10_000) / 10_000;

/** Decision returns independent distributions. A reliable defect is a veto,
 * never a small deduction that many high scores can average away. */
export function assess(
  interval: Interval,
  questions: Record<string, DecisionQuestion>,
  answers: Partial<Record<string, DecisionAnswer>>,
  custom?: Record<string, DecisionQuestion>,
): QaRange {
  const scores: Record<string, QaScore> = {};
  const defects: QaDefect[] = [];
  const merits: number[] = [];
  let uncertain = false;
  let verified: boolean | undefined;
  for (const [id, question] of Object.entries(questions)) {
    const answer = answers[id];
    if (!answer || answer.type !== question.type)
      throw new ProviderError(`Missing or inconsistent QA answer for ${id}`, "gemini");
    const confidence = answer.confidence;
    if (confidence < MIN_CONFIDENCE) uncertain = true;
    let value: number;
    let include = true;
    if (answer.type === "noul") {
      value = answer.noul * 10;
      if (id === "action") {
        include = false;
        verified = confidence >= MIN_CONFIDENCE && answer.noul >= MAJOR_PROBABILITY;
        if (answer.noul > 1 - MAJOR_PROBABILITY && !verified) uncertain = true;
      }
    } else if (answer.type === "score" && question.type === "score") {
      value = (10 * answer.score) / (question.criteria.length - 1);
    } else if (answer.type === "choice") {
      const p = answer.probabilities;
      if (custom && Object.hasOwn(custom, id)) {
        // An arbitrary classification has no inherent order or positive label.
        value = 10 * (p[answer.choice] ?? 0);
        include = false;
      } else {
        value = Math.min(10, 10 * (p.clean ?? 0) + 5 * (p.minor ?? 0));
        if (answer.choice === "unknown") uncertain = true;
        if (answer.choice === "na" || answer.choice === "unknown") include = false;
        if (answer.choice === "major" || answer.choice === "minor") {
          const probability = p[answer.choice] ?? 0;
          const threshold = answer.choice === "major" ? MAJOR_PROBABILITY : MIN_CONFIDENCE;
          if (probability < threshold || confidence < MIN_CONFIDENCE) uncertain = true;
          else defects.push({ ...interval, type: id, severity: answer.choice, probability });
        }
      }
    } else {
      throw new ProviderError(`Invalid QA score for ${id}`, "gemini");
    }
    if (include) {
      merits.push(value);
      if (custom && Object.hasOwn(custom, id) && value < 5) uncertain = true;
    }
    scores[id] = {
      value: round(value),
      confidence,
      probabilities:
        answer.type === "noul" ? { yes: answer.noul, no: 1 - answer.noul } : answer.probabilities,
    };
  }
  const score = merits.length ? round(merits.reduce((sum, v) => sum + v, 0) / merits.length) : 0;
  return {
    ...interval,
    score,
    scores,
    defects,
    ...(verified !== undefined && { verified }),
    decision: defects.some((d) => d.severity === "major")
      ? "reject"
      : uncertain || merits.length === 0
        ? "review"
        : defects.length || score < 7
          ? "trim"
          : "keep",
  };
}

/** Preserve coarse evidence when a later pass fails to locate a confirmed fault. */
export function reconcile(coarse: QaRange, refined: QaRange[]): QaRange[] {
  if (refined.length === 0) return [coarse];
  const conflict = coarse.defects.some(
    (defect) =>
      !refined.some((r) =>
        r.defects.some(
          (d) => d.type === defect.type && (d.severity === "major" || defect.severity === "minor"),
        ),
      ),
  );
  if (conflict) {
    return [
      {
        ...coarse,
        decision: "review",
        sample_times_s: refined.flatMap((r) => r.sample_times_s ?? []),
      },
    ];
  }
  return refined;
}
