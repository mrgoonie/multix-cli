/**
 * Post-build step: writes dist/_headers with a Content Security Policy for
 * every docs page. The docs share the multix.zuey.me origin with the MCP
 * dashboard (/dashboard, /oauth/*), so a script running here could act on the
 * dashboard; the policy allows only first-party scripts.
 *
 * Starlight and the site config emit fixed inline scripts, so each one is
 * allowed by its SHA-256 hash, computed from the built pages. Styles stay
 * 'unsafe-inline' because Expressive Code highlights code with style
 * attributes. Pagefind search needs 'wasm-unsafe-eval'.
 *
 * The landing page's case-study players (src/components/landing/
 * case-studies-data.ts) load a video only on click: a YouTube embed in an
 * iframe, or a file in <video>, with a poster image. Their origins are read
 * from the built pages, so frame-src, media-src and img-src allow exactly the
 * hosts those videos use and nothing when the list is empty.
 */

import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));

async function htmlFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return htmlFiles(path);
      return entry.name.endsWith(".html") ? [path] : [];
    }),
  );
  return nested.flat();
}

/** SHA-256 hashes of inline executable scripts (JSON-LD data blocks are not scripts). */
export function inlineScriptHashes(html) {
  const hashes = new Set();
  for (const match of html.matchAll(/<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/type="application\/ld\+json"/.test(match[1])) continue;
    hashes.add(`'sha256-${createHash("sha256").update(match[2]).digest("base64")}'`);
  }
  return hashes;
}

const attr = (tag, name) => {
  const value = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  return value?.replaceAll("&amp;", "&");
};

/** Origin of an off-site case-study URL; null for a same-origin path. Only https is allowed. */
function offSiteOrigin(value) {
  if (!value || !/^[a-z][a-z\d+.-]*:|^\/\//i.test(value)) return null;
  const url = new URL(value, "https://multix.zuey.me");
  if (url.protocol === "data:") return null; // img-src already allows data: posters
  if (url.protocol !== "https:") {
    throw new Error(`case-study media must use https: ${url.origin}`);
  }
  return url.origin === "https://multix.zuey.me" ? null : url.origin;
}

/**
 * Off-site origins the case-study players in `html` load from: embeds (frame-src),
 * video files (media-src) and posters (img-src).
 */
export function caseStudySources(html) {
  const sources = { frame: new Set(), media: new Set(), img: new Set() };
  const players = [...html.matchAll(/(<a\b[^>]*\sdata-video="[^"]*"[^>]*>)([\s\S]*?)<\/a>/g)];
  // The player markup comes from case-studies.astro. Count its anchors by class too, so a
  // markup change that this parser no longer matches fails the build instead of leaving
  // the videos' hosts out of the CSP.
  const anchors =
    html.match(/<a\b[^>]*\sclass="(?:[^"]*\s)?mx-case-media(?:\s[^"]*)?"/g)?.length ?? 0;
  if (anchors !== players.length) {
    throw new Error(
      `found ${anchors} case-study player(s) but parsed ${players.length}; update caseStudySources to match case-studies.astro`,
    );
  }
  for (const [, tag, inner] of players) {
    const video = offSiteOrigin(attr(tag, "data-video"));
    if (video) sources[attr(tag, "data-video-kind") === "embed" ? "frame" : "media"].add(video);
    const poster = offSiteOrigin(attr(/<img\b[^>]*>/.exec(inner)?.[0] ?? "", "src"));
    if (poster) sources.img.add(poster);
  }
  return sources;
}

const allow = (origins) =>
  [...(origins ?? [])]
    .sort()
    .map((o) => ` ${o}`)
    .join("");

export function contentSecurityPolicy(scriptHashes, sources = {}) {
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval' ${[...scriptHashes].sort().join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data:${allow(sources.img)}`,
    ...(sources.frame?.size ? [`frame-src 'self'${allow(sources.frame)}`] : []),
    ...(sources.media?.size ? [`media-src 'self'${allow(sources.media)}`] : []),
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

async function main() {
  const hashes = new Set();
  const sources = { frame: new Set(), media: new Set(), img: new Set() };
  for (const file of await htmlFiles(dist)) {
    const html = await readFile(file, "utf8");
    for (const hash of inlineScriptHashes(html)) hashes.add(hash);
    for (const [kind, origins] of Object.entries(caseStudySources(html))) {
      for (const origin of origins) sources[kind].add(origin);
    }
  }
  const headers = `/*
  Content-Security-Policy: ${contentSecurityPolicy(hashes, sources)}
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
`;
  await writeFile(join(dist, "_headers"), headers);
  console.log(`_headers: CSP with ${hashes.size} inline script hash(es)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
