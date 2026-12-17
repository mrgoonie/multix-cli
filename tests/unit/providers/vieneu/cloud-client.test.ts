/**
 * VieNeu Cloud API v4 client with an injected fetch (no network, no paid
 * call): billing-safe async submission (one Idempotency-Key and one body on
 * every attempt, 409/422 handling, ambiguous failures), SSE and raw
 * streaming (done, error, premature end, keep-alive, split events), error
 * mapping for both error shapes, and that the key never leaves the API host.
 */

import { describe, expect, it } from "vitest";
import { HttpError, MultixError, ProviderError } from "../../../../src/core/errors.js";
import {
  createVieneuSpeech,
  getVieneuJobs,
  listVieneuVoices,
  parseVieneuError,
  streamVieneuSpeech,
  submitVieneuJob,
} from "../../../../src/providers/vieneu/cloud-client.js";

const KEY = "vn_test_SECRET_KEY_VALUE";
const BASE = "https://api.vieneu.io/api/v1";

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: string | undefined;
}

type Step = Response | Error | ((call: Call) => Response);

function fakeFetch(steps: Step[]) {
  const calls: Call[] = [];
  const fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const call: Call = {
      url: input,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    const step = steps.shift();
    if (!step) throw new Error(`unexpected request ${input}`);
    if (step instanceof Error) throw step;
    return typeof step === "function" ? step(call) : step;
  };
  return { fetch, calls };
}

function netError(code: string): Error {
  const cause = Object.assign(new Error(`socket ${code}`), { code });
  return Object.assign(new TypeError("fetch failed"), { cause });
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const noSleep = async () => {};
const JOB_BODY = { text: "Xin chào Việt Nam, đây là một đoạn văn dài.", voiceId: "ngoc-lan" };
const IDEM = "6f1c2e0a-7b3d-4c58-9e21-0a5d3b7f9c44";

describe("submitVieneuJob", () => {
  it("resends the same key and body after a connection reset and reports the replay", async () => {
    const { fetch, calls } = fakeFetch([
      netError("ECONNRESET"),
      json(
        201,
        { jobId: "job-1", status: "queued" },
        { "idempotent-replayed": "true", "x-tokens-charged": "110", "x-request-id": "rid-1" },
      ),
    ]);
    const result = await submitVieneuJob({
      apiKey: KEY,
      fetch,
      body: JOB_BODY,
      idempotencyKey: IDEM,
      sleep: noSleep,
    });
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.headers.get("idempotency-key"))).toEqual([IDEM, IDEM]);
    expect(calls[0]?.body).toBe(calls[1]?.body);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual(JOB_BODY);
    expect(calls[0]?.url).toBe(`${BASE}/tts`);
    expect(result).toMatchObject({
      job: { jobId: "job-1", status: "queued" },
      replayed: true,
      attempts: 2,
      idempotency_key: IDEM,
      tokens_charged: 110,
      request_id: "rid-1",
    });
  });

  it("waits out 409 IDEMPOTENCY_IN_FLIGHT with the same key, honouring Retry-After", async () => {
    const waits: number[] = [];
    const { fetch, calls } = fakeFetch([
      json(
        409,
        { statusCode: 409, message: "in flight", code: "IDEMPOTENCY_IN_FLIGHT" },
        { "retry-after": "1" },
      ),
      json(201, { jobId: "job-2", status: "completed", audioUrl: "https://cdn.example/a.wav" }),
    ]);
    const result = await submitVieneuJob({
      apiKey: KEY,
      fetch,
      body: JOB_BODY,
      idempotencyKey: IDEM,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(waits).toEqual([1000]);
    expect(calls.map((c) => c.headers.get("idempotency-key"))).toEqual([IDEM, IDEM]);
    expect(result.job.status).toBe("completed");
  });

  it("never retries 422 IDEMPOTENCY_KEY_REUSED or a plain 400", async () => {
    for (const [status, code] of [
      [422, "IDEMPOTENCY_KEY_REUSED"],
      [400, "VOICE_NOT_FOUND"],
    ] as const) {
      const { fetch, calls } = fakeFetch([
        json(status, { statusCode: status, message: "no", code }),
      ]);
      const error = await submitVieneuJob({
        apiKey: KEY,
        fetch,
        body: JOB_BODY,
        idempotencyKey: IDEM,
        sleep: noSleep,
      }).catch((e: unknown) => e);
      expect(calls).toHaveLength(1);
      expect(error).toBeInstanceOf(HttpError);
      expect((error as HttpError).status).toBe(status);
      expect((error as Error).message).toContain(code);
    }
  });

  it("gives up after bounded attempts with UNKNOWN_REMOTE_STATE naming the key to resubmit", async () => {
    const { fetch, calls } = fakeFetch([
      netError("ECONNRESET"),
      new Response("<html>502 Bad Gateway</html>", { status: 502 }),
      netError("UND_ERR_HEADERS_TIMEOUT"),
    ]);
    const error = await submitVieneuJob({
      apiKey: KEY,
      fetch,
      body: JOB_BODY,
      idempotencyKey: IDEM,
      maxAttempts: 3,
      sleep: noSleep,
    }).catch((e: unknown) => e);
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((c) => c.headers.get("idempotency-key")))).toEqual(new Set([IDEM]));
    expect(new Set(calls.map((c) => c.body)).size).toBe(1);
    expect(error).toBeInstanceOf(MultixError);
    expect((error as MultixError).code).toBe("UNKNOWN_REMOTE_STATE");
    expect((error as Error).message).toContain(`--idempotency-key ${IDEM}`);
    expect((error as Error).message).not.toContain(KEY);
  });

  it("asks again under the same key when a 2xx answer is lost or unreadable", async () => {
    const { fetch, calls } = fakeFetch([
      new Response("not json", { status: 201 }),
      json(201, { jobId: "job-5", status: "queued" }, { "idempotent-replayed": "true" }),
    ]);
    const result = await submitVieneuJob({
      apiKey: KEY,
      fetch,
      body: JOB_BODY,
      idempotencyKey: IDEM,
      sleep: noSleep,
    });
    expect(calls.map((c) => c.headers.get("idempotency-key"))).toEqual([IDEM, IDEM]);
    expect(result).toMatchObject({ replayed: true, job: { jobId: "job-5" } });
  });

  it("asks again under the same key when a 2xx JSON answer has no jobId", async () => {
    const { fetch, calls } = fakeFetch([
      json(201, { status: "queued" }),
      json(201, { jobId: "job-6", status: "queued" }, { "idempotent-replayed": "true" }),
    ]);
    const result = await submitVieneuJob({
      apiKey: KEY,
      fetch,
      body: JOB_BODY,
      idempotencyKey: IDEM,
      sleep: noSleep,
    });
    expect(calls.map((c) => c.headers.get("idempotency-key"))).toEqual([IDEM, IDEM]);
    expect(result).toMatchObject({ replayed: true, job: { jobId: "job-6" } });
  });

  it("retries a JSON 5xx under the same key and keeps the key after a later 4xx", async () => {
    const { fetch, calls } = fakeFetch([
      json(500, { statusCode: 500, message: "boom" }),
      json(400, { statusCode: 400, message: "Unknown voice", code: "VOICE_NOT_FOUND" }),
    ]);
    const error = await submitVieneuJob({
      apiKey: KEY,
      fetch,
      body: JOB_BODY,
      idempotencyKey: IDEM,
      sleep: noSleep,
    }).catch((e: unknown) => e);
    expect(calls).toHaveLength(2);
    expect((error as MultixError).code).toBe("UNKNOWN_REMOTE_STATE");
    expect((error as Error).message).toContain(`--idempotency-key ${IDEM}`);
  });

  it("names the key when a long rate limit follows an ambiguous attempt", async () => {
    const { fetch } = fakeFetch([
      netError("ECONNRESET"),
      json(429, { statusCode: 429, message: "cap" }, { "retry-after": "3600" }),
    ]);
    const error = await submitVieneuJob({
      apiKey: KEY,
      fetch,
      body: JOB_BODY,
      idempotencyKey: IDEM,
      sleep: noSleep,
    }).catch((e: unknown) => e);
    expect((error as MultixError).code).toBe("UNKNOWN_REMOTE_STATE");
    expect((error as Error).message).toContain(IDEM);
  });

  it("does not call a refused connection ambiguous (nothing reached VieNeu)", async () => {
    const { fetch } = fakeFetch([netError("ECONNREFUSED"), netError("ECONNREFUSED")]);
    const error = await submitVieneuJob({
      apiKey: KEY,
      fetch,
      body: JOB_BODY,
      idempotencyKey: IDEM,
      maxAttempts: 2,
      sleep: noSleep,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as MultixError).code).not.toBe("UNKNOWN_REMOTE_STATE");
  });

  it("rejects an invalid key before sending", async () => {
    const { fetch, calls } = fakeFetch([]);
    await expect(
      submitVieneuJob({ apiKey: KEY, fetch, body: JOB_BODY, idempotencyKey: "short" }),
    ).rejects.toBeInstanceOf(ProviderError);
    expect(calls).toHaveLength(0);
  });
});

describe("createVieneuSpeech", () => {
  const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);

  it("returns the audio with billing headers and sends the key only to the API host", async () => {
    const { fetch, calls } = fakeFetch([
      new Response(MP3, {
        headers: {
          "content-type": "audio/mpeg",
          "x-tokens-charged": "50",
          "x-tokens-remaining": "9000",
          "x-vieneu-job-id": "lib-1",
        },
      }),
    ]);
    const speech = await createVieneuSpeech({
      apiKey: KEY,
      fetch,
      maxBytes: 1024,
      body: { input: "Xin chào", voice: "Ngọc Lan", response_format: "mp3" },
    });
    expect(calls[0]?.url).toBe(`${BASE}/audio/speech`);
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(speech).toMatchObject({
      mime: "audio/mpeg",
      tokens_charged: 50,
      tokens_remaining: 9000,
      job_id: "lib-1",
    });
    expect(speech.audio.byteLength).toBe(MP3.byteLength);
  });

  it("refuses a redirect to another host instead of forwarding the key", async () => {
    const { fetch, calls } = fakeFetch([
      new Response(null, { status: 307, headers: { location: "https://evil.example/speech" } }),
    ]);
    await expect(
      createVieneuSpeech({
        apiKey: KEY,
        fetch,
        maxBytes: 1024,
        body: { input: "Xin chào", response_format: "mp3" },
      }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it("maps the OpenAI error shape with a next step and the request id", async () => {
    const { fetch } = fakeFetch([
      json(
        400,
        { error: { message: "Unknown voice", type: "invalid_request_error", param: "voice" } },
        { "x-request-id": "rid-9" },
      ),
    ]);
    const error = (await createVieneuSpeech({
      apiKey: KEY,
      fetch,
      maxBytes: 1024,
      body: { input: "Xin chào", voice: "vieneu-x", response_format: "mp3" },
    }).catch((e: unknown) => e)) as HttpError;
    expect(error.status).toBe(400);
    expect(error.message).toContain("Unknown voice (param voice)");
    expect(error.message).toContain("voices list");
    expect(error.message).toContain("rid-9");
  });

  it("treats a connection reset or an edge 5xx page as unknown remote state", async () => {
    for (const step of [
      netError("ECONNRESET"),
      new Response("<html>504</html>", { status: 504, headers: { "content-type": "text/html" } }),
    ]) {
      const { fetch } = fakeFetch([step]);
      const error = await createVieneuSpeech({
        apiKey: KEY,
        fetch,
        maxBytes: 1024,
        body: { input: "Xin chào", response_format: "mp3" },
      }).catch((e: unknown) => e);
      expect((error as MultixError).code).toBe("UNKNOWN_REMOTE_STATE");
    }
  });

  it("explains 403 quota and 429 cap answers", async () => {
    const { fetch } = fakeFetch([
      json(403, { error: { message: "Insufficient tokens", type: "insufficient_quota" } }),
      json(
        429,
        { error: { message: "Too many", type: "rate_limit_exceeded" } },
        { "retry-after": "5" },
      ),
      new Response("Too Many Requests", { status: 429 }),
    ]);
    const body = { input: "Xin chào", response_format: "mp3" as const };
    const quota = (await createVieneuSpeech({ apiKey: KEY, fetch, maxBytes: 9, body }).catch(
      (e: unknown) => e,
    )) as HttpError;
    expect(quota.message).toContain("top up or renew");
    const cap = (await createVieneuSpeech({ apiKey: KEY, fetch, maxBytes: 9, body }).catch(
      (e: unknown) => e,
    )) as HttpError;
    expect(cap.retryAfterMs).toBe(5000);
    expect(cap.message).toContain("wait for Retry-After");
    const edge = (await createVieneuSpeech({ apiKey: KEY, fetch, maxBytes: 9, body }).catch(
      (e: unknown) => e,
    )) as HttpError;
    expect(edge.message).toContain("edge proxy");
  });
});

function sseResponse(chunks: string[], headers: Record<string, string> = {}): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "x-sample-rate": "24000", ...headers },
  });
}

const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));

describe("streamVieneuSpeech", () => {
  const body = {
    input: "Xin chào",
    response_format: "pcm" as const,
    stream_format: "sse" as const,
  };

  it("joins SSE deltas, skips keep-alive comments and needs speech.audio.done", async () => {
    const delta1 = JSON.stringify({ type: "speech.audio.delta", audio: b64([1, 2, 3, 4]) });
    const delta2 = JSON.stringify({ type: "speech.audio.delta", audio: b64([5, 6]) });
    const { fetch } = fakeFetch([
      sseResponse([
        ": keep-alive\n\n",
        `data: ${delta1.slice(0, 10)}`,
        `${delta1.slice(10)}\n\n`,
        `data: ${delta2}\r\n\r\n`,
        `data: ${JSON.stringify({ type: "speech.audio.done" })}\n\n`,
      ]),
    ]);
    const chunks: number[] = [];
    const result = await streamVieneuSpeech({
      apiKey: KEY,
      fetch,
      body,
      maxBytes: 1024,
      onChunk: (c) => {
        chunks.push(...c);
      },
    });
    expect(chunks).toEqual([1, 2, 3, 4, 5, 6]);
    expect(result).toMatchObject({ bytes: 6, completion_proven: true, sample_rate_hz: 24000 });
  });

  it("fails on speech.audio.error and on an end before speech.audio.done", async () => {
    const delta = JSON.stringify({ type: "speech.audio.delta", audio: b64([1, 2]) });
    const error = JSON.stringify({ type: "speech.audio.error", error: { message: "worker died" } });
    for (const [events, expected] of [
      [[`data: ${delta}\n\n`, `data: ${error}\n\n`], "worker died"],
      [[`data: ${delta}\n\n`], "without speech.audio.done"],
    ] as const) {
      const { fetch } = fakeFetch([sseResponse([...events])]);
      await expect(
        streamVieneuSpeech({ apiKey: KEY, fetch, body, maxBytes: 1024, onChunk: () => {} }),
      ).rejects.toThrow(expected);
    }
  });

  it("streams raw audio but does not claim it is complete", async () => {
    const { fetch } = fakeFetch([
      new Response(new Uint8Array([9, 9, 9, 9]), {
        headers: { "content-type": "application/octet-stream", "x-sample-rate": "24000" },
      }),
    ]);
    const result = await streamVieneuSpeech({
      apiKey: KEY,
      fetch,
      body: { ...body, stream_format: "audio" },
      maxBytes: 1024,
      onChunk: () => {},
    });
    expect(result).toMatchObject({ bytes: 4, completion_proven: false });
  });

  it("stops past maxBytes", async () => {
    const delta = JSON.stringify({ type: "speech.audio.delta", audio: b64([1, 2, 3, 4]) });
    const { fetch } = fakeFetch([sseResponse([`data: ${delta}\n\n`])]);
    await expect(
      streamVieneuSpeech({ apiKey: KEY, fetch, body, maxBytes: 2, onChunk: () => {} }),
    ).rejects.toThrow(/larger than 2 bytes/);
  });
});

describe("voices and jobs", () => {
  it("lists v4 voices with their metadata, without a key", async () => {
    const { fetch, calls } = fakeFetch([
      json(200, {
        voices: [
          {
            id: "ngoc-lan",
            name: "Ngọc Lan",
            gender: "female",
            region: "south",
            engine: "v4",
            kind: "catalog",
          },
          { name: "no id" },
        ],
        count: 2,
      }),
    ]);
    const voices = await listVieneuVoices({ fetch });
    expect(calls[0]?.url).toBe(`${BASE}/voices?engine=v4`);
    expect(calls[0]?.headers.get("authorization")).toBeNull();
    expect(voices).toEqual([
      expect.objectContaining({ id: "ngoc-lan", region: "south", engine: "v4", kind: "catalog" }),
    ]);
  });

  it("treats a voices answer with an error field as a retryable failure", async () => {
    const { fetch } = fakeFetch([
      json(200, { voices: [], count: 0, error: "Could not fetch voices" }),
    ]);
    const error = (await listVieneuVoices({ fetch }).catch((e: unknown) => e)) as HttpError;
    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(503);
  });

  it("polls several jobs in one batch request", async () => {
    const { fetch, calls } = fakeFetch([
      json(200, { jobs: [{ jobId: "a", status: "processing" }], missing: ["b"] }),
    ]);
    const batch = await getVieneuJobs({ apiKey: KEY, fetch, jobIds: ["a", "b"] });
    expect(calls[0]?.url).toBe(`${BASE}/tts?ids=a,b`);
    expect(batch.missing).toEqual(["b"]);
    expect(batch.jobs[0]?.status).toBe("processing");
  });

  it("parses both error shapes", () => {
    expect(parseVieneuError('{"statusCode":403,"message":"Insufficient tokens"}')).toMatchObject({
      message: "Insufficient tokens",
      json: true,
    });
    expect(parseVieneuError("<html>bad gateway</html>").json).toBe(false);
  });
});
