/** Portable QA record. Times are in the original file, end-exclusive. */
export type QaDecision = "keep" | "trim" | "reject" | "review";
export type QaScore = {
  value: number;
  confidence: number;
  probabilities?: Record<string, number>;
};
export type QaDefect = {
  type: string;
  start_s: number;
  end_s: number;
  severity: "minor" | "major";
  probability: number;
};
export type QaRange = {
  start_s: number;
  end_s: number;
  score: number;
  decision: QaDecision;
  scores: Record<string, QaScore>;
  defects: QaDefect[];
  verified?: boolean;
  sample_times_s?: number[];
};
export type QaRun = {
  format: "multix.qa/v1";
  key: string;
  sha256: string;
  model: "gemini-decision-2";
  preset: string;
  rubric_version: string;
  created_at: string;
  duration_s: number;
  fps: number;
  adaptive: boolean;
  refinement_error?: "sampling" | "request_size" | "provider";
  action?: string;
  ranges: QaRange[];
  usage: { input_tokens: number; output_tokens: 0; cost_usd: number; requests: number };
};
