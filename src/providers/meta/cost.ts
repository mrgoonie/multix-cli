/**
 * Pre-flight price of `multix meta` commands (runtime-neutral, no network).
 *
 * Meta's pay-as-you-go list prices (META_PRICING_LINK, checked META_VERIFIED_AT):
 * - Muse Image 2 / 1: $0.01 per image returned. Proven ceiling (n images).
 * - Muse Video 2: $0.08 per second generated (the request's duration) plus
 *   $0.08 per second of input video (reference or previous video).
 * - Muse Voice Transcribe: $0.18 per hour of audio, whole seconds.
 * - SAM 3.1: $2.50 per 1,000 images; $0.20 per 1,000 video frames, at least 50.
 */

import type { CostEstimate } from "../../budget/cost-estimate.js";
import {
  META_PRICES,
  META_PRICING_LINK,
  META_PROVIDER,
  META_VERIFIED_AT,
  META_VIDEO_DURATION,
} from "./models.js";

export type MetaPricedCommand =
  | "meta image"
  | "meta edit"
  | "meta video"
  | "meta transcribe"
  | "meta segment";

export const META_PRICED_COMMANDS: readonly MetaPricedCommand[] = [
  "meta image",
  "meta edit",
  "meta video",
  "meta transcribe",
  "meta segment",
];

export interface MetaEstimateInput {
  command: MetaPricedCommand;
  model: string;
  options: Record<string, unknown>;
  /** Length of the local input audio (`meta transcribe`), measured by the caller. */
  audioSeconds?: number;
  at?: Date;
}

function str(o: Record<string, unknown>, ...names: string[]): string | undefined {
  for (const n of names) {
    const v = o[n];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return undefined;
}

function list(v: unknown): unknown[] {
  return Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v];
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

export function estimateMetaCost(input: MetaEstimateInput): CostEstimate {
  const at = input.at ?? new Date();
  const out: CostEstimate = {
    status: "unknown",
    currency: "USD",
    provider: META_PROVIDER,
    model: input.model,
    low_usd: null,
    expected_usd: null,
    high_usd: null,
    upper_bound: "none",
    text: { characters: 0, nfc_characters: 0, utf8_bytes: 0, utf16_units: 0 },
    units: {},
    assumptions: [],
    at: at.toISOString(),
  };
  const unknown = (reason: string, detail: string): CostEstimate => ({ ...out, reason, detail });
  const assumptions = [`Meta list price checked ${META_VERIFIED_AT} (${META_PRICING_LINK}).`];
  const done = (
    low: number,
    high: number,
    proven: boolean,
    units: CostEstimate["units"],
    extra: string[] = [],
  ): CostEstimate => ({
    ...out,
    status: "estimated",
    low_usd: round(low),
    expected_usd: round(high),
    high_usd: round(high),
    upper_bound: proven ? "proven" : "estimated",
    units,
    assumptions: [...assumptions, ...extra],
  });
  const o = input.options;

  switch (input.command) {
    case "meta image":
    case "meta edit": {
      if (!/^muse-image-/.test(input.model)) {
        return unknown(
          "no_price",
          `multix has no Meta price for ${input.model}; see ${META_PRICING_LINK}`,
        );
      }
      const n = Number(str(o, "count", "n") ?? 1);
      if (!Number.isInteger(n) || n < 1 || n > 10) {
        return unknown("missing_input", "--count must be an integer from 1 to 10");
      }
      return done(META_PRICES.image * n, META_PRICES.image * n, true, {
        output_images: { low: n, expected: n, high: n },
      });
    }
    case "meta video": {
      if (!/^muse-video-/.test(input.model)) {
        return unknown(
          "no_price",
          `multix has no Meta price for ${input.model}; see ${META_PRICING_LINK}`,
        );
      }
      const raw = str(o, "duration");
      let low: number;
      let high: number;
      const extra: string[] = [];
      let proven = true;
      if (raw === undefined) {
        low = high = META_VIDEO_DURATION.default;
        extra.push(`--duration not set: Meta's default ${META_VIDEO_DURATION.default} s.`);
      } else if (raw === "auto") {
        low = META_VIDEO_DURATION.min;
        high = META_VIDEO_DURATION.max;
        proven = false;
        extra.push(
          `--duration auto: the model picks ${META_VIDEO_DURATION.min}-${META_VIDEO_DURATION.max} s (some models allow more).`,
        );
      } else {
        const d = Number(raw);
        if (!Number.isInteger(d) || d < META_VIDEO_DURATION.min || d > META_VIDEO_DURATION.max) {
          return unknown(
            "missing_input",
            `--duration must be a whole number from ${META_VIDEO_DURATION.min} to ${META_VIDEO_DURATION.max}, or auto`,
          );
        }
        low = high = d;
      }
      const inputVideos =
        list(o.refVideo ?? o["ref-video"]).length +
        (str(o, "previousVideo", "previous-video") ? 1 : 0);
      if (inputVideos > 0) {
        // All input video in a request is at most 30 s in total.
        proven = false;
        high += META_VIDEO_DURATION.max;
        extra.push(
          `Input video is billed at $${META_PRICES.videoSecond}/s; its length is not read before the run, so the high end adds the 30 s maximum and the low end none.`,
        );
      }
      return done(
        META_PRICES.videoSecond * low,
        META_PRICES.videoSecond * high,
        proven,
        { output_video_seconds: { low, expected: high, high } },
        extra,
      );
    }
    case "meta transcribe": {
      if (!/^muse-voice-transcribe-/.test(input.model)) {
        return unknown(
          "no_price",
          `multix has no Meta price for ${input.model}; see ${META_PRICING_LINK}`,
        );
      }
      if (input.audioSeconds === undefined) {
        return unknown(
          "missing_input",
          "the local audio to transcribe (--input); a URL is not measured",
        );
      }
      const s = Math.floor(input.audioSeconds);
      const usd = (META_PRICES.transcribeHour * s) / 3600;
      return done(usd, usd, true, { input_audio_seconds: { low: s, expected: s, high: s } });
    }
    case "meta segment": {
      if (!/^sam-/.test(input.model)) {
        return unknown(
          "no_price",
          `multix has no Meta price for ${input.model}; see ${META_PRICING_LINK}`,
        );
      }
      if (str(o, "video")) {
        return unknown(
          "missing_input",
          `video segmentation is billed per frame ($${META_PRICES.segmentFrame * 1000} per 1,000, at least ${META_PRICES.segmentMinFrames}); multix does not count frames before the run`,
        );
      }
      return done(META_PRICES.segmentImage, META_PRICES.segmentImage, true, {
        requests: { low: 1, expected: 1, high: 1 },
      });
    }
  }
}
