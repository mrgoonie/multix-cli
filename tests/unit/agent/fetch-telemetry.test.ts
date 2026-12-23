/**
 * The CLI fetch wrapper records provider usage with the host that reported it,
 * so a credit number in the envelope always names its source.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type DryRunRequest,
  installFetchTelemetry,
  settleTelemetry,
  shortenText,
} from "../../../src/agent/fetch-telemetry.js";
import { httpPhases, run, summarizeUsage } from "../../../src/agent/run-state.js";

const original = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = original;
  run.postUsage = [];
  run.getUsage = new Map();
  run.calls = [];
  run.ids = [];
  run.requestModel = undefined;
  run.dryRun = false;
});

describe("installFetchTelemetry", () => {
  it("prefixes usage sources with the responding host", async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "audio/mpeg", "character-cost": "5" },
        }),
    ) as typeof fetch;
    installFetchTelemetry(() => {
      throw new Error("not a dry run");
    });
    await fetch("https://api.elevenlabs.io/v1/text-to-speech/v", {
      method: "POST",
      body: JSON.stringify({ text: "Hi", model_id: "eleven_v4" }),
    });
    await settleTelemetry();
    expect(run.requestModel).toBe("eleven_v4");
    expect(run.postUsage).toHaveLength(1);
    expect(run.postUsage[0]?.credits).toBe(5);
    expect(run.postUsage[0]?.sources).toEqual({
      credits: "api.elevenlabs.io header.character-cost",
    });
  });
});

describe("httpPhases", () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const json = () =>
    new Response("{}", { status: 200, headers: { "content-type": "application/json" } });

  it("times submit, polls and a download to its last byte, however the file is read", async () => {
    const readers: Array<(r: Response) => Promise<unknown>> = [
      (r) => r.arrayBuffer(),
      async (r) => {
        const reader = (r.body as ReadableStream<Uint8Array>).getReader();
        while (!(await reader.read()).done);
      },
    ];
    for (const read of readers) {
      run.calls = [];
      run.startedAt = Date.now();
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (!String(input).endsWith(".mp4")) return json();
        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(new Uint8Array(10));
            await wait(60);
            controller.close();
          },
        });
        return new Response(body, { headers: { "content-type": "video/mp4" } });
      }) as typeof fetch;
      installFetchTelemetry(() => {
        throw new Error("not a dry run");
      });
      await fetch("https://api.example.com/models");
      await fetch("https://api.example.com/jobs", { method: "POST", body: "{}" });
      await fetch("https://api.example.com/jobs/1");
      await wait(30);
      await fetch("https://api.example.com/jobs/1");
      await read(await fetch("https://cdn.example.com/a.mp4"));
      await settleTelemetry();
      const phases = httpPhases();
      expect(Object.keys(phases ?? {}).sort()).toEqual(["download", "poll", "submit"]);
      const [submit, poll, download] = [phases?.submit, phases?.poll, phases?.download];
      expect(poll?.[0]).toBeGreaterThanOrEqual(submit?.[1] ?? Number.NaN);
      expect((poll?.[1] ?? 0) - (poll?.[0] ?? 0)).toBeGreaterThanOrEqual(25);
      expect((download?.[1] ?? 0) - (download?.[0] ?? 0)).toBeGreaterThanOrEqual(50);
    }
  });

  it("counts every JSON read of a run that submits nothing as polling", () => {
    const call = { method: "GET", host: "h", path: "/p", status: 200, ms: 5 };
    run.startedAt = 1000;
    run.calls = [
      { ...call, started: 1100 },
      { ...call, started: 1300 },
    ];
    expect(httpPhases()).toEqual({ poll: [100, 305] });
    run.calls = [call];
    expect(httpPhases()).toBeUndefined();
  });
});

describe("GET usage", () => {
  it("keeps the latest poll when only a per-request header id names the response", async () => {
    let n = 0;
    globalThis.fetch = vi.fn(async () => {
      n++;
      return new Response(JSON.stringify({ status: "done", usage: { cost_usd: 0.5 } }), {
        status: 200,
        headers: { "content-type": "application/json", "x-request-id": `req-${n}` },
      });
    }) as typeof fetch;
    installFetchTelemetry(() => {
      throw new Error("not a dry run");
    });
    await fetch("https://api.example.test/v1/tasks/current");
    await fetch("https://api.example.test/v1/tasks/current");
    await settleTelemetry();
    expect(summarizeUsage()?.cost_usd).toBe(0.5);
  });
});

describe("dry-run request body", () => {
  async function dryRunBody(body: BodyInit): Promise<DryRunRequest> {
    const inner = vi.fn();
    globalThis.fetch = inner as unknown as typeof fetch;
    let seen: DryRunRequest | undefined;
    installFetchTelemetry((request) => {
      seen = request;
      throw new Error("dry run stop");
    });
    run.dryRun = true;
    await expect(
      fetch("https://openrouter.ai/api/v1/x?key=k", { method: "POST", body }),
    ).rejects.toThrow("dry run stop");
    expect(inner).not.toHaveBeenCalled();
    if (!seen) throw new Error("onDryRun was not called");
    return seen;
  }

  it("redacts URL query strings in nested values and keeps origin and path", async () => {
    const request = await dryRunBody(
      JSON.stringify({
        model: "m",
        input_audio: { url: "https://cdn.example.com/x/talk.m4a?sig=SECRETSIG", format: "m4a" },
        image_urls: [
          "https://bucket.s3.amazonaws.com/a.png?X-Amz-Signature=AMZSECRET&X-Amz-Expires=60",
          "http://r2.example.dev/b.jpg?token=R2SECRET#frag",
          "https://plain.example.com/c.png",
        ],
        prompt: "describe https://host.example/p.png?se=2026&sig=INLINESECRET please",
      }),
    );
    const text = JSON.stringify(request);
    for (const secret of ["SECRETSIG", "AMZSECRET", "R2SECRET", "INLINESECRET", "X-Amz-Expires"]) {
      expect(text).not.toContain(secret);
    }
    expect(request.url).toBe("https://openrouter.ai/api/v1/x");
    expect(request.body).toEqual({
      model: "m",
      input_audio: { url: "https://cdn.example.com/x/talk.m4a?[redacted]", format: "m4a" },
      image_urls: [
        "https://bucket.s3.amazonaws.com/a.png?[redacted]",
        "http://r2.example.dev/b.jpg?[redacted]",
        "https://plain.example.com/c.png",
      ],
      prompt: "describe https://host.example/p.png?[redacted] please",
    });
  });

  it("redacts the whole query even when the URL holds quote characters", async () => {
    const request = await dryRunBody(
      JSON.stringify({
        a: "https://cdn.example.com/it's.png?sig=QUOTESECRET",
        b: "https://a.example/x?name=it's&sig=QUOTESECRET2",
      }),
    );
    expect(JSON.stringify(request)).not.toContain("QUOTESECRET");
    expect(request.body).toEqual({
      a: "https://cdn.example.com/it's.png?[redacted]",
      b: "https://a.example/x?[redacted]",
    });
  });

  it("redacts fragment tokens, userinfo, queries after a space and before the length cap", async () => {
    const long = `https://bucket.s3.amazonaws.com/a.png?X-Amz-Signature=${"S".repeat(500)}LEAK5`;
    const request = await dryRunBody(
      JSON.stringify({
        a: "https://r2.example.com/b.png#access_token=LEAK1",
        b: "https://cdn.example.com/my photo.png?sig=LEAK2",
        c: "https://user:LEAK3@x.com/a.png",
        d: "see https://u:LEAK4@x.com/a.png?w=1 and https://x.com/b?a=it's&sig=LEAK6 ok",
        e: long,
      }),
    );
    expect(JSON.stringify(request)).not.toMatch(/LEAK/);
    expect(request.body).toEqual({
      a: "https://r2.example.com/b.png?[redacted]",
      b: "https://cdn.example.com/my photo.png?[redacted]",
      c: "https://x.com/a.png",
      d: "see https://x.com/a.png?[redacted] and https://x.com/b?[redacted] ok",
      e: "https://bucket.s3.amazonaws.com/a.png?[redacted]",
    });
  });

  it("redacts URL query strings in form fields", async () => {
    const form = new FormData();
    form.append("image_url", "https://cdn.example.com/a.png?sig=FORMSECRET");
    const request = await dryRunBody(form);
    expect(request.body).toEqual({ image_url: "https://cdn.example.com/a.png?[redacted]" });
  });

  it("shows the value of a model-selecting header but never the Authorization value", async () => {
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
    let seen: DryRunRequest | undefined;
    installFetchTelemetry((request) => {
      seen = request;
      throw new Error("dry run stop");
    });
    run.dryRun = true;
    await expect(
      fetch("https://api.fish.audio/v1/tts", {
        method: "POST",
        headers: { Authorization: "Bearer FISHSECRET", model: "drama-3" },
        body: JSON.stringify({ text: "Hi", format: "mp3" }),
      }),
    ).rejects.toThrow("dry run stop");
    expect(seen?.headers).toEqual(expect.arrayContaining(["authorization", "model"]));
    expect(seen?.header_values).toEqual({ model: "drama-3" });
    expect(JSON.stringify(seen)).not.toContain("FISHSECRET");
  });
});

describe("shortenText (Codex EXEC dry-run args)", () => {
  it("redacts every URL query, plain or signed, and caps long text", () => {
    expect(shortenText("--image")).toBe("--image");
    expect(shortenText("https://x.example.com/a.png?auth=SECRET")).toBe(
      "https://x.example.com/a.png?[redacted]",
    );
    expect(shortenText("draw https://www.youtube.com/watch?v=abc as a poster")).toBe(
      "draw https://www.youtube.com/watch?[redacted] as a poster",
    );
    expect(shortenText("x".repeat(401))).toBe("<401 chars>");
    expect(shortenText("data:image/png;base64,AAAA")).toBe("<26 chars>");
  });
});
