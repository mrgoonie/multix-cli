/** Gemini Decisions REST API. No Node or environment dependencies. */
import { ConfigError, ProviderError, ValidationError } from "../../core/errors.js";
import { type FetchLike, fetchJson } from "../../core/fetch-json.js";

export const DECISIONS_URL = "https://generativelanguage.googleapis.com/v1beta/decisions";
export const DEFAULT_DECISION_MODEL = "gemini-decision-2";
export const DECISION_MODELS = [DEFAULT_DECISION_MODEL, "gemini-decision-1"] as const;
// https://aistudio.google.com/docs/pricing#gemini-decision-2
// Both models charge for shared input once plus the questions, with zero output tokens.
export const DECISION_USD_PER_MILLION = 0.1;
export const DECISION_MAX_INPUT_TOKENS = 262_144;
// Divide by an integer so a limit exactly equal to the ceiling is accepted.
const TOKENS_PER_USD = 1_000_000 / DECISION_USD_PER_MILLION;
export const DECISION_MAX_COST_USD = DECISION_MAX_INPUT_TOKENS / TOKENS_PER_USD;

export type DecisionResolution = "low" | "medium" | "high";
export type DecisionInput =
  | { type: "text"; text: string }
  | {
      type: "image" | "audio" | "video" | "document";
      mime_type: string;
      data?: string;
      uri?: string;
      resolution?: DecisionResolution;
    };

export type DecisionQuestion =
  | {
      type: "noul";
      instructions: string;
      criteria?: { true_description?: string; false_description?: string };
    }
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] };

export type DecisionAnswer =
  | { type: "noul"; confidence: number; noul: number }
  | { type: "choice"; confidence: number; choice: string; probabilities: Record<string, number> }
  | {
      type: "score";
      confidence: number;
      /** Expected value on the zero-based scale, not a discrete level. */
      score: number;
      probabilities: Record<string, number>;
      legend: Record<string, string>;
    };

export interface DecisionResult {
  model: string;
  answers: Record<string, DecisionAnswer>;
  usage: {
    total_input_tokens: number;
    total_output_tokens?: number;
    total_tokens?: number;
    input_tokens_by_modality?: { modality: string; tokens: number }[];
  };
  /** Paid-tier list price for reported usage. The free tier may pay less. */
  costUsd: number;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function validateDecisionModel(model: string): void {
  if (!DECISION_MODELS.some((id) => id === model)) {
    throw new ValidationError(`Expected a Decisions model: ${DECISION_MODELS.join(" or ")}`);
  }
}

function validOption(key: string): boolean {
  // 128 Unicode code points also fit within the API's 512-byte UTF-8 limit.
  return (
    key.length > 0 &&
    key.trim() === key &&
    [...key].length <= 128 &&
    !/[\p{Cc}\p{Z}]/u.test(key.replaceAll(" ", ""))
  );
}

/** https://aistudio.google.com/docs/decisions-api#limits */
export function validateDecisionQuestions(
  value: unknown,
): asserts value is Record<string, DecisionQuestion> {
  if (!record(value) || Object.keys(value).length < 1 || Object.keys(value).length > 1000) {
    throw new ValidationError("Expected an object containing 1 to 1000 decision questions");
  }
  for (const [key, q] of Object.entries(value)) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) {
      throw new ValidationError("Question keys must match [A-Za-z0-9_-]{1,64}");
    }
    if (
      !record(q) ||
      !nonempty(q.instructions) ||
      Object.keys(q).some((k) => !["instructions", "type", "criteria"].includes(k))
    ) {
      throw new ValidationError(
        `Question ${key} needs text instructions, type and optional criteria`,
      );
    }
    const c = q.criteria;
    switch (q.type) {
      case "noul":
        if (
          c !== undefined &&
          (!record(c) ||
            Object.entries(c).some(
              ([id, text]) =>
                !["true_description", "false_description"].includes(id) || typeof text !== "string",
            ))
        ) {
          throw new ValidationError(
            `Question ${key}: use true_description and false_description strings`,
          );
        }
        break;
      case "choice":
        if (
          !record(c) ||
          Object.keys(c).length < 2 ||
          Object.keys(c).length > 255 ||
          Object.entries(c).some(([id, text]) => !validOption(id) || typeof text !== "string")
        ) {
          throw new ValidationError(
            `Question ${key}: expected 2 to 255 named choices with string descriptions`,
          );
        }
        break;
      case "score":
        if (!Array.isArray(c) || c.length < 2 || c.length > 255 || !c.every(nonempty)) {
          throw new ValidationError(
            `Question ${key}: expected 2 to 255 ordered, non-empty score levels`,
          );
        }
        break;
      default:
        throw new ValidationError(`Question ${key}: expected type noul, choice or score`);
    }
  }
}

const MIME_TYPES = {
  image: /^image\/(png|jpeg|webp|heic|heif|gif|bmp|tiff)$/,
  audio: /^audio\/(wav|mp3|mpeg|aiff|aac|ogg|flac|m4a|opus|webm|l16|alaw|mulaw)$/,
  video: /^video\/(mp4|mpeg|mov|avi|webm|wmv|x-flv|3gpp)$/,
  document: /^application\/pdf$/,
};

export function validateDecisionResolution(value: string): asserts value is DecisionResolution {
  if (!["low", "medium", "high"].includes(value)) {
    throw new ValidationError("Expected resolution low, medium or high");
  }
}

function validateInput(input: DecisionInput[]): void {
  if (!Array.isArray(input) || !input.length) throw new ValidationError("Expected decision input");
  for (const part of input) {
    if (part?.type === "text") {
      if (!nonempty(part.text)) throw new ValidationError("Expected non-empty decision text");
      continue;
    }
    if (
      !part ||
      !Object.hasOwn(MIME_TYPES, part.type) ||
      !MIME_TYPES[part.type].test(part.mime_type)
    ) {
      throw new ValidationError("Expected a supported image, audio, video or PDF MIME type");
    }
    if (part.resolution !== undefined) {
      if (part.type === "audio") throw new ValidationError("Audio does not accept a resolution");
      validateDecisionResolution(part.resolution);
    }
    if (part.uri !== undefined) {
      if (
        part.data !== undefined ||
        !nonempty(part.uri) ||
        !URL.canParse(part.uri) ||
        new URL(part.uri).protocol !== "https:"
      ) {
        throw new ValidationError("Decision media requires either HTTPS uri or base64 data");
      }
    } else if (
      !nonempty(part.data) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(part.data) ||
      (part.data.endsWith("=") ? part.data.length % 4 !== 0 : part.data.length % 4 === 1)
    ) {
      throw new ValidationError("Expected base64 data for inline decision media");
    }
  }
}

function probability(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

function validAnswer(answer: unknown, q: DecisionQuestion): answer is DecisionAnswer {
  if (!record(answer) || answer.type !== q.type || !probability(answer.confidence)) return false;
  if (q.type === "noul") return probability(answer.noul);
  const keys = Object.keys(q.criteria);
  const probabilities = answer.probabilities;
  if (!record(probabilities) || Object.keys(probabilities).length !== keys.length) return false;
  let sum = 0;
  for (const key of keys) {
    const p = probabilities[key];
    if (!Object.hasOwn(probabilities, key) || !probability(p)) return false;
    sum += p;
  }
  // Published examples round individual probabilities and can total 1.01.
  if (Math.abs(sum - 1) > 0.01 + Number.EPSILON * keys.length) return false;
  if (q.type === "choice") {
    return typeof answer.choice === "string" && Object.hasOwn(q.criteria, answer.choice);
  }
  const legend = answer.legend;
  return (
    typeof answer.score === "number" &&
    answer.score >= 0 &&
    answer.score <= keys.length - 1 &&
    record(legend) &&
    Object.keys(legend).length === keys.length &&
    q.criteria.every((text, i) => legend[i] === text)
  );
}

function tokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validUsage(usage: unknown): usage is DecisionResult["usage"] {
  if (
    !record(usage) ||
    !tokenCount(usage.total_input_tokens) ||
    usage.total_input_tokens > DECISION_MAX_INPUT_TOKENS ||
    (usage.total_output_tokens !== undefined && usage.total_output_tokens !== 0) ||
    (usage.total_tokens !== undefined && usage.total_tokens !== usage.total_input_tokens)
  ) {
    return false;
  }
  const byModality = usage.input_tokens_by_modality;
  return (
    byModality === undefined ||
    (Array.isArray(byModality) &&
      byModality.every(
        (item) => record(item) && nonempty(item.modality) && tokenCount(item.tokens),
      ))
  );
}

export async function decide(request: {
  apiKey: string;
  input: DecisionInput[];
  questions: Record<string, DecisionQuestion>;
  model?: string;
  fetch?: FetchLike;
}): Promise<DecisionResult> {
  const { apiKey, input, questions, model = DEFAULT_DECISION_MODEL } = request;
  validateDecisionModel(model);
  validateDecisionQuestions(questions);
  validateInput(input);
  if (!nonempty(apiKey)) throw new ConfigError("Gemini Decisions requires an API key");
  const result = await fetchJson<unknown>({
    url: DECISIONS_URL,
    method: "POST",
    headers: { "x-goog-api-key": apiKey },
    body: { model, input, questions },
    timeoutMs: 300_000,
    fetch: request.fetch,
  });
  if (
    !record(result) ||
    !record(result.answers) ||
    Object.keys(result.answers).length !== Object.keys(questions).length
  ) {
    throw new ProviderError("Gemini Decisions returned an incomplete answer map", "gemini");
  }
  const answers: Record<string, DecisionAnswer> = Object.create(null);
  for (const [key, question] of Object.entries(questions)) {
    const answer = result.answers[key];
    if (!Object.hasOwn(result.answers, key) || !validAnswer(answer, question)) {
      throw new ProviderError(`Invalid Gemini Decisions answer for ${key}`, "gemini");
    }
    answers[key] = answer;
  }
  const usage = result.usage;
  if (!validUsage(usage)) throw new ProviderError("Invalid Gemini Decisions token usage", "gemini");
  return {
    model,
    answers,
    usage,
    costUsd: usage.total_input_tokens / TOKENS_PER_USD,
  };
}
