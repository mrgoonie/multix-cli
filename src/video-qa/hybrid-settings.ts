import { ValidationError } from "../core/errors.js";
import { DECISION_MAX_COST_USD, type DecisionQuestion } from "../providers/gemini/decisions.js";
import { HELIUM_MAX_COST_USD } from "./helium-price.js";

export function frameRubric(
  hybrid?: boolean,
  names?: string,
  custom?: Record<string, DecisionQuestion>,
) {
  const questions: Record<string, DecisionQuestion> = {};
  if (names === undefined) return questions;
  if (!hybrid) throw new ValidationError("Frame questions require --hybrid");
  for (const name of names.split(",").map((s) => s.trim())) {
    const q = custom && Object.hasOwn(custom, name) ? custom[name] : undefined;
    if (q?.type !== "choice" || Object.hasOwn(questions, name))
      throw new ValidationError(
        "Frame questions must be distinct custom choice IDs from the rubric",
      );
    questions[name] = q;
  }
  return questions;
}

export function qaBudget(adaptive: boolean, hybrid = false, frameQuestions = false) {
  // At most 32 original windows. Refinement replaces up to 8 with up to 4 children each.
  const passes = (adaptive ? 2 : 1) + (hybrid && frameQuestions ? (adaptive ? 56 : 32) : 0);
  return { passes, ceiling: passes * DECISION_MAX_COST_USD + (hybrid ? HELIUM_MAX_COST_USD : 0) };
}
