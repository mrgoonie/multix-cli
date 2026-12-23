/**
 * Secret redaction helpers. Runtime-neutral (no node:* imports) so they can be
 * shared by the CLI and non-Node runtimes such as a Cloudflare Worker.
 */

/**
 * Redact an API key for safe logging: show first 6 + last 4 chars.
 * e.g. "AIzaSy...abcd"
 */
export function redact(key: string): string {
  if (key.length <= 10) return "***";
  return `${key.slice(0, 6)}...${key.slice(-4)}`;
}

/**
 * Strip the query string and fragment from a URL so API keys passed as query
 * parameters and pre-signed media tokens never reach logs or error messages.
 * Opaque URLs (data:, blob:, file:) collapse to their scheme. Secrets embedded
 * in the path itself are not detected. Non-URL input is returned unchanged
 * except for anything after "?" or "#".
 */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.origin === "null") return `${u.protocol}[redacted]`;
    const suffix = u.search || u.hash ? "?[redacted]" : "";
    return `${u.origin}${u.pathname}${suffix}`;
  } catch {
    const cut = url.search(/[?#]/);
    return cut === -1 ? url : `${url.slice(0, cut)}?[redacted]`;
  }
}

/** Providers may echo even a truncated image reference in JSON, sometimes escaping slashes. */
const INLINE_IMAGE = /\bdata:image\\?\/[a-z0-9.+-]+;base64,(?:[a-z0-9+/_=-]|\\\/)+/gi;

/**
 * URLs of any scheme; stops at whitespace, quotes, angle brackets and backslashes (JSON escapes).
 * The scheme is bounded so a long dash-joined word is not rescanned from every word start.
 */
const URL_IN_TEXT = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s"'<>\\]+/gi;
/**
 * A `?…` or `#…` tail left over (e.g. after a URL containing a space); from
 * its first `?` or `#` not already redacted, it is redacted when a `=` follows.
 * Matched whole and decided in a callback, so a long tail is scanned once.
 */
const QUERY_TAIL = /[?#][^\s"'<>\\]*/g;
function redactTail(tail: string): string {
  const start = tail.search(/[?#](?!\[redacted\])/);
  return start >= 0 && tail.includes("=", start) ? `${tail.slice(0, start)}?[redacted]` : tail;
}
/**
 * The rest of a query cut short at an apostrophe (`?name=it's&sig=S`): an
 * apostrophe right after a redacted query, followed by a run that still holds
 * a `=` or `&`. A closing quote (`'https://…?sig=S' now`) is followed by
 * whitespace or punctuation without either, so it stays.
 */
const APOSTROPHE_REST = /\?\[redacted\]'(?=[^\s"<>\\]*[=&])[^\s"<>\\]*/g;
/**
 * The rest of a query cut short at a JSON escape (`\u0026` for "&", `\/`),
 * as Go and PHP encoders write them. Stops before `\"` so JSON stays valid.
 */
const ESCAPED_REST = /\?\[redacted\](?=\\[^"])(?:\\[^"\s]|[^\s"'<>\\])*/g;

/**
 * Redact every URL in free text (an error message, a provider's error body)
 * with `redactUrl`, then any other `?key=value` tail. Providers can echo an
 * input URL back ("failed to download <url>"), and a pre-signed URL's query
 * string is a credential. Idempotent; JSON stays parseable.
 */
export function redactUrlsInText(text: string): string {
  return text
    .replace(INLINE_IMAGE, "data:[redacted]")
    .replace(URL_IN_TEXT, (u) => (u.includes("?[redacted]") ? u : redactUrl(u)))
    .replace(QUERY_TAIL, redactTail)
    .replace(APOSTROPHE_REST, "?[redacted]")
    .replace(ESCAPED_REST, "?[redacted]");
}
