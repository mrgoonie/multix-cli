/** Decision questions are independent. Include the full test in each one, never just its key. */
import { ValidationError } from "../core/errors.js";
import { type DecisionQuestion, validateDecisionQuestions } from "../providers/gemini/decisions.js";

export const RUBRIC_VERSION = "film-v1";

const CHECKS = {
  anatomy: "Are visible bodies, faces, fingers and joints structurally plausible for the design?",
  identity:
    "Does each character or product keep its identifying features, including against matching reference images?",
  physics: "Do contact, gravity, weight and collisions obey the established rules of the scene?",
  motion: "Are trajectories and acceleration coherent, without teleportation or skipped poses?",
  continuity: "Do props, wardrobe and spatial relationships persist across motion and cuts?",
  composition:
    "Is the important subject readable and framed without unintended cropping or obstruction?",
  prompt_adherence:
    "Does the visible content respect the supplied generation brief for this moment? Ignore harmless differences in timing.",
  temporal_stability:
    "Are textures, lighting and shapes stable, without unintended flicker or morphing?",
  audio:
    "Is the soundtrack free from unintended glitches, clipping, dropouts and desynchronization?",
  camera: "Is the camera path intentional, without unexplained jolts or perspective breaks?",
  editability:
    "Is the shot usable in an edit, without embedded transitions or interrupted beats that prevent a cut?",
  style:
    "Is the visual treatment consistent with the established design and any supplied style references?",
};

const PRESETS: Record<string, Partial<typeof CHECKS>> = {
  cinematic: {
    style: "Does the image sustain coherent cinematic light, color and depth across the shot?",
  },
  anime: {
    motion:
      "Do poses and spacing read clearly? Allow intentional holds, smears and animation on twos.",
    style:
      "Are linework, shading and character design consistent with the anime references or established artwork?",
  },
  dialogue: {
    audio:
      "Is speech intelligible and synchronized with the visible speaker without unintended gaps or distortion?",
    continuity:
      "Do speaker identity, eyelines and screen direction remain consistent through the exchange?",
  },
  action: {
    physics:
      "Are force, impact, recoil and landing consistent with mass and the established rules of the action?",
    camera:
      "Does the camera preserve the geography and direction of the action during rapid moves?",
  },
  product: {
    identity:
      "Do product geometry, logos and label text stay intact and match the supplied references?",
    composition:
      "Is the featured product legible without unintended cropping, glare or obstructions?",
  },
};

const GRADES = {
  clean: "Meets this check.",
  minor: "A visible or audible flaw is repairable with a trim or small fix.",
  major: "A definite fault makes this moment unusable even if the rest looks excellent.",
  unknown: "Evidence is unclear or insufficient.",
  na: "This check does not apply to the subject or scene.",
};

type Rubric = Record<string, DecisionQuestion>;

export function validatePreset(preset: string, custom?: Rubric): void {
  if (!Object.hasOwn(PRESETS, preset) && (!custom || !/^[a-zA-Z0-9_-]{1,48}$/.test(preset))) {
    throw new ValidationError(
      `Select ${Object.keys(PRESETS).join(", ")} or supply --rubric with a project preset name (1–48 letters, digits, _ or -)`,
    );
  }
  if (!custom) return;
  validateDecisionQuestions(custom);
  if (Object.keys(custom).length > 8)
    throw new ValidationError("A film rubric can add at most 8 questions");
  for (const [id, question] of Object.entries(custom)) {
    if (Object.hasOwn(CHECKS, id) || id === "action" || Object.hasOwn(Object.prototype, id))
      throw new ValidationError(`Reserved film question: ${id}`);
    if (question.type === "noul") continue;
    if (question.type === "choice" && Object.keys(question.criteria).some((k) => k.includes("://")))
      throw new ValidationError("Film choice labels cannot contain links");
    if (Object.keys(question.criteria).length > 10)
      throw new ValidationError(`Use at most 10 levels or options in film question ${id}`);
    if (
      question.type === "choice" &&
      new TextEncoder().encode(JSON.stringify(Object.keys(question.criteria))).byteLength > 128
    )
      throw new ValidationError(`Option keys in film question ${id} exceed 128 bytes in JSON`);
  }
}

export function filmQuestions(options: {
  preset: string;
  custom?: Rubric;
  prompt?: string;
  action?: string;
}): Rubric {
  const { preset, custom, prompt, action } = options;
  validatePreset(preset, custom);
  const checks = { ...CHECKS, ...(Object.hasOwn(PRESETS, preset) ? PRESETS[preset] : {}) };
  const questions: Rubric = {};
  for (const [id, instructions] of Object.entries(checks)) {
    if (id === "prompt_adherence" && !prompt?.trim()) continue;
    questions[id] = { type: "choice", instructions, criteria: GRADES };
  }
  if (action?.trim()) {
    questions.action = {
      type: "noul",
      instructions:
        "Is the requested action directly observable in this interval of the candidate video?",
      criteria: {
        true_description: "The subject visibly performs the action in this interval.",
        false_description:
          "Absent, only implied, only in a reference or brief, or outside this interval.",
      },
    };
  }
  return { ...questions, ...custom };
}
