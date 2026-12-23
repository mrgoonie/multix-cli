/**
 * The page PDF, 3D, Markdown, transcript and text files are shown in. The
 * library page puts it in a frame and hands it the bytes of one file.
 *
 * `sandbox` without `allow-same-origin` gives it an origin of its own: it has
 * no cookies, cannot read the dashboard and cannot call it. It may only run
 * the server's own scripts and only load them, so a file that tricks a viewer
 * has nothing to reach and nowhere to send anything.
 */

import { escapeHtml } from "../http-responses.js";
import { CLIENT_ASSET_PATH, clientAssetUrl } from "./client-assets.js";
import { DESIGN_TOKENS } from "./design-tokens.js";
import { isLang } from "./i18n.js";
import { FRAME_STYLES } from "./viewer-frame-styles.js";

/** What client/frame.ts loads when a file needs it. */
const ON_DEMAND = {
  pdf: "frame-pdf.js",
  model: "frame-model.js",
  worker: "pdf-worker.js",
  "jbig2.wasm": "jbig2.wasm",
  "openjpeg.wasm": "openjpeg.wasm",
  "qcms_bg.wasm": "qcms_bg.wasm",
};

function policy(origin: string): string {
  const app = `${origin}${CLIENT_ASSET_PATH}`;
  return [
    "sandbox allow-scripts",
    "default-src 'none'",
    // WebAssembly: our own decoders of pictures in PDF files and of compressed 3D models.
    `script-src ${app} 'wasm-unsafe-eval'`,
    "worker-src blob:",
    `connect-src ${app} blob: data:`,
    "img-src blob: data:",
    "font-src blob: data:",
    "style-src 'unsafe-inline'",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

export function viewerFrameResponse(url: URL, origin: string): Response {
  const theme = url.searchParams.get("theme");
  const lang = url.searchParams.get("lang");
  const urls = Object.fromEntries(
    Object.entries(ON_DEMAND).map(([name, file]) => [name, `${origin}${clientAssetUrl(file)}`]),
  );
  const body = `<!doctype html>
<html lang="${isLang(lang) ? lang : "en"}"${theme === "light" || theme === "dark" ? ` data-theme="${theme}"` : ""}>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>multix</title>
<style>${DESIGN_TOKENS}${FRAME_STYLES}</style></head>
<body><main id="view" data-urls="${escapeHtml(JSON.stringify(urls))}"></main>
<script type="module" crossorigin src="${origin}${clientAssetUrl("frame.js")}"></script></body></html>`;
  return new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": policy(origin),
      "x-content-type-options": "nosniff",
      "x-frame-options": "SAMEORIGIN",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  });
}
