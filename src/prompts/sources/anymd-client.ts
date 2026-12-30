/**
 * Client of AnyMD (https://anymd.cc/api/v1/openapi.json), which reads a page or
 * social post as Markdown. Runtime-neutral: no node:* imports.
 *
 * Every optional paid reading is switched off explicitly, because an omitted
 * option follows the account's saved preference, and nothing is saved to the
 * caller's AnyMD library. The request is sent once and never retried.
 */

import { HttpError, ProviderError } from "../../core/errors.js";
import { type FetchLike, fetchSameOrigin } from "../../core/redirect-fetch.js";
import { readCappedBytes, readCappedText } from "../../core/response-read.js";

export const ANYMD_API_KEY_ENV = "ANYMD_API_KEY";
export const ANYMD_KEY_LINK = "https://anymd.cc/dashboard/keys";
export const ANYMD_CONVERT_URL = "https://anymd.cc/api/v1/convert";
/** Facebook, Instagram, Threads and LinkedIn posts cost 10 credits; a lower cap refuses them. */
export const ANYMD_DEFAULT_MAX_CREDITS = 10;

const TIMEOUT_MS = 90_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

export interface AnymdConversion {
  url?: string;
  title?: string;
  author?: string | null;
  image?: string | null;
  kind?: string;
  markdown?: string;
  content?: string;
}

export interface AnymdOptions {
  apiKey: string;
  fetch: FetchLike;
  maxCredits?: number;
  signal?: AbortSignal;
}

function errorMessage(status: number, code: string): string {
  if (code === "empty_content") {
    return "AnyMD found no readable content at this URL (empty_content). Some platforms, such as TikTok, cannot be read; download the media and pass the file instead.";
  }
  if (status === 401) return `AnyMD rejected ${ANYMD_API_KEY_ENV} (${code || "unauthorized"})`;
  if (status === 402) {
    return code === "credit_limit"
      ? "AnyMD quota: this source costs more credits than one read may spend (credit_limit)"
      : "AnyMD monthly credit quota is exhausted";
  }
  if (status === 429) return "AnyMD rate limit reached; try again later";
  return `AnyMD could not read this URL (HTTP ${status}${code ? `, ${code}` : ""})`;
}

export async function convertWithAnymd(url: string, opts: AnymdOptions): Promise<AnymdConversion> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const response = await fetchSameOrigin(
    ANYMD_CONVERT_URL,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${opts.apiKey}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        url,
        format: "json",
        frontmatter: false,
        removeImages: false,
        save: false,
        expandThread: false,
        includeComments: false,
        analyzeImages: false,
        downloadVideo: false,
        analyzeVideo: false,
        maxCredits: opts.maxCredits ?? ANYMD_DEFAULT_MAX_CREDITS,
      }),
      signal: opts.signal && AbortSignal.any ? AbortSignal.any([opts.signal, timeout]) : timeout,
    },
    opts.fetch,
  );

  if (!response.ok) {
    let code = "";
    try {
      const body = JSON.parse(await readCappedText(response, 4096)) as {
        error?: { code?: unknown };
      };
      // Only a well-formed code is repeated; the server's message is not.
      const raw = body.error?.code;
      if (typeof raw === "string" && /^[a-z0-9_]{1,40}$/.test(raw)) code = raw;
    } catch {
      // not JSON: the status says enough
    }
    const cause = new HttpError(response.status, code, ANYMD_CONVERT_URL);
    throw new ProviderError(errorMessage(response.status, code), "anymd", { cause });
  }

  const bytes = await readCappedBytes(response, MAX_RESPONSE_BYTES, 30_000, ANYMD_CONVERT_URL);
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (parsed && typeof parsed === "object") return parsed as AnymdConversion;
  } catch {
    // reported below
  }
  throw new ProviderError("AnyMD returned a response that is not JSON", "anymd");
}
