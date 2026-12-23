/**
 * Self-hosted VieNeu server client: injected fetch for request shapes, error
 * mapping, backoff and deadlines, and a loopback server that implements the
 * upstream contract for streaming, truncation and multipart cloning.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyError } from "../../../../src/core/error-classify.js";
import {
  cloneVieneuLocalVoice,
  getVieneuLocalHealth,
  listVieneuLocalModels,
  listVieneuLocalVoices,
  vieneuLocalHealthUrl,
} from "../../../../src/providers/vieneu/local-client.js";
import {
  type VieneuLocalSpeechOptions,
  streamVieneuLocalSpeech,
} from "../../../../src/providers/vieneu/local-speech.js";
import {
  type LocalServerBehaviour,
  fullPcm,
  startVieneuLocalServer,
} from "../../../helpers/vieneu-local-server.js";

type Server = Awaited<ReturnType<typeof startVieneuLocalServer>>;
const servers: Server[] = [];
async function serve(behaviour: LocalServerBehaviour = {}): Promise<Server> {
  const server = await startVieneuLocalServer(behaviour);
  servers.push(server);
  return server;
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const TEXT = "Một câu riêng tư, không ai được ghi log.";

function speak(opts: Partial<VieneuLocalSpeechOptions>) {
  const chunks: Uint8Array[] = [];
  const result = streamVieneuLocalSpeech({
    text: TEXT,
    voice: "Mai Anh",
    sampleRate: 48000,
    stream: "sse",
    maxBytes: 1_000_000,
    timeoutMs: 10_000,
    onChunk: (c) => {
      chunks.push(c);
    },
    ...opts,
  });
  return { result, audio: () => Buffer.concat(chunks) };
}

const failure = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("expected a failure");
    },
    (e: Error) => e,
  );

const errorAnswer = (status: number, message: string, headers: Record<string, string> = {}) =>
  new Response(
    JSON.stringify({ error: { message, type: "invalid_request_error", code: status } }),
    {
      status,
      headers: { "content-type": "application/json", ...headers },
    },
  );

describe("streaming", () => {
  it("sends the documented body and proves an SSE stream whole", async () => {
    const server = await serve({ apiKey: "local-secret" });
    const { result, audio } = speak({
      baseUrl: server.baseUrl,
      apiKey: "local-secret",
      sampleRate: 24000,
      sampling: { temperature: 0, top_k: 5 },
    });
    expect(await result).toEqual({
      bytes: 808,
      sample_rate_hz: 24000,
      completion_proven: true,
      request_id: "spk-0a1b2c3d",
      attempts: 1,
    });
    expect(audio().equals(fullPcm())).toBe(true);
    const [request] = server.requests;
    expect(request?.authorization).toBe("Bearer local-secret");
    expect(JSON.parse(Buffer.from(request?.body ?? "", "latin1").toString("utf8"))).toEqual({
      model: "vieneu-v3-turbo",
      input: TEXT,
      voice: "Mai Anh",
      response_format: "pcm",
      stream_format: "sse",
      sample_rate: 24000,
      temperature: 0,
      top_k: 5,
    });
  });

  it("reads raw chunks without claiming the audio is proven whole", async () => {
    const server = await serve();
    const { result, audio } = speak({ baseUrl: server.baseUrl, stream: "audio" });
    expect((await result).completion_proven).toBe(false);
    expect(audio().equals(fullPcm())).toBe(true);
    expect(server.requests[0]?.authorization).toBeUndefined();
  });

  it.each(["sse", "audio"] as const)("fails a %s stream whose connection drops", async (stream) => {
    const server = await serve({ breakAfter: 2 });
    const err = await failure(speak({ baseUrl: server.baseUrl, stream }).result);
    expect(err.message).toMatch(/partial audio is discarded/);
    expect(classifyError(err)).toMatchObject({ code: "NETWORK_ERROR", retryable: true });
  });

  it("fails an SSE stream that ends cleanly without speech.audio.done", async () => {
    const server = await serve({ endAfter: 3 });
    const err = await failure(speak({ baseUrl: server.baseUrl }).result);
    expect(err.message).toMatch(/without speech\.audio\.done/);
  });

  it("fails when fewer samples arrive than the server says it sent", async () => {
    const server = await serve({ claimedSamples: 999 });
    const err = await failure(speak({ baseUrl: server.baseUrl }).result);
    expect(err.message).toMatch(/sent 999 samples but 404 arrived/);
  });

  it("gives up on a stalled stream and frees the server's slot", async () => {
    const server = await serve({ stallAfter: 1 });
    const err = await failure(speak({ baseUrl: server.baseUrl, idleTimeoutMs: 80 }).result);
    expect(err.message).toMatch(/no audio for/);
    await vi.waitFor(() => expect(server.closedEarly()).toBe(1));
  });

  it("stops at the deadline", async () => {
    const server = await serve({ stallAfter: 1 });
    const err = await failure(speak({ baseUrl: server.baseUrl, timeoutMs: 100 }).result);
    expect(classifyError(err).code).toBe("TIMEOUT");
  });

  it("stops when the caller aborts", async () => {
    const server = await serve({ stallAfter: 1 });
    const controller = new AbortController();
    const { result } = speak({
      baseUrl: server.baseUrl,
      signal: controller.signal,
      onChunk: () => controller.abort(),
    });
    expect(await failure(result)).toMatchObject({ code: "CANCELLED" });
    await vi.waitFor(() => expect(server.closedEarly()).toBe(1));
  });

  it("enforces the size cap", async () => {
    const server = await serve();
    const err = await failure(speak({ baseUrl: server.baseUrl, maxBytes: 300 }).result);
    expect(classifyError(err).code).toBe("RESPONSE_TOO_LARGE");
  });

  it("refuses a 200 answer that is not audio, and an odd byte count", async () => {
    const html = async () =>
      new Response("<html>", { headers: { "content-type": "text/html; charset=utf-8" } });
    expect((await failure(speak({ fetch: html }).result)).message).toMatch(/text\/html instead of/);
    const odd = async () =>
      new Response(new Uint8Array(3), { headers: { "content-type": "audio/pcm" } });
    expect((await failure(speak({ fetch: odd, stream: "audio" }).result)).message).toMatch(
      /inside a 16-bit sample/,
    );
  });
});

describe("a full queue", () => {
  it("waits for Retry-After and resends", async () => {
    const server = await serve({ busy: 1 });
    const waits: number[] = [];
    const { result } = speak({ baseUrl: server.baseUrl, onRetry: (ms) => waits.push(ms) });
    expect((await result).attempts).toBe(2);
    expect(waits).toEqual([1000]);
  });

  it("gives up after five attempts with growing waits", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => errorAnswer(429, "server is busy", { "retry-after": "2" }));
    const waits: number[] = [];
    const pending = failure(
      speak({ fetch, timeoutMs: 600_000, onRetry: (ms) => waits.push(ms) }).result,
    );
    await vi.runAllTimersAsync();
    const info = classifyError(await pending);
    expect(info).toMatchObject({ code: "RATE_LIMITED", retryable: true, retry_after_s: 2 });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(waits).toEqual([2000, 2000, 4000, 8000]);
  });

  it("does not wait past the deadline", async () => {
    const fetch = vi.fn(async () => errorAnswer(429, "server is busy", { "retry-after": "60" }));
    const err = await failure(speak({ fetch, timeoutMs: 5000 }).result);
    expect(classifyError(err).code).toBe("RATE_LIMITED");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("cancels while waiting", async () => {
    const controller = new AbortController();
    const err = await failure(
      speak({
        fetch: async () => errorAnswer(429, "server is busy"),
        signal: controller.signal,
        onRetry: () => controller.abort(),
      }).result,
    );
    expect(err).toMatchObject({ code: "CANCELLED" });
  });
});

describe("errors", () => {
  it.each([
    [400, "unknown voice 'X'; see GET /v1/voices", "PROVIDER_REJECTED", /enroll it again/],
    [400, "response_format 'mp3' not supported; use 'pcm' or 'wav'", "PROVIDER_REJECTED", /mp3/],
    [401, "invalid api key", "INVALID_KEY", /VIENEU_LOCAL_API_KEY/],
    [404, "Not Found", "NOT_FOUND", /include \/v1/],
    [503, "speech engine is down", "PROVIDER_UNAVAILABLE", /restart the server/],
  ])("maps %s %s", async (status, message, code, text) => {
    const fetch = vi.fn(async () => errorAnswer(status, message));
    const err = await failure(speak({ fetch, apiKey: "local-secret" }).result);
    expect(classifyError(err)).toMatchObject({ code, http_status: status });
    expect(err.message).toMatch(text);
    expect(err.message).not.toContain(TEXT);
    expect(err.message).not.toContain("local-secret");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("explains an offline server", async () => {
    const server = await serve();
    await server.close();
    const err = await failure(speak({ baseUrl: server.baseUrl }).result);
    expect(classifyError(err)).toMatchObject({ code: "NETWORK_ERROR", retryable: true });
    expect(err.message).toMatch(/is the VieNeu-TTS server running/);
  });

  it("does not follow a redirect to another host", async () => {
    const urls: string[] = [];
    const fetch = async (url: string) => {
      urls.push(url);
      return new Response(null, { status: 307, headers: { location: "https://evil.example/v1" } });
    };
    await failure(speak({ fetch, apiKey: "local-secret" }).result);
    expect(urls).toHaveLength(1);
  });
});

describe("discovery and cloning", () => {
  it("finds /health beside /v1", () => {
    expect(vieneuLocalHealthUrl("http://127.0.0.1:8000/v1/")).toBe("http://127.0.0.1:8000/health");
    expect(vieneuLocalHealthUrl("https://tts.example/vn/v1")).toBe("https://tts.example/vn/health");
  });

  it("reads health, models and voices", async () => {
    const server = await serve();
    expect(await getVieneuLocalHealth(server)).toMatchObject({ status: "ok", max_streams: 1 });
    expect((await listVieneuLocalModels(server))[0]).toMatchObject({
      id: "vieneu-v3-turbo",
      sample_rates: [48000, 24000, 16000, 8000],
    });
    expect((await listVieneuLocalVoices(server)).map((v) => v.id)).toEqual(["Mai Anh", "Minh Đức"]);
  });

  it("reports a dead engine from /health", async () => {
    const server = await serve({ engineDown: true });
    const err = await failure(getVieneuLocalHealth(server));
    expect(err.message).toMatch(/scheduler is down/);
  });

  it("enrolls a clip and speaks with it at once", async () => {
    const server = await serve();
    const clip = new Blob([new Uint8Array(64)]);
    const voice = await cloneVieneuLocalVoice({
      ...server,
      name: "Giọng Tôi",
      clip,
      filename: "reference.wav",
      denoise: false,
    });
    expect(voice).toEqual({ id: "Giọng Tôi", name: "Giọng Tôi", description: null });
    const form = server.requests[0]?.body ?? "";
    expect(form).toMatch(/name="denoise"\r\n\r\nfalse/);
    expect(form).toContain('filename="reference.wav"');
    expect(form).not.toContain('name="description"');
    const { result } = speak({ baseUrl: server.baseUrl, voice: "Giọng Tôi" });
    expect((await result).completion_proven).toBe(true);
  });

  it("maps a name collision and an oversized clip", async () => {
    const server = await serve();
    const input = { ...server, clip: new Blob([new Uint8Array(4)]), filename: "reference.wav" };
    expect(await failure(cloneVieneuLocalVoice({ ...input, name: "Mai Anh" }))).toMatchObject({
      status: 409,
      message: expect.stringMatching(/another --name/),
    });
    const fetch = async () => errorAnswer(413, "reference clip larger than 20 MB");
    expect(await failure(cloneVieneuLocalVoice({ ...input, name: "A", fetch }))).toMatchObject({
      status: 413,
      message: expect.stringMatching(/3 to 8 seconds/),
    });
  });
});
