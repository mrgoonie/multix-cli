/** Bundles server/measure-<name>.ts like the standalone server, and runs it: measure.mjs <name> [args]. */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const [name, ...args] = process.argv.slice(2);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "multix-measure-build-"));
const outfile = join(dir, "measure.mjs");
try {
  await build({
    entryPoints: [join(root, "server", `measure-${name}.ts`)],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    alias: { "cloudflare:workers": join(root, "server", "cloudflare-workers-shim.ts") },
    define: { MULTIX_SERVER_VERSION: '"measure"' },
    banner: {
      js: "import { createRequire as __multixCreateRequire } from 'node:module'; const require = __multixCreateRequire(import.meta.url);",
    },
    logLevel: "warning",
  });
  const run = spawnSync(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", outfile, ...args],
    { cwd: root, stdio: "inherit" },
  );
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
