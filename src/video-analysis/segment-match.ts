/** Finding reusable time ranges. The library server and the local search use the same rules. */

import type { Segment, Verdict } from "./analysis-document.js";

export interface SegmentQuery {
  /** Every word has to be in the description, the tags, the notes, the file name or the prompt. */
  q?: string;
  verdicts?: Verdict[];
  minSeconds?: number;
}

/** Lower case without accents, so that "lua" finds "lửa". */
export const foldText = (value: string): string =>
  value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replaceAll("đ", "d")
    .replaceAll("Đ", "D")
    .toLowerCase();

/** What is searched for one range, beyond the name and the prompt of its video. */
export const segmentText = (segment: Segment): string =>
  foldText(
    [segment.description, ...segment.tags, ...segment.issues.map((issue) => issue.note)].join(" "),
  );

export const queryWords = (q: string | undefined): string[] =>
  foldText(q ?? "")
    .split(/\s+/)
    .filter(Boolean);

export function matchesSegment(segment: Segment, query: SegmentQuery, context = ""): boolean {
  if (query.verdicts?.length && !query.verdicts.includes(segment.verdict)) return false;
  if (segment.end_s - segment.start_s < (query.minSeconds ?? 0)) return false;
  const words = queryWords(query.q);
  if (words.length === 0) return true;
  const text = `${segmentText(segment)} ${foldText(context)}`;
  return words.every((word) => text.includes(word));
}
