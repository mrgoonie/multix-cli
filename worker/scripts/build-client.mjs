/**
 * Bundles the browser scripts of the dashboard (client/*.ts) into
 * src/pages/client-assets.json, which the server serves from its own origin
 * (routes/client-asset-routes.ts). Generated and gitignored, like the skills
 * catalog. Usage (from worker/): npm run client
 */

import { createHash } from "node:crypto";
import { readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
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
const assets = Object.fromEntries(
  outputFiles.map(({ path, text }) => [
    basename(path),
    { hash: createHash("sha256").update(text).digest("hex").slice(0, 16), text },
  ]),
);
writeFileSync(join(root, "src/pages/client-assets.json"), JSON.stringify(assets));
for (const [name, { text }] of Object.entries(assets)) console.log(`${name}: ${text.length} chars`);
