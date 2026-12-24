/** Reads SRT and WebVTT files. */

export interface Cue {
  /** Seconds. */
  start: number;
  speaker: string | null;
  text: string;
}

const TIME = String.raw`(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})`;
const TIMING = new RegExp(String.raw`^\s*${TIME}\s*-->\s*${TIME}`);
const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&nbsp;": " ",
  "&lrm;": "",
  "&rlm;": "",
};

/** The spoken lines in order; empty when the text is not a transcript. */
export function parseTranscript(text: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of text.replace(/^\uFEFF/, "").split(/\r?\n[ \t]*\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const at = lines.findIndex((line) => TIMING.test(line));
    const time = at < 0 ? null : TIMING.exec(lines[at] as string);
    if (!time) continue;
    const [, h = "0", m = "0", s = "0", ms = "0"] = time;
    const raw = lines.slice(at + 1).join("\n");
    const speaker = /<v(?:\.[^\s>]*)?\s+([^>]+)>/.exec(raw)?.[1]?.trim() || null;
    const spoken = raw
      .replace(/<\/?[a-z\d][^>]*>/gi, "")
      .replace(/&(?:amp|lt|gt|nbsp|lrm|rlm);/g, (entity) => ENTITIES[entity] ?? entity)
      .trim();
    if (!spoken) continue;
    const start = Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, "0")) / 1000;
    cues.push({ start, speaker, text: spoken });
  }
  return cues;
}
