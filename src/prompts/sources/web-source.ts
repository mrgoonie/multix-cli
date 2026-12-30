/**
 * Turns a social, web or media URL into what the extraction reads. A link to a
 * media file is downloaded directly; anything else is read through AnyMD and
 * its main media is downloaded. Runtime-neutral: no node:* imports.
 *
 * Everything returned from a page is untrusted data.
 */

import { ConfigError, ProviderError } from "../../core/errors.js";
import type { FetchLike } from "../../core/redirect-fetch.js";
import { withoutCredentials } from "../public-link.js";
import type { PromptSource, ResolvedSource, SourceMedia } from "../types.js";
import { ANYMD_API_KEY_ENV, ANYMD_KEY_LINK, convertWithAnymd } from "./anymd-client.js";
import { kindFromPath, mediaCandidates, publishedPrompt } from "./anymd-markdown.js";
import { type FetchedMedia, assertPublicUrl, fetchMedia } from "./fetch-media.js";

export interface UrlSourceDeps {
  /** AnyMD key; not needed for a direct media URL. */
  apiKey?: string;
  /** For the AnyMD API, and for media unless `mediaFetch` is set. */
  fetch: FetchLike;
  /** Media downloads; the CLI passes one that checks resolved addresses. */
  mediaFetch?: FetchLike;
  /** Media files to take from a page (default 1, at most 4). */
  maxMedia?: number;
  /** Lowers the per-kind download cap. */
  maxBytes?: number;
  /** AnyMD credit cap (default 10). */
  maxCredits?: number;
  signal?: AbortSignal;
  now?: () => Date;
}

const MAX_MEDIA = 4;
const MAX_FAILED_DOWNLOADS = 4;
const MAX_TEXT_CHARS = 20_000;
const MAX_LABEL_CHARS = 300;

const SOCIAL_HOSTS: Readonly<Record<string, string>> = {
  "x.com": "x",
  "twitter.com": "x",
  "instagram.com": "instagram",
  "tiktok.com": "tiktok",
  "facebook.com": "facebook",
  "fb.watch": "facebook",
  "threads.net": "threads",
  "threads.com": "threads",
  "linkedin.com": "linkedin",
  "reddit.com": "reddit",
};

function socialPlatform(host: string): string | undefined {
  const match = Object.keys(SOCIAL_HOSTS).find((h) => host === h || host.endsWith(`.${h}`));
  return match ? SOCIAL_HOSTS[match] : undefined;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function toSourceMedia({ kind, mime, bytes }: FetchedMedia): SourceMedia {
  return { kind, mime, bytes };
}

/** A title or author: one line, bounded. */
function label(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL_CHARS) || undefined;
}

export async function resolveUrlSource(url: string, deps: UrlSourceDeps): Promise<ResolvedSource> {
  const target = assertPublicUrl(url.trim());
  const fetchedAt = (deps.now?.() ?? new Date()).toISOString();
  const download = {
    fetch: deps.mediaFetch ?? deps.fetch,
    ...(deps.maxBytes ? { maxBytes: deps.maxBytes } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
  };

  const direct = kindFromPath(target.pathname);
  if (direct) {
    const file = await fetchMedia(target.href, { ...download, expected: direct });
    return {
      source: {
        type: "url",
        url: withoutCredentials(target.href),
        fetched_at: fetchedAt,
        sha256: await sha256Hex(file.bytes),
      },
      media: [toSourceMedia(file)],
      warnings: [],
    };
  }

  if (!deps.apiKey) {
    throw new ConfigError(
      `${ANYMD_API_KEY_ENV} is required to read social and web URLs (create a key at ${ANYMD_KEY_LINK})`,
    );
  }
  const page = await convertWithAnymd(target.href, {
    apiKey: deps.apiKey,
    fetch: deps.fetch,
    ...(deps.maxCredits ? { maxCredits: deps.maxCredits } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
  });
  const markdown = page.content || page.markdown || "";

  const warnings: string[] = [];
  const media: SourceMedia[] = [];
  let sha256: string | undefined;
  const wanted = Math.min(Math.max(Math.trunc(deps.maxMedia ?? 1), 1), MAX_MEDIA);
  const platform = socialPlatform(target.hostname);
  const candidates = mediaCandidates(markdown, target.href, page.image, !platform);
  let failed = 0;
  for (const candidate of candidates) {
    if (media.length >= wanted || failed >= MAX_FAILED_DOWNLOADS) break;
    // A still adds nothing next to its own video.
    if (candidate.poster && media.some((m) => m.kind === "video")) continue;
    try {
      const file = await fetchMedia(candidate.url, { ...download, expected: candidate.kind });
      media.push(toSourceMedia(file));
      sha256 ??= await sha256Hex(file.bytes);
    } catch (error) {
      if (deps.signal?.aborted) throw error;
      failed++;
      // Media URLs are often signed, so only the host is named.
      const host = new URL(candidate.url).hostname;
      const warning = `Could not download ${candidate.kind === "video" ? "a video" : candidate.kind === "audio" ? "an audio file" : "an image"} from ${host}`;
      if (!warnings.includes(warning)) warnings.push(warning);
    }
  }
  if (media.length === 0) {
    warnings.push("No media could be read from this page; only its text is available");
  }

  const source: PromptSource = {
    type: platform ? "social" : "web",
    url: withoutCredentials(target.href),
    fetched_at: fetchedAt,
  };
  if (platform) source.platform = platform;
  const author = label(page.author);
  if (author) source.author = author;
  const title = label(page.title);
  if (title) source.title = title;
  if (sha256) source.sha256 = sha256;

  const resolved: ResolvedSource = { source, media, warnings };
  if (markdown.trim()) {
    resolved.text = markdown.slice(0, MAX_TEXT_CHARS);
    if (markdown.length > MAX_TEXT_CHARS) warnings.push("The page text was shortened");
  }
  const prompt = publishedPrompt(markdown);
  if (prompt) resolved.source_prompt = prompt;
  if (!resolved.text && media.length === 0) {
    throw new ProviderError("Nothing could be read from this URL", "anymd");
  }
  return resolved;
}
