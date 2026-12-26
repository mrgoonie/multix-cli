/**
 * What an analysis of one video holds: the time ranges an editor can cut out,
 * what each shows and whether it can be used, and how the video was made. The
 * CLI writes it next to the video and the media library keeps it per file
 * version. Runtime-neutral: the Worker checks it with the same code.
 */

import { ValidationError } from "../core/errors.js";
import { redactUrlsInText } from "../core/redact.js";

export const ANALYSIS_FORMAT = "multix.video-analysis/v1";

/** `pass`: use as it is; `minor`: usable after a trim or with a small flaw; `fail`: do not use. */
export const VERDICTS = ["pass", "minor", "fail"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const ISSUE_TYPES = [
  "logic",
  "consistency",
  "visual",
  "motion",
  "audio",
  "prompt_mismatch",
  "other",
] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];

export const MAX_SEGMENTS = 300;
export const MAX_PROMPT_CHARS = 20_000;
export const MAX_PARAMS_CHARS = 8_000;
const MAX_TEXT = 1_000;
const MAX_TAGS = 20;
const MAX_ISSUES = 20;

export interface SegmentIssue {
  type: IssueType;
  at_s: number | null;
  note: string;
}

export interface Segment {
  start_s: number;
  end_s: number;
  description: string;
  tags: string[];
  verdict: Verdict;
  issues: SegmentIssue[];
}

/** How the video was made; null and {} where nobody recorded it. */
export interface Generation {
  provider: string | null;
  model: string | null;
  prompt: string | null;
  params: Record<string, unknown>;
  job_id: string | null;
}

export interface Analyzer {
  model: string;
  /** Frames per second the model looked at. */
  fps: number | null;
  analyzed_at: string;
  input_tokens: number | null;
  output_tokens: number | null;
}

export interface Analysis {
  format: typeof ANALYSIS_FORMAT;
  summary: string;
  segments: Segment[];
  generation: Generation;
  analyzer: Analyzer;
}

const bad = (message: string): never => {
  throw new ValidationError(`Invalid video analysis: ${message}`);
};

function object(value: unknown, name: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    bad(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, name: string, max: number): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > max) bad(`${name} must be a list of at most ${max}`);
  return value as unknown[];
}

const clip = (value: unknown, max = MAX_TEXT): string =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

const optional = (value: unknown, max: number): string | null => clip(value, max) || null;

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

function seconds(value: unknown, name: string): number {
  const n = count(value);
  if (n === null || n > 86_400) bad(`${name} must be a number of seconds`);
  return Math.round((n as number) * 1000) / 1000;
}

function oneOf<T extends string>(value: unknown, values: readonly T[], name: string): T {
  if (!values.includes(value as T)) bad(`${name} must be one of: ${values.join(", ")}`);
  return value as T;
}

function segment(value: unknown, at: number): Segment {
  const raw = object(value, `segments[${at}]`);
  const start = seconds(raw.start_s, `segments[${at}].start_s`);
  const end = seconds(raw.end_s, `segments[${at}].end_s`);
  if (end <= start) bad(`segments[${at}] must end after it starts`);
  return {
    start_s: start,
    end_s: end,
    description: clip(raw.description),
    tags: list(raw.tags, "tags", MAX_TAGS * 2)
      .map((tag) => clip(tag, 60).toLowerCase())
      .filter(Boolean)
      .slice(0, MAX_TAGS),
    verdict: oneOf(raw.verdict, VERDICTS, `segments[${at}].verdict`),
    issues: list(raw.issues, "issues", MAX_ISSUES * 2)
      .slice(0, MAX_ISSUES)
      .map((entry) => {
        const issue = object(entry, "issue");
        return {
          type: ISSUE_TYPES.includes(issue.type as IssueType) ? (issue.type as IssueType) : "other",
          at_s: count(issue.at_s),
          note: clip(issue.note),
        };
      }),
  };
}

export function parseGeneration(value: unknown): Generation {
  const raw = object(value ?? {}, "generation");
  const params = object(raw.params ?? {}, "generation.params");
  const prompt = typeof raw.prompt === "string" ? raw.prompt : "";
  if (prompt.length > MAX_PROMPT_CHARS) bad(`prompt is over ${MAX_PROMPT_CHARS} characters`);
  const json = redactUrlsInText(JSON.stringify(params));
  if (json.length > MAX_PARAMS_CHARS) bad(`params are over ${MAX_PARAMS_CHARS} characters`);
  return {
    provider: optional(raw.provider, 128),
    model: optional(raw.model, 128),
    // Signed links are credentials: their query goes before the prompt is kept.
    prompt: redactUrlsInText(prompt).trim() || null,
    params: JSON.parse(json),
    job_id: optional(raw.job_id, 128),
  };
}

/**
 * The ranges of a model's answer that can be kept. The answer is paid for, so
 * one bad range is left out, and an unknown verdict counts as `minor`, rather
 * than losing the rest.
 */
export function usableSegments(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((entry) => {
      const raw = entry as Record<string, unknown> | null;
      if (!raw || typeof raw !== "object") return [];
      const start = count(raw.start_s);
      const end = count(raw.end_s);
      if (start === null || end === null || end - start < 0.001 || end > 86_400) return [];
      const verdict = VERDICTS.includes(raw.verdict as Verdict) ? raw.verdict : "minor";
      const issues = Array.isArray(raw.issues) ? raw.issues : [];
      return [
        {
          ...raw,
          verdict,
          tags: Array.isArray(raw.tags) ? raw.tags.slice(0, MAX_TAGS) : [],
          issues: issues.filter((i) => i && typeof i === "object").slice(0, MAX_ISSUES),
        },
      ];
    })
    .slice(0, MAX_SEGMENTS);
}

/** Check and normalise an analysis from a model, a file or a client; segments come back in order. */
export function parseAnalysis(value: unknown): Analysis {
  const raw = object(value, "analysis");
  const segments = list(raw.segments, "segments", MAX_SEGMENTS).map(segment);
  if (segments.length === 0) bad("there are no segments");
  const analyzer = object(raw.analyzer, "analyzer");
  const model = clip(analyzer.model, 128);
  if (!model) bad("analyzer.model is missing");
  const at = Date.parse(String(analyzer.analyzed_at));
  return {
    format: ANALYSIS_FORMAT,
    summary: clip(raw.summary, 4_000),
    segments: segments.sort((a, b) => a.start_s - b.start_s || a.end_s - b.end_s),
    generation: parseGeneration(raw.generation),
    analyzer: {
      model,
      fps: count(analyzer.fps),
      analyzed_at: new Date(Number.isNaN(at) ? Date.now() : at).toISOString(),
      input_tokens: count(analyzer.input_tokens),
      output_tokens: count(analyzer.output_tokens),
    },
  };
}
