/**
 * Parse Segment Anything Model (SAM 3.1) output text into frames, objects,
 * boxes and confidence. Runtime-neutral.
 *
 * Grammar (https://dev.meta.ai/docs/sam/reading-segmentation.md):
 *   line   ::= "<" N "f>" record ("," record)*
 *   record ::= OBJECT_ID box mask
 *   box    ::= "<|box;x1=..;y1=..;x2=..;y2=..;w=..;h=..[;c=..]|>"
 *   mask   ::= "<|mask;x=0;y=0[;c=..];data=H,W,ENCpayload|>"
 * The mask payload is base85 and may contain any printable character except
 * the closing "|>", so it is kept as Meta sent it (decode it with
 * `@meta-sam/parser`'s decodeMaskToRaster) together with its height, width
 * and encoding marker ("~" lossless, "!" one_bit).
 */

export interface SamBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Source frame width and height in pixels. */
  w: number;
  h: number;
}

export interface SamMask {
  height: number;
  width: number;
  encoding: "lossless" | "one_bit" | "unknown";
  /** The whole `H,W,ENCpayload` value of `data=`, as sent. */
  data: string;
}

export interface SamObject {
  id: number;
  box: SamBox;
  confidence?: number;
  mask: SamMask;
}

export interface SamFrame {
  frame: number;
  objects: SamObject[];
}

const TOKEN = /<\|(box|mask);(.*?)\|>/gs;

function fields(body: string): Map<string, string> {
  const out = new Map<string, string>();
  // `data=` is last on a mask and its value may hold ';' or '=': split it off first.
  const dataAt = body.indexOf("data=");
  const head = dataAt >= 0 ? body.slice(0, dataAt) : body;
  for (const part of head.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) out.set(part.slice(0, eq), part.slice(eq + 1));
  }
  if (dataAt >= 0) out.set("data", body.slice(dataAt + 5));
  return out;
}

function int(m: Map<string, string>, k: string): number {
  const v = Number(m.get(k));
  if (!Number.isInteger(v)) throw new Error(`SAM output: box field ${k} is not an integer`);
  return v;
}

function parseMask(data: string): SamMask {
  const match = /^(\d+),(\d+),([\s\S])/.exec(data);
  if (!match) throw new Error("SAM output: mask data has no H,W,encoding prefix");
  const marker = match[3];
  return {
    height: Number(match[1]),
    width: Number(match[2]),
    encoding: marker === "~" ? "lossless" : marker === "!" ? "one_bit" : "unknown",
    data,
  };
}

/** Parse one output line (one frame). Throws on text that breaks the grammar. */
export function parseSamLine(line: string): SamFrame {
  const head = /^<(\d+)f>/.exec(line);
  if (!head) throw new Error("SAM output: line does not start with a <Nf> frame marker");
  const frame: SamFrame = { frame: Number(head[1]), objects: [] };
  let rest = line.slice(head[0].length);
  while (rest.length > 0) {
    const idMatch = /^,?(\d+)/.exec(rest);
    if (!idMatch) throw new Error("SAM output: expected an object id");
    rest = rest.slice(idMatch[0].length);
    TOKEN.lastIndex = 0;
    const boxTok = TOKEN.exec(rest);
    if (!boxTok || boxTok.index !== 0 || boxTok[1] !== "box") {
      throw new Error("SAM output: object id is not followed by a box");
    }
    rest = rest.slice(boxTok[0].length);
    // A mask payload can contain "|" but ends at the first "|>" that is
    // followed by a record separator or the end of the line.
    if (!rest.startsWith("<|mask;")) throw new Error("SAM output: box is not followed by a mask");
    const end = findMaskEnd(rest);
    const maskBody = rest.slice("<|mask;".length, end);
    rest = rest.slice(end + 2);
    const box = fields(boxTok[2] as string);
    const mask = fields(maskBody);
    const c = box.get("c") ?? mask.get("c");
    const confidence = c === undefined ? undefined : Number(c);
    frame.objects.push({
      id: Number(idMatch[1]),
      box: {
        x1: int(box, "x1"),
        y1: int(box, "y1"),
        x2: int(box, "x2"),
        y2: int(box, "y2"),
        w: int(box, "w"),
        h: int(box, "h"),
      },
      ...(confidence !== undefined && Number.isFinite(confidence) ? { confidence } : {}),
      mask: parseMask(mask.get("data") ?? ""),
    });
  }
  return frame;
}

function findMaskEnd(s: string): number {
  let from = 0;
  for (;;) {
    const at = s.indexOf("|>", from);
    if (at < 0) throw new Error("SAM output: mask token is not closed");
    const next = s.slice(at + 2);
    if (next === "" || /^,\d+<\|box;/.test(next)) return at;
    from = at + 1;
  }
}

/** Parse the whole output text (one line per frame). Empty text means no match. */
export function parseSamOutput(text: string): SamFrame[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map(parseSamLine);
}

/** A line that opens a frame record: `<Nf>` then an object id and a box token. */
const FRAME_START = /^<\d+f>\d+<\|box;/;

/**
 * Join streamed output_text deltas into frame lines. Meta sends one frame per
 * delta, but a delta is split on newlines, and a piece that does not open a
 * frame continues the previous one (a mask payload may itself start with "<").
 */
export class SamLineCollector {
  readonly lines: string[] = [];
  push(delta: string): void {
    for (const piece of delta.split(/\r?\n/)) {
      if (!piece) continue;
      if (FRAME_START.test(piece) || this.lines.length === 0) this.lines.push(piece);
      else this.lines[this.lines.length - 1] += piece;
    }
  }
}

export interface SamParseResult {
  frames: SamFrame[];
  /** Lines that broke the grammar, kept as sent so a paid result is never lost. */
  errors: { line: number; error: string; text: string }[];
}

/** Parse each line on its own; a broken line is reported, not thrown. */
export function parseSamLines(lines: readonly string[]): SamParseResult {
  const out: SamParseResult = { frames: [], errors: [] };
  lines.forEach((raw, i) => {
    const text = raw.trim();
    if (!text) return;
    try {
      out.frames.push(parseSamLine(text));
    } catch (e) {
      out.errors.push({ line: i + 1, error: e instanceof Error ? e.message : String(e), text });
    }
  });
  return out;
}
