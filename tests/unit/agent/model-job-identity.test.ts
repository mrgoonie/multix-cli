/**
 * Receipts name the model the run asked for, the model the provider reported
 * serving, and the provider job (id and send attempt) — from mocked responses only.
 */

import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BASE,
  SEEDANCE_T2V_SCHEMA,
  TEST_KEY,
  catalog,
} from "../providers/atlascloud/fake-atlas.js";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

/**
 * Fresh run state per case: install the fetch wrapper over `responses`, let
 * `send` make the calls and return any expected command error for finalization.
 * Unexpected throws fail the test. Read the resulting envelope from fd 1.
 */
async function runWith(
  group: string,
  responses: Response[],
  send: () => Promise<void> | Promise<Error | undefined>,
  setup: (run: typeof import("../../../src/agent/run-state.js").run) => void = () => {},
  settle = true,
) {
  vi.resetModules();
  const original = globalThis.fetch;
  const queue = [...responses];
  globalThis.fetch = vi.fn(async () => {
    const next = queue.shift();
    if (!next) throw new Error("no more mocked responses");
    return next;
  }) as typeof fetch;
  const written: string[] = [];
  const spy = vi.spyOn(fs, "writeSync").mockImplementation(((fd: number, buf: Buffer) => {
    if (fd !== 1) throw new Error(`unexpected write to fd ${fd}`);
    written.push(buf.toString());
    return buf.length;
  }) as typeof fs.writeSync);
  try {
    const { run } = await import("../../../src/agent/run-state.js");
    const telemetry = await import("../../../src/agent/fetch-telemetry.js");
    const { finalizeRun } = await import("../../../src/agent/agent-runtime.js");
    telemetry.installFetchTelemetry(() => {
      throw new Error("not a dry run");
    });
    run.json = true;
    run.command = `${group} generate`;
    run.group = group;
    setup(run);
    const error = await send();
    // Without settling, finalize runs as the process.exit wrapper does: synchronously.
    if (settle) await telemetry.settleTelemetry();
    finalizeRun({ exitCode: settle && !error ? 0 : 1, error });
    return JSON.parse(written.join(""));
  } finally {
    spy.mockRestore();
    globalThis.fetch = original;
  }
}

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", body: JSON.stringify(body) }).then(() => undefined);

describe("model_requested / model_resolved", () => {
  beforeEach(() => vi.stubEnv("MULTIX_HISTORY", "0"));
  afterEach(() => vi.unstubAllEnvs());

  it("records the alias requested and the model the provider served", async () => {
    const out = await runWith(
      "openrouter",
      [json({ id: "gen-1", model: "openai/gpt-5.1-2026-01-01", usage: { total_tokens: 3 } })],
      () => post("https://openrouter.ai/api/v1/chat/completions", { model: "openai/gpt-5.1" }),
    );
    expect(out.model).toBe("openai/gpt-5.1");
    expect(out.model_requested).toBe("openai/gpt-5.1");
    expect(out.model_resolved).toBe("openai/gpt-5.1-2026-01-01");
    expect(out.job).toEqual({ provider: "openrouter", id: "gen-1", attempt: 1 });
  });

  it("reads Gemini's modelVersion and responseId", async () => {
    const out = await runWith(
      "gemini",
      [json({ responseId: "resp-9", modelVersion: "gemini-2.5-flash-001", candidates: [] })],
      () =>
        post(
          "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
          {},
        ),
    );
    expect(out.model_requested).toBe("gemini-2.5-flash");
    expect(out.model_resolved).toBe("gemini-2.5-flash-001");
    expect(out.job).toEqual({ provider: "gemini", id: "resp-9", attempt: 1 });
  });

  it("is null, not a guess, when the provider reports no model or id", async () => {
    const out = await runWith(
      "elevenlabs",
      [new Response(new Uint8Array([1]), { headers: { "content-type": "audio/mpeg" } })],
      () => post("https://api.elevenlabs.io/v1/text-to-speech/v", { model_id: "eleven_v4" }),
    );
    expect(out.model_requested).toBe("eleven_v4");
    expect(out.model_resolved).toBeNull();
    expect(out.job).toBeUndefined();
  });

  it("falls back to --model and keeps both fields null when there is no model", async () => {
    const withOption = await runWith(
      "fish",
      [],
      async () => {},
      (run) => {
        run.options = { model: "s2-pro" };
      },
    );
    expect(withOption.model_requested).toBe("s2-pro");
    expect(withOption.model_resolved).toBeNull();
    const none = await runWith("fish", [], async () => {});
    expect(none.model_requested).toBeNull();
    expect(none.model_resolved).toBeNull();
    expect(none.model).toBeUndefined();
  });

  it("does not take a looked-up generation's model or id as this run's", async () => {
    const out = await runWith(
      "openrouter",
      [json({ data: { id: "gen-old", model: "x/y" } })],
      () => fetch("https://openrouter.ai/api/v1/generation?id=gen-old").then(() => undefined),
      (run) => {
        run.command = "openrouter generation";
      },
    );
    expect(out.model_resolved).toBeNull();
    expect(out.job).toBeUndefined();
  });
});

describe("job identity", () => {
  beforeEach(() => vi.stubEnv("MULTIX_HISTORY", "0"));
  afterEach(() => vi.unstubAllEnvs());

  it("counts failed sends of the same request before the one that returned the id", async () => {
    const url = "https://queue.fal.run/fal-ai/flux";
    const out = await runWith(
      "fal",
      [
        json({ detail: "slow down" }, 429, { "x-request-id": "rl-1" }),
        json({ request_id: "req-ok" }),
        json({ status: "COMPLETED", request_id: "req-ok" }),
      ],
      async () => {
        await post(url, { prompt: "a" });
        await post(url, { prompt: "a" });
        await fetch(`${url}/requests/req-ok/status`).then(() => undefined);
      },
    );
    expect(out.job).toEqual({ provider: "fal", id: "req-ok", attempt: 2 });
    expect(out.provider_ids).toEqual(["rl-1", "req-ok"]);
    expect(out.cost.operation_id).toBe("fal:req-ok");
  });

  it("prefers a tracked in-flight job over other ids", async () => {
    const out = await runWith(
      "atlas",
      [json({ code: 200, data: { id: "pred_1", model: "atlas/flux-dev", status: "processing" } })],
      async () => {
        await post("https://api.atlascloud.ai/api/v1/model/generateImage", { model: "flux" });
        const { trackInFlight } = await import("../../../src/agent/run-state.js");
        trackInFlight("pred_1", "multix atlas status pred_1 --wait");
      },
    );
    expect(out.model_resolved).toBe("atlas/flux-dev");
    expect(out.job).toEqual({ provider: "atlas", id: "pred_1", attempt: 1 });
  });

  it("names the prediction, not the input file a Replicate run uploaded first", async () => {
    const out = await runWith(
      "replicate",
      [json({ id: "file-abc", name: "1mb.png" }, 201), json({ id: "pred-xyz", model: "o/m" }, 201)],
      async () => {
        await fetch("https://api.replicate.com/v1/files", { method: "POST" });
        await post("https://api.replicate.com/v1/predictions", { version: "o/m" });
      },
    );
    expect(out.job).toEqual({ provider: "replicate", id: "pred-xyz", attempt: 1 });
    expect(out.cost.operation_id).toBe("replicate:pred-xyz");
  });

  it("names the prediction after more uploads than provider_ids keeps", async () => {
    const uploads = Array.from({ length: 12 }, (_, i) => json({ id: `file-${i}` }, 201));
    const out = await runWith(
      "replicate",
      [...uploads, json({ id: "pred-xyz", model: "o/m" }, 201), json({ id: "pred-2" }, 201)],
      async () => {
        for (let i = 0; i < 12; i++) {
          await fetch("https://api.replicate.com/v1/files", { method: "POST" });
        }
        await post("https://api.replicate.com/v1/predictions", { version: "o/m" });
        await post("https://api.replicate.com/v1/predictions", { version: "o/m" });
      },
    );
    expect(out.job).toEqual({ provider: "replicate", id: "pred-xyz", attempt: 1 });
    expect(out.cost.operation_id).toBe("replicate:pred-xyz");
    // Only the job's id goes past the cap: ten upload ids, then the prediction.
    expect(out.provider_ids).toHaveLength(11);
  });

  it("gives no extra id slot to a submit that came before the cap", async () => {
    const uploads = Array.from({ length: 12 }, (_, i) => json({ id: `file-${i}` }, 201));
    const out = await runWith(
      "replicate",
      [json({ id: "pred-xyz", model: "o/m" }, 201), ...uploads],
      async () => {
        await post("https://api.replicate.com/v1/predictions", { version: "o/m" });
        for (let i = 0; i < 12; i++) {
          await fetch("https://api.replicate.com/v1/files", { method: "POST" });
        }
      },
    );
    expect(out.job?.id).toBe("pred-xyz");
    expect(out.provider_ids).toHaveLength(10);
  });

  it("names the job fal result was given when the body carries no id", async () => {
    vi.stubEnv("FAL_KEY", "test-key");
    const out = await runWith("fal", [json({ images: [] })], async () => {
      const { Command } = await import("commander");
      const { registerFalResultCommand } = await import(
        "../../../src/providers/fal/commands/result.js"
      );
      const fal = new Command("fal");
      registerFalResultCommand(fal);
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        await fal.parseAsync(["result", "fal-ai/flux", "req-9"], { from: "user" });
      } finally {
        log.mockRestore();
      }
    });
    expect(out.job).toEqual({ provider: "fal", id: "req-9", attempt: 1 });
    // The submit run of the same job files under the same operation.
    expect(out.cost.operation_id).toBe("fal:req-9");
  });

  it("keeps a named job when its read fails, so the read joins the job's operation", async () => {
    const out = await runWith("fal", [json({ detail: "not found" }, 404)], async () => {
      const { nameJob } = await import("../../../src/agent/run-state.js");
      nameJob("req-9");
      nameJob("x".repeat(129));
      await fetch("https://queue.fal.run/fal-ai/flux/requests/req-9");
    });
    expect(out.job).toEqual({ provider: "fal", id: "req-9", attempt: 1 });
    expect(out.cost.operation_id).toBe("fal:req-9");
    // An argument longer than any provider id is not taken as a job.
    expect(out.provider_ids).toEqual(["req-9"]);
  });

  it("names a padded id by the trimmed form the client sends", async () => {
    const out = await runWith("replicate", [json({ id: "abc", status: "succeeded" })], async () => {
      const { nameJob } = await import("../../../src/agent/run-state.js");
      nameJob(" abc ");
      await fetch("https://api.replicate.com/v1/predictions/abc");
    });
    expect(out.job?.id).toBe("abc");
    expect(out.cost.operation_id).toBe("replicate:abc");
    expect(out.provider_ids).toEqual(["abc"]);
  });

  it("keeps an explicit MULTIX_OPERATION_ID over the job", async () => {
    vi.stubEnv("MULTIX_OPERATION_ID", "batch-7");
    const out = await runWith("replicate", [json({ id: "pred-1", model: "o/m" }, 201)], () =>
      post("https://api.replicate.com/v1/predictions", { version: "o/m" }),
    );
    expect(out.cost.operation_id).toBe("batch-7");
  });

  it("does not count a failed status poll as a resubmit", async () => {
    const url = "https://queue.fal.run/fal-ai/flux/requests/req-1/status";
    const out = await runWith(
      "fal",
      [
        json({ detail: "busy" }, 503, { "x-request-id": "poll-1" }),
        json({ status: "COMPLETED", request_id: "req-1" }),
      ],
      async () => {
        await fetch(url).then(() => undefined);
        await fetch(url).then(() => undefined);
      },
    );
    expect(out.job).toEqual({ provider: "fal", id: "req-1", attempt: 1 });
    // The submit run of the same job files under the same operation.
    expect(out.cost.operation_id).toBe("fal:req-1");
  });

  it("names no job when only a failed request returned an id", async () => {
    const out = await runWith(
      "fal",
      [json({ detail: "bad" }, 422, { "x-request-id": "rej-1" })],
      () => post("https://queue.fal.run/fal-ai/flux", {}),
    );
    expect(out.provider_ids).toEqual(["rej-1"]);
    expect(out.job).toBeUndefined();
    expect(out.cost.operation_id).toBe("fal:rej-1");
  });

  it("reads the model and response id after inline audio in an oversized body", async () => {
    const audio = "A".repeat(2_100_000);
    const body = `{"candidates":[{"content":{"parts":[{"inlineData":{"data":"${audio}"}}]}}],"usageMetadata":{"totalTokenCount":5},"modelVersion":"gemini-tts-001","responseId":"resp-big"}`;
    const out = await runWith(
      "gemini",
      [new Response(body, { headers: { "content-type": "application/json" } })],
      () =>
        post(
          "https://generativelanguage.googleapis.com/v1beta/models/gemini-tts:generateContent",
          {},
        ),
    );
    expect(out.model_resolved).toBe("gemini-tts-001");
    expect(out.job).toEqual({ provider: "gemini", id: "resp-big", attempt: 1 });
  });

  it("is absent for a command outside a provider group", async () => {
    const out = await runWith("", [json({ id: "x" })], () =>
      fetch("https://example.com/a").then(() => undefined),
    );
    expect(out.job).toBeUndefined();
  });
});

describe("Atlas prediction receipts", () => {
  const model = "bytedance/seedance-v1-pro-fast/text-to-video";
  const asyncRun = ["run", model, "--input", '{"prompt":"sunset"}', "--async"];
  const discovery = () => [
    json(catalog([{ model, type: "Video", schema: "https://static.test/video.json" }]), 200, {
      "x-request-id": "catalog",
    }),
    json(SEEDANCE_T2V_SCHEMA, 200, { "x-request-id": "schema" }),
  ];

  beforeEach(() => {
    vi.stubEnv("MULTIX_HISTORY", "0");
    vi.stubEnv("ATLASCLOUD_API_KEY", TEST_KEY);
    vi.stubEnv("ATLASCLOUD_BASE_URL", BASE);
  });
  afterEach(() => vi.unstubAllEnvs());

  // Load the real command after runWith resets modules so it shares the receipt's run state.
  async function invoke(args: string[]) {
    const { Command } = await import("commander");
    const { registerAtlasCloudCommands } = await import(
      "../../../src/providers/atlascloud/commands/index.js"
    );
    const program = new Command().exitOverride();
    registerAtlasCloudCommands(program);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await program.parseAsync(["atlas", ...args], { from: "user" });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return error;
    } finally {
      log.mockRestore();
      stderr.mockRestore();
    }
  }

  const receipt = (args: string[], responses: Response[]) =>
    runWith(
      "atlas",
      responses,
      () => invoke(args),
      (run) => {
        run.command = `atlas ${args[0]}`;
      },
    );

  it("keeps discovery ids diagnostic when schema validation rejects the input", async () => {
    const out = await receipt(["run", model, "--input", "{}"], discovery());
    expect(out.exit_code).toBe(2);
    expect(out.error.message).toContain("requires: prompt");
    expect(out.http.requests).toBe(2);
    expect(out.provider_ids).toEqual(["catalog", "schema"]);
    expect(out.job).toBeUndefined();
    expect(out.cost.operation_id).toBe("atlas:catalog");
  });

  it.each([
    [422, { error: "rejected" }, /rejected/],
    [200, { data: { status: "processing" } }, /no prediction id/],
  ] as const)("rejects a submit without a prediction (HTTP %i)", async (status, body, message) => {
    const out = await receipt(asyncRun, [
      ...discovery(),
      json(body, status, { "x-request-id": "submit" }),
    ]);
    expect(out.ok).toBe(false);
    expect(out.exit_code).toBeGreaterThan(0);
    expect(out.error.message).toMatch(message);
    expect(out.http.requests).toBe(3);
    expect(out.provider_ids).toEqual(["catalog", "schema", "submit"]);
    expect(out.job).toBeUndefined();
  });

  it("names the accepted async prediction even when request metadata comes first", async () => {
    const out = await receipt(asyncRun, [
      ...discovery(),
      json({ requestId: "submit", data: { id: "pred_1", status: "processing" } }),
    ]);
    expect(out.exit_code).toBe(0);
    expect(out.provider_ids).toEqual(["catalog", "schema", "submit", "pred_1"]);
    expect(out.job).toEqual({ provider: "atlas", id: "pred_1", attempt: 1 });
    expect(out.cost.operation_id).toBe("atlas:pred_1");
  });

  it.each([200, 404])(
    "names the requested prediction on a status read (HTTP %i)",
    async (status) => {
      const out = await receipt(
        ["status", "pred_2"],
        [json({ data: { status: "processing" } }, status, { "x-request-id": "status" })],
      );
      expect(out.ok).toBe(status === 200);
      expect(out.provider_ids).toEqual(["pred_2", "status"]);
      expect(out.job).toEqual({ provider: "atlas", id: "pred_2", attempt: 1 });
      expect(out.cost.operation_id).toBe("atlas:pred_2");
    },
  );

  it("keeps the resume command when a wait fails after validation", async () => {
    const out = await receipt(
      ["status", "pred_2", "--wait"],
      [json({ error: "unauthorized" }, 401, { "x-request-id": "status" })],
    );
    expect(out.exit_code).toBeGreaterThan(0);
    expect(out.job).toEqual({ provider: "atlas", id: "pred_2", attempt: 1 });
    expect(out.next[0]).toBe("multix atlas status pred_2 --wait");
  });

  it.each([[], ["--wait"]])(
    "validates the status id before naming or tracking it (%#)",
    async (...flags) => {
      const out = await receipt(["status", "bad/id", ...flags], []);
      expect(out.exit_code).toBe(2);
      expect(out.http).toBeUndefined();
      expect(out.job).toBeUndefined();
      expect(out.provider_ids).toBeUndefined();
    },
  );

  it("keeps only the accepted prediction beyond the id cap and counts its failed send", async () => {
    const uploads = Array.from({ length: 10 }, (_, i) => json({ id: `file-${i}` }));
    const out = await runWith(
      "atlas",
      [
        ...uploads,
        json({ error: "busy" }, 429),
        json({ requestId: "submit", data: { id: "pred_3", status: "processing" } }),
      ],
      async () => {
        for (let i = 0; i < uploads.length; i++) {
          await fetch(`${BASE}/model/uploadMedia`, { method: "POST" }).then((r) => r.json());
        }
        await post(`${BASE}/model/generateVideo`, { model });
        return invoke([...asyncRun, "--type", "video", "--no-validate"]);
      },
    );
    expect(out.exit_code).toBe(0);
    expect(out.provider_ids).toHaveLength(11);
    expect(out.provider_ids).toContain("pred_3");
    expect(out.provider_ids).not.toContain("submit");
    expect(out.job).toEqual({ provider: "atlas", id: "pred_3", attempt: 2 });
  });
});

describe("job a status read was given", () => {
  beforeEach(() => vi.stubEnv("MULTIX_HISTORY", "0"));
  afterEach(() => vi.unstubAllEnvs());

  const RUNWAY_ID = "3f2c8a8e-1b2d-4c5e-9f00-123456789abc";
  // Each reader is run through commander against a failing provider response.
  const readers = [
    [
      "fal",
      { FAL_KEY: "k" },
      "status/registerFalStatusCommand",
      ["status", "fal-ai/flux", "req-9"],
      "req-9",
    ],
    [
      "replicate",
      { REPLICATE_API_TOKEN: "k" },
      "status/registerReplicateStatusCommand",
      ["status", "pred-9"],
      "pred-9",
    ],
    [
      "runway",
      { RUNWAYML_API_SECRET: "k" },
      "status/registerRunwayStatusCommand",
      ["status", RUNWAY_ID],
      RUNWAY_ID,
    ],
    [
      "leonardo",
      { LEONARDO_API_KEY: "k" },
      "status/registerLeonardoStatusCommand",
      ["status", "gen-9"],
      "gen-9",
    ],
    [
      "byteplus",
      { BYTEPLUS_API_KEY: "k" },
      "status/registerBytePlusStatusCommand",
      ["status", "cgt-9"],
      "cgt-9",
    ],
    [
      "topview",
      { TOPVIEW_API_KEY: "k", TOPVIEW_UID: "u" },
      "status/registerTopviewStatusCommand",
      ["status", "m2v", "task9"],
      "task9",
    ],
    [
      "topview",
      { TOPVIEW_PLATFORM_API_KEY: "k" },
      "prediction/registerTopviewPredictionCommand",
      ["prediction", "pred9"],
      "pred9",
    ],
    [
      "gemini",
      { GEMINI_API_KEY: "k" },
      "video-status/registerGeminiVideoStatusCommands",
      ["video-status", "int-9"],
      "int-9",
    ],
    [
      "cloudflare",
      {
        CLOUDFLARE_ACCOUNT_ID: "a",
        CLOUDFLARE_API_TOKEN: "t",
        CLOUDFLARE_AI_GATEWAY_ID: "g",
        REPLICATE_API_TOKEN: "r",
      },
      "video-status/registerCloudflareVideoStatusCommand",
      ["video-status", "vid-9"],
      "vid-9",
    ],
  ] as const;

  it.each(readers)(
    "%s reader %# names its job when the read fails",
    async (group, env, entry, argv, id) => {
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
      const [file, fn] = entry.split("/");
      const failures = Array.from({ length: 4 }, () => json({ error: "boom" }, 500));
      const out = await runWith(group, failures, async () => {
        const { Command } = await import("commander");
        const mod = await import(`../../../src/providers/${group}/commands/${file}.ts`);
        const parent = new Command(group).exitOverride();
        mod[fn](parent);
        const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
          throw new Error(`exit ${code}`);
        }) as typeof process.exit);
        const quiet = [console.log, console.error].map((f) =>
          vi.spyOn(console, f === console.log ? "log" : "error").mockImplementation(() => {}),
        );
        try {
          await parent.parseAsync([...argv], { from: "user" }).catch(() => undefined);
        } finally {
          exit.mockRestore();
          for (const q of quiet) q.mockRestore();
        }
      });
      expect(out.job?.id).toBe(id);
      expect(out.cost.operation_id).toBe(`${group}:${id}`);
    },
  );
});

describe("served model pairs with its own generation request", () => {
  beforeEach(() => vi.stubEnv("MULTIX_HISTORY", "0"));
  afterEach(() => vi.unstubAllEnvs());

  it("pairs a fallback's served model with the request that succeeded, not the failed one", async () => {
    const out = await runWith(
      "speech",
      [
        json({ detail: "busy" }, 503),
        json({ id: "gen-5", model: "openai/gpt-4o-mini-tts-2025", usage: { total_tokens: 2 } }),
      ],
      async () => {
        await post("https://api.elevenlabs.io/v1/text-to-speech/v", { model_id: "eleven_v3" });
        await post("https://openrouter.ai/api/v1/audio/speech", {
          model: "openai/gpt-4o-mini-tts",
        });
      },
    );
    expect(out.model_requested).toBe("openai/gpt-4o-mini-tts");
    expect(out.model_resolved).toBe("openai/gpt-4o-mini-tts-2025");
    // `speech` routes to other providers: the job names the host that returned the id.
    expect(out.job).toEqual({ provider: "openrouter.ai", id: "gen-5", attempt: 1 });
  });

  it("names no served model when the generation response reports none", async () => {
    const out = await runWith(
      "openrouter",
      [json({ id: "a" }), json({ id: "b", model: "other/model" })],
      async () => {
        await post("https://openrouter.ai/api/v1/chat/completions", { model: "x/y" });
        // A later request that names no model (an upload, a lookup) is not the generation.
        await post("https://openrouter.ai/api/v1/files", { purpose: "x" });
      },
    );
    expect(out.model_requested).toBe("x/y");
    expect(out.model_resolved).toBeNull();
  });

  it("never reads a fal queue result payload's model as the served model", async () => {
    const base = "https://queue.fal.run/fal-ai/flux/dev";
    const out = await runWith(
      "fal",
      [
        json({ request_id: "req-1" }),
        json({ status: "COMPLETED", request_id: "req-1" }),
        json({ model: "payload-field", images: [] }),
      ],
      async () => {
        await post(base, { prompt: "a" });
        await fetch(`${base}/requests/req-1/status`).then(() => undefined);
        await fetch(`${base}/requests/req-1`).then(() => undefined);
      },
      (run) => {
        run.positionalModel = "fal-ai/flux/dev";
      },
    );
    expect(out.model_requested).toBe("fal-ai/flux/dev");
    expect(out.model_resolved).toBeNull();
    expect(out.job).toEqual({ provider: "fal", id: "req-1", attempt: 1 });
  });

  it("takes a <model> argument as the requested model and its submit as the generation", async () => {
    const out = await runWith(
      "replicate",
      [json({ id: "pred-1", model: "acme/flux-pro", status: "starting" })],
      () => post("https://api.replicate.com/v1/models/acme/flux/predictions", { input: {} }),
      (run) => {
        run.positionalModel = "acme/flux";
      },
    );
    expect(out.model).toBe("acme/flux");
    expect(out.model_requested).toBe("acme/flux");
    expect(out.model_resolved).toBe("acme/flux-pro");
    expect(out.job).toEqual({ provider: "replicate", id: "pred-1", attempt: 1 });
  });

  it("falls back to a <model> argument when no request was sent", async () => {
    const out = await runWith(
      "replicate",
      [],
      async () => {},
      (run) => {
        run.positionalModel = "acme/flux";
      },
    );
    expect(out.model_requested).toBe("acme/flux");
    expect(out.model_resolved).toBeNull();
  });

  it("names a Gemini Veo operation as the job of a predictLongRunning run", async () => {
    const op = "models/veo-3.0-generate-001/operations/op-123";
    const out = await runWith(
      "gemini",
      [json({ name: op }), json({ name: op, done: true, response: {} })],
      async () => {
        await post(
          "https://generativelanguage.googleapis.com/v1beta/models/veo-3.0-generate-001:predictLongRunning",
          { instances: [] },
        );
        await fetch(`https://generativelanguage.googleapis.com/v1beta/${op}`).then(() => undefined);
      },
    );
    expect(out.model_requested).toBe("veo-3.0-generate-001");
    expect(out.job).toEqual({ provider: "gemini", id: op, attempt: 1 });
  });

  it("names a dubbing job by its dubbing_id, not the request-id header", async () => {
    const out = await runWith(
      "elevenlabs",
      [json({ dubbing_id: "dub-1", expected_duration_sec: 3 }, 200, { "request-id": "hdr-1" })],
      () => post("https://api.elevenlabs.io/v1/dubbing", { target_lang: "es" }),
    );
    expect(out.job).toEqual({ provider: "elevenlabs", id: "dub-1", attempt: 1 });
  });

  it("names the host for a scene run's job", async () => {
    const out = await runWith("scene", [json({ id: "gen-9" })], () =>
      post("https://openrouter.ai/api/v1/audio/speech", { model: "m/tts" }),
    );
    expect(out.job).toEqual({ provider: "openrouter.ai", id: "gen-9", attempt: 1 });
  });
});

describe("a command that exits right after reading a response", () => {
  beforeEach(() => vi.stubEnv("MULTIX_HISTORY", "0"));
  afterEach(() => vi.unstubAllEnvs());

  /**
   * A JSON response whose background read (of a clone) lags the caller's own
   * read, as a large or slow body can: the clone's stream answers only later.
   */
  const chunked = (body: unknown) => {
    const res = json(body);
    const text = JSON.stringify(body);
    Object.defineProperty(res, "clone", {
      value: () =>
        new Response(
          new ReadableStream<Uint8Array>({
            async start(controller) {
              await new Promise((resolve) => setTimeout(resolve, 50));
              controller.enqueue(new TextEncoder().encode(text));
              controller.close();
            },
          }),
          { headers: res.headers },
        ),
    });
    return res;
  };
  const big = (id: string) => ({
    id,
    model: "openai/gpt-5.1-2026-01-01",
    usage: { prompt_tokens: 7, completion_tokens: 5, total_tokens: 12, cost: 0.25 },
    padding: "x".repeat(50_000),
  });

  for (const reader of ["json", "text"] as const) {
    it(`keeps usage, served model and job when the body was read with ${reader}()`, async () => {
      const out = await runWith(
        "openrouter",
        [chunked(big("gen-exit"))],
        async () => {
          const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            body: JSON.stringify({ model: "openai/gpt-5.1" }),
          });
          await res[reader]();
        },
        () => {},
        false,
      );
      expect(out.model_requested).toBe("openai/gpt-5.1");
      expect(out.model_resolved).toBe("openai/gpt-5.1-2026-01-01");
      expect(out.job).toEqual({ provider: "openrouter", id: "gen-exit", attempt: 1 });
      expect(out.usage).toMatchObject({ tokens: { total: 12 }, cost_usd: 0.25 });
    });
  }

  it("keeps them when the body was read in chunks from response.body", async () => {
    const out = await runWith(
      "openrouter",
      [chunked(big("gen-chunks"))],
      async () => {
        const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          body: JSON.stringify({ model: "openai/gpt-5.1" }),
        });
        const reader = res.body?.getReader();
        while (reader && !(await reader.read()).done) {}
      },
      () => {},
      false,
    );
    expect(out.model_resolved).toBe("openai/gpt-5.1-2026-01-01");
    expect(out.job).toEqual({ provider: "openrouter", id: "gen-chunks", attempt: 1 });
    expect(out.usage).toMatchObject({ tokens: { total: 12 }, cost_usd: 0.25 });
  });

  it("keeps them when openrouter generate exits right after a response with no image", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key-not-real");
    const noImage = {
      ...big("gen-noimg"),
      choices: [{ message: { role: "assistant", content: "sorry" } }],
    };
    const out = await runWith(
      "openrouter",
      [chunked(noImage)],
      async () => {
        const { Command } = await import("commander");
        const { registerOpenRouterGenerateCommand } = await import(
          "../../../src/providers/openrouter/commands/generate.js"
        );
        const parent = new Command("openrouter").exitOverride();
        registerOpenRouterGenerateCommand(parent);
        const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
          throw new Error(`exit ${code}`);
        }) as typeof process.exit);
        const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
          await expect(
            parent.parseAsync(["generate", "--prompt", "a cat", "--model", "openai/gpt-5.1"], {
              from: "user",
            }),
          ).rejects.toThrow("exit 1");
        } finally {
          exit.mockRestore();
          quiet.mockRestore();
        }
      },
      () => {},
      false,
    );
    expect(out.model_resolved).toBe("openai/gpt-5.1-2026-01-01");
    expect(out.job).toEqual({ provider: "openrouter", id: "gen-noimg", attempt: 1 });
    expect(out.usage).toMatchObject({ tokens: { total: 12 }, cost_usd: 0.25 });
  });

  it("records a body once when both the caller and the background read finish", async () => {
    const out = await runWith("openrouter", [json(big("gen-once"))], async () => {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "openai/gpt-5.1" }),
      });
      await res.json();
    });
    expect(out.usage).toMatchObject({ tokens: { total: 12 }, cost_usd: 0.25 });
    expect(out.provider_ids).toEqual(["gen-once"]);
  });
});
