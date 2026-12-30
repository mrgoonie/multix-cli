/** Recorded audio via https://aistudio.google.com/docs/transcribe?generate-content=true */
import { ProviderError } from "../../core/errors.js";

export const GEMINI_TRANSCRIBE_MODEL = "gemini-transcribe-1";
export const GEMINI_LIVE_TRANSCRIBE_MODELS = [
  "gemini-transcribe-live-1",
  "gemini-3.5-transcribe-live",
];

interface WordTiming {
  word: string;
  startOffset: string;
  endOffset: string;
}

interface TranscriptionPart {
  text?: string;
  audioTranscription?: { text?: string; words?: WordTiming[] };
}

/** The same text can appear on both the part and its annotation. Keep one copy per turn. */
export function extractTranscription(
  result: { candidates?: { finishReason?: string; content?: { parts?: TranscriptionPart[] } }[] },
  json: boolean,
): { response: string; words?: WordTiming[] } {
  const candidate = result.candidates?.[0];
  if (candidate?.finishReason && candidate.finishReason !== "STOP") {
    throw new ProviderError(`Transcription stopped early (${candidate.finishReason})`, "gemini");
  }
  const turns: string[] = [];
  const words: WordTiming[] = [];
  for (const part of candidate?.content?.parts ?? []) {
    const segment = part.audioTranscription;
    const text = (segment?.text ?? part.text)?.trim();
    if (!text) continue;
    const timings = segment?.words ?? [];
    if (json) {
      for (const word of timings) words.push(word);
      turns.push(text);
    } else {
      const start = timings[0]?.startOffset;
      const end = timings.at(-1)?.endOffset;
      turns.push(start && end ? `[${start} – ${end}] ${text}` : text);
    }
  }
  if (!turns.length) throw new ProviderError("Gemini returned no transcript", "gemini");
  return json ? { response: turns.join(" "), words } : { response: turns.join("\n") };
}
