/**
 * Bundles the browser scripts of the dashboard (client/*.ts) into two files
 * the server sends them from (routes/client-asset-routes.ts):
 *
 *   src/pages/client-assets.json   hashes of all, and the small scripts
 *   src/pages/client-viewers.json  the PDF and 3D viewers with their decoders,
 *                                  only read when a browser asks for one
 *
 * Generated and gitignored, like the skills catalog. Usage (from worker/):
 * npm run client
 */

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const packages = join(root, "node_modules");
const read = (path) => readFileSync(join(packages, path));
const entryPoints = readdirSync(join(root, "client"))
  .filter((name) => name.endsWith(".ts"))
  .map((name) => join(root, "client", name));
const { outputFiles } = await build({
  entryPoints,
  outdir: join(root, "client"),
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  legalComments: "inline",
  charset: "utf8",
  write: false,
});

const JAVASCRIPT = "text/javascript; charset=utf-8";
const WASM = "application/wasm";
const licenses = [
  ["three", "three/LICENSE"],
  ["meshoptimizer", "meshoptimizer/LICENSE.md"],
  ["marked", "marked/LICENSE"],
  ["pdf.js", "pdfjs-dist/LICENSE"],
  ...["JBIG2", "OPENJPEG", "PDFJS_JBIG2", "PDFJS_OPENJPEG", "PDFJS_QCMS", "QCMS"].map((name) => [
    `pdf.js ${name}`,
    `pdfjs-dist/wasm/LICENSE_${name}`,
  ]),
].map(([name, path]) => `==== ${name} ====\n\n${read(path).toString().trim()}\n`);

/** [name, type, content] */
const files = [
  ...outputFiles.map(({ path, contents }) => [basename(path), JAVASCRIPT, Buffer.from(contents)]),
  ["pdf-worker.js", JAVASCRIPT, read("pdfjs-dist/build/pdf.worker.min.mjs")],
  // Pictures inside PDF files: JBIG2, JPEG 2000 and colour profiles.
  ["jbig2.wasm", WASM, read("pdfjs-dist/wasm/jbig2.wasm")],
  ["openjpeg.wasm", WASM, read("pdfjs-dist/wasm/openjpeg.wasm")],
  ["qcms_bg.wasm", WASM, read("pdfjs-dist/wasm/qcms_bg.wasm")],
  ["licenses.txt", "text/plain; charset=utf-8", Buffer.from(licenses.join("\n"))],
];

const LARGE = 60_000;
const assets = {};
const viewers = {};
for (const [name, type, content] of files) {
  const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);
  const body =
    type === WASM ? { base64: content.toString("base64") } : { text: content.toString() };
  const large = content.length > LARGE || type === WASM;
  assets[name] = { hash, type, ...(large ? {} : body) };
  if (large) viewers[name] = body;
  console.log(`${name}: ${content.length} bytes${large ? ", on demand" : ""}`);
}
writeFileSync(join(root, "src/pages/client-assets.json"), JSON.stringify(assets));
writeFileSync(join(root, "src/pages/client-viewers.json"), JSON.stringify(viewers));
