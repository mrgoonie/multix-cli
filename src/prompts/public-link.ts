/**
 * Links are stored and printed without credentials: a signed media URL would
 * otherwise sit in library files for as long as they live. Runtime-neutral.
 */

/** Query parameters of signed or credentialed links, CDN token names included. */
const SECRET_PARAM_RE =
  /^(?:x-amz-|x-goog-)|^(?:sig|signature|token|access_token|key|api_?key|secret|auth|authorization|credential|expires|policy|password|key-pair-id|hdnts|hdnea|hm|oh|oe)$/i;

/** `value` with a signed query and any user name or password dropped; else unchanged. */
export function withoutCredentials(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return value;
  const signed = [...url.searchParams.keys()].some((key) => SECRET_PARAM_RE.test(key));
  if (!signed && !url.username && !url.password) return value;
  if (signed) url.search = "";
  url.username = "";
  url.password = "";
  return url.toString();
}
