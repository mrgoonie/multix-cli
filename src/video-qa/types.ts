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
  frame?: {
    time_s: number;
    labels: Record<string, string>;
    decision_labels?: Record<string, string>;
    helium?: { summary: string; answers: Record<string, string> };
  };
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
  hybrid?: {
    audio: "absent" | "present" | "silent";
    frame_questions: string[];
    missing_frames: number;
    frame_error?: "sampling" | "provider";
    helium?: {
      model: "gemini-helium";
      input_tokens: number;
      output_tokens: number;
      cost_usd: number;
    };
    helium_error?: "provider";
    total_cost_usd: number | null;
  };
  ranges: QaRange[];
  usage: { input_tokens: number; output_tokens: 0; cost_usd: number; requests: number };
};
