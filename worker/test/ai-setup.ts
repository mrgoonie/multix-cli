/** A library with files, a ledger and a provider that answers from memory. Nothing leaves the process. */

import type { AiHost } from "../src/library/ai-runner.js";
import type { AiSettings } from "../src/library/ai-types.js";
import { LibraryAi } from "../src/library/library-ai.js";
import type { ObjectRecord } from "../src/library/library-types.js";
import { storageBindingOf } from "../src/library/storage-binding.js";
import { SETTINGS, world } from "./library-helpers.js";
import { memoryUsageNamespace } from "./usage-sql.js";

export const OWNER = "gh-1";
export const KEYS = {
  GEMINI_API_KEY: "gemini-test-value-1",
  OPENAI_API_KEY: "openai-test-value-1",
};

export interface Sent {
  url: string;
  // biome-ignore lint/suspicious/noExplicitAny: a request body, looked at as data
  body: any;
  headers: Record<string, string>;
}

/** What Gemini answers for a file: one sentence and some tags. */
export const answer = (description = "A red fox in the snow.", tags = ["fox", "snow"]) =>
  Response.json({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ description, tags }) }] } }],
    usageMetadata: {
      promptTokenCount: 1000,
      candidatesTokenCount: 100,
      promptTokensDetails: [{ modality: "IMAGE", tokenCount: 560 }],
    },
  });

export async function aiSetup() {
  const sent: Sent[] = [];
  const state = {
    keys: { ...KEYS } as Record<string, string | undefined>,
    blocked: false,
    ledger: true,
    respond: async (_request: Sent): Promise<Response> => answer(),
  };
  const usage = memoryUsageNamespace(() => w.clock.now());
  const w = world({
    ai: (user): AiHost => ({
      ledger: () => (state.ledger ? usage.namespace.getByName(user) : undefined),
      key: async (name) => (state.blocked ? "blocked" : { key: state.keys[name] ?? null }),
      fetch: async (url, init) => {
        const request = {
          url: String(url),
          body: JSON.parse(String(init?.body)),
          headers: Object.fromEntries(new Headers(init?.headers)),
        };
        sent.push(request);
        return state.respond(request);
      },
    }),
  });
  w.clock.set(Date.UTC(2026, 11, 23, 12));
  const binding = await storageBindingOf(SETTINGS);
  const core = w.core(OWNER);
  core.index.saveBinding(binding);
  let n = 0;
  /** A file that is in the bucket. */
  const add = (name: string, extra: Partial<ObjectRecord> = {}): string => {
    const key = `multix/x/${n++}/${name}`;
    w.s3.seed(`${SETTINGS.bucket}/${key}`, `bytes of ${name}`);
    return core.index.record({
      bindingId: binding.id,
      key,
      name,
      source: "uploaded",
      bytes: `bytes of ${name}`.length,
      mime: name.endsWith(".png") ? "image/png" : null,
      storedAt: w.clock.now() + n,
      ...extra,
    }).assetId;
  };
  const ai = new LibraryAi({
    index: w.namespace.getByName(OWNER),
    ledger: usage.namespace.getByName(OWNER),
    keys: async () => state.keys,
    now: w.clock.now,
  });
  const allow = (settings: Partial<AiSettings> = {}) =>
    core.api.saveAiSettings({
      ...core.api.aiSettings(),
      enabled: true,
      content: ["details", "image"],
      ...settings,
    });
  const ledger = usage.service(OWNER);
  /** Every run the ledger knows, oldest first. */
  const runs = () =>
    ledger.ledger.sql.exec<{
      id: string;
      command: string;
      status: string;
      charge_state: string;
      estimated_cost_usd: number | null;
      source: string;
      task: string;
    }>("SELECT * FROM usage_events ORDER BY started_at, rowid");
  const held = () =>
    ledger.ledger.sql.exec<{ amount_usd: number; state: string }>(
      "SELECT * FROM reservations WHERE state IN ('held', 'uncertain')",
    );
  const settle = () => w.settle(OWNER);
  return {
    ...w,
    coreOf: w.core,
    settleFor: w.settle,
    core,
    ai,
    add,
    allow,
    sent,
    state,
    usage,
    ledger,
    runs,
    held,
    settle,
    binding,
  };
}
