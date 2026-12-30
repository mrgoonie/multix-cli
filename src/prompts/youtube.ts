/** YouTube links, which Gemini reads itself when passed as a file URI. Runtime-neutral. */

const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);
const ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** The canonical watch URL of a video link, or null for anything else. */
export function youtubeWatchUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);
  let id: string | null | undefined;
  if (host === "youtu.be") id = parts[0];
  else if (HOSTS.has(host)) {
    if (parts[0] === "watch") id = url.searchParams.get("v");
    else if (["shorts", "live", "embed"].includes(parts[0] ?? "")) id = parts[1];
  }
  return id && ID_RE.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
}
