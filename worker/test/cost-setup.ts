/** Runs whose files are in the library and whose receipts are in the ledger. */

import { storageBindingOf } from "../src/library/storage-binding.js";
import type { SettleInput } from "../src/usage/usage-types.js";
import { SETTINGS } from "./library-helpers.js";
import { RUNS } from "./library-runs.js";
import { lineageSetup } from "./lineage-setup.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON response bodies are untyped in tests
type Json = any;

export async function costSetup() {
  const w = await lineageSetup();
  const binding = await storageBindingOf(SETTINGS);
  w.core(w.a.userId).index.saveBinding(binding);
  const ledger = w.usage.service(w.a.userId);
  const key = await w.a.key([...RUNS, "usage"]);
  const settle = (jobId: string, files: string[], run: Partial<SettleInput["run"]> = {}) =>
    ledger.settle({
      jobId,
      status: "succeeded",
      createdAt: Date.now() - 1000,
      finishedAt: Date.now(),
      exitCode: 0,
      outputs: files.map((name) => ({ name, bytes: 10, stored: true })),
      run: {
        command: "atlas image-to-image",
        provider: "atlas",
        ok: true,
        exitCode: 0,
        durationMs: 900,
        outputs: files.map((name) => ({ name, bytes: 10 })),
        ...run,
      },
    });
  /** Start a run and let it end with these files; `usd` null: its provider told no cost. */
  const make = async (
    body: object,
    files: string[],
    usd: number | null,
    run: Partial<SettleInput["run"]> = {},
  ) => {
    const id = await w.start(body);
    settle(id, files, { ...(usd === null ? {} : { usage: { cost_usd: usd } }), ...run });
    return { id, files: await w.finish(id, files, { costUsd: usd }) };
  };
  const get = async (path: string, as = key): Promise<Json> => {
    const { status, body } = await w.call(`/library${path}`, {}, as);
    if (status !== 200) throw new Error(`${status} ${JSON.stringify(body)}`);
    return body;
  };
  const spent = () =>
    ledger.summary({ from: Date.now() - 30 * 86_400_000, to: Date.now() + 86_400_000 }) as Json;
  return { ...w, bindingId: binding.id, ledger, key, settle, make, get, spent };
}
