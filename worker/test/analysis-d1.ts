/** A fresh local D1 binding per test, with the same migrations as the hosted library. */

import { readFile, readdir } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { onTestFinished } from "vitest";
import { unstable_splitSqlQuery as splitSqlQuery } from "wrangler";

export async function analysisD1(): Promise<D1Database> {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      modules: true,
      script: "export default { fetch() { return new Response(); } };",
      compatibilityDate: "2026-09-01",
      d1Databases: ["ANALYSES"],
    }),
  );
  onTestFinished(() => mf.dispose());
  const db = await mf.getD1Database("ANALYSES");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const name of (await readdir(migrations)).sort()) {
    if (!name.endsWith(".sql")) continue;
    const sql = await readFile(new URL(name, migrations), "utf8");
    await db.batch(splitSqlQuery(sql).map((statement) => db.prepare(statement)));
  }
  return db;
}
