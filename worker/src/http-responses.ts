/** Small response builders shared by the MCP endpoint, sign-in routes and dashboard. */

import { COPY_SCRIPT_HASH } from "./pages/copy-script.js";
import { MODELS_SCRIPT_HASH } from "./pages/models-page-script.js";

export const SECURITY_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

/**
 * What a page may load beyond the defaults, per CSP directive. A page that
 * needs none of it (all but the media library) keeps the strict policy.
 */
export type PageSources = Partial<
  Record<"script-src" | "img-src" | "media-src" | "frame-src" | "connect-src", string>
>;

function pagePolicy(more: PageSources = {}): string {
  const base: [string, string][] = [
    ["default-src", "'none'"],
    ["script-src", `'${COPY_SCRIPT_HASH}' '${MODELS_SCRIPT_HASH}'`],
    ["style-src", "'unsafe-inline'"],
    ["img-src", "https://avatars.githubusercontent.com"],
    ["media-src", ""],
    ["frame-src", ""],
    ["connect-src", ""],
    ["frame-ancestors", "'none'"],
    ["base-uri", "'none'"],
  ];
  return base
    .map(([name, value]) => [name, value, more[name as keyof PageSources]].filter(Boolean))
    .filter((parts) => parts.length > 1)
    .map((parts) => parts.join(" "))
    .join("; ");
}

/**
 * Headers for every HTML page: no framing, no script but the copy-button and /models ones
 * (allowed by hash), no third-party resources,
 * no referrer sent to other origins. `same-origin` rather than `no-referrer`:
 * under `no-referrer` browsers send `Origin: null` on form POSTs, which the
 * dashboard's and consent page's same-origin check would reject. No `form-action`: browsers apply it to the redirect after
 * the consent POST, which must reach the MCP client's own redirect URI.
 */
export const HTML_SECURITY_HEADERS: Record<string, string> = {
  ...SECURITY_HEADERS,
  "content-security-policy": pagePolicy(),
  "x-frame-options": "DENY",
  "referrer-policy": "same-origin",
};

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...SECURITY_HEADERS, ...headers },
  });
}

export function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...SECURITY_HEADERS, ...headers },
  });
}

export function html(
  status: number,
  body: string,
  headers: HeadersInit = {},
  sources?: PageSources,
): Response {
  const out = new Headers(headers);
  out.set("content-type", "text/html; charset=utf-8");
  for (const [k, v] of Object.entries(HTML_SECURITY_HEADERS)) out.set(k, v);
  if (sources) out.set("content-security-policy", pagePolicy(sources));
  return new Response(body, { status, headers: out });
}

/** 303 See Other: the follow-up request is always a GET, even after a form POST. */
export function redirect(location: string, headers: HeadersInit = {}, status = 303): Response {
  const out = new Headers(headers);
  out.set("location", location);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.set(k, v);
  return new Response(null, { status, headers: out });
}

export function jsonRpcError(status: number, code: number, message: string): Response {
  return json(status, { jsonrpc: "2.0", error: { code, message }, id: null });
}

/** Escape a string for HTML text and double-quoted attribute values. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
