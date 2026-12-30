/**
 * Reads AnyMD Markdown: which media a post or page carries, and a prompt it
 * publishes literally. The Markdown is untrusted data and is only parsed.
 */

export type MediaKind = "image" | "video" | "audio";

export interface MediaCandidate {
  kind: MediaKind;
  url: string;
  /** A still of a video, used only when the video cannot be had. */
  poster: boolean;
}

const LINK =
  /(!?)\[((?:[^\][\\]|\\.)*)\]\(\s*(?:<([^<>\n]{0,4096})>|((?:[^()\s]|\([^()\s]*\))+))(?:\s+"[^"\n]*")?\s*\)/g;
const VIDEO_PATH = /\.(mp4|webm|mov|m4v)$/i;
const AUDIO_PATH = /\.(mp3|m4a|wav|ogg|flac|aac)$/i;
const IMAGE_PATH = /\.(jpe?g|png|webp|heic)$/i;
const DECORATION_ALT = /\b(avatar|profile (picture|photo|image)|icon|logo|emoji|badge)\b/i;
const DECORATION_URL =
  /profile_images|\/avatars?\/|gravatar\.com|favicon|\/emoji\/|\/icons?\/|\.(svg|ico|gif)($|\?)|[/_]s(32x32|64x64|150x150)([/_]|$)|shields\.io/i;

/** The kind a URL's path names, if any. */
export function kindFromPath(pathname: string): MediaKind | undefined {
  if (VIDEO_PATH.test(pathname)) return "video";
  if (AUDIO_PATH.test(pathname)) return "audio";
  if (IMAGE_PATH.test(pathname)) return "image";
  return undefined;
}

function absolute(raw: string, base: string): URL | undefined {
  try {
    return new URL(raw.trim(), base);
  } catch {
    return undefined;
  }
}

/**
 * Media of a conversion, best first: videos, then audio, then images, then
 * video stills. Avatars and icons are left out. `cover` (the page's preview
 * image) is used only when the text shows no image, unless `coverFirst`: on an
 * article it is the main image, while links in the text may be file pages.
 */
export function mediaCandidates(
  markdown: string,
  base: string,
  cover?: string | null,
  coverFirst = false,
): MediaCandidate[] {
  const found: MediaCandidate[] = [];
  const seen = new Set<string>();
  const add = (bang: boolean, alt: string, raw: string) => {
    const url = absolute(raw, base);
    if (!url || url.protocol !== "https:" || seen.has(url.href)) return;
    if (DECORATION_ALT.test(alt) || DECORATION_URL.test(url.href)) return;
    let kind = kindFromPath(url.pathname);
    if (!bang) {
      // A plain link counts only when its label or its path says it is media.
      if (/^video\b/i.test(alt) && kind !== "audio") kind = "video";
      else if (/^audio\b/i.test(alt)) kind = "audio";
      else if (kind !== "video" && kind !== "audio") return;
    }
    kind ??= "image";
    seen.add(url.href);
    found.push({ kind, url: url.href, poster: kind === "image" && /thumbnail|poster/i.test(alt) });
  };

  if (cover && coverFirst) add(true, "", cover);

  // Links shown as code are examples, not the media of the page.
  const prose = markdown.replace(/^(```|~~~)[\s\S]*?^\1[^\n]*$/gm, "");
  for (const match of prose.matchAll(LINK)) {
    add(match[1] === "!", match[2] ?? "", match[3] ?? match[4] ?? "");
  }
  if (cover && !found.some((c) => c.kind === "image")) add(true, "", cover);

  const rank = (c: MediaCandidate) =>
    c.kind === "video" ? 0 : c.kind === "audio" ? 1 : c.poster ? 3 : 2;
  return found.sort((a, b) => rank(a) - rank(b));
}

const MAX_PROMPT_CHARS = 8000;
const MIN_PROMPT_CHARS = 20;

/** "Prompt:", "**Full prompt (v2):**", "Prompt 👇", "## Prompt". */
const PROMPT_LABEL =
  /^\s{0,3}(#{1,6}\s*)?(?:>\s*)?[*_]{0,3}(?:(?:full|exact|image|video|music|the)\s+)?prompt(?:\s*\([^)\n]{0,30}\))?[*_]{0,3}\s*(:|：|👇|⬇️?|↓)?[*_]{0,3}\s*(.*)$/iu;

/** The fenced block, quote or paragraph that starts at `from`. */
function blockAfter(lines: string[], from: number, plainAllowed: boolean): string | undefined {
  let i = from;
  while (i < lines.length && !lines[i]?.trim()) i++;
  const first = lines[i]?.trim() ?? "";
  const fence = /^(```|~~~)/.exec(first)?.[1];
  const body: string[] = [];
  if (fence) {
    for (i++; i < lines.length && !lines[i]?.trim().startsWith(fence); i++) {
      body.push(lines[i] ?? "");
    }
  } else {
    const quoted = first.startsWith(">");
    if (!quoted && !plainAllowed && !/^["“]/.test(first)) return undefined;
    for (; i < lines.length && lines[i]?.trim(); i++) {
      if (quoted && !lines[i]?.trim().startsWith(">")) break;
      body.push(quoted ? (lines[i] ?? "").replace(/^\s*>\s?/, "") : (lines[i] ?? ""));
    }
  }
  return body.join("\n");
}

/** A prompt the text publishes under a "Prompt" label, verbatim; undefined when there is none. */
export function publishedPrompt(markdown: string): string | undefined {
  const lines = markdown.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = PROMPT_LABEL.exec(lines[i] ?? "");
    if (!match) continue;
    const [, heading, marker, rest = ""] = match;
    const inline = rest.trim();
    // Without a marker, "Prompt engineering is…" is prose, not a label.
    if (!marker && inline) continue;
    if (!marker && !heading) continue;
    const text = (
      inline.length >= MIN_PROMPT_CHARS
        ? [inline, following(lines, i + 1)].filter(Boolean).join("\n")
        : (blockAfter(lines, i + 1, Boolean(marker)) ?? "")
    ).trim();
    if (text.length >= MIN_PROMPT_CHARS) return text.slice(0, MAX_PROMPT_CHARS);
  }
  return undefined;
}

/** Lines that continue an inline prompt: up to the next blank line. */
function following(lines: string[], from: number): string {
  const body: string[] = [];
  for (let i = from; i < lines.length && lines[i]?.trim(); i++) body.push(lines[i] ?? "");
  return body.join("\n");
}
