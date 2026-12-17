import { describe, expect, it } from "vitest";
import {
  MetaClient,
  MetaVideoFailedError,
  sseEvents,
} from "../../../../src/providers/meta/client.js";

type Call = { url: string; init?: RequestInit };

function fakeFetch(responses: Array<{ status?: number; body: unknown; sse?: string[] }>) {
  const calls: Call[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = responses.shift() ?? { status: 200, body: {} };
    if (next.sse) {
      const enc = new TextEncoder();
      const chunks = next.sse;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          for (const ch of chunks) c.enqueue(enc.encode(ch));
          c.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    return new Response(JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}

const header = (c: Call | undefined, name: string) => new Headers(c?.init?.headers).get(name);
const jsonBody = (c: Call | undefined) => JSON.parse(String(c?.init?.body));

describe("MetaClient", () => {
  it("requires META_API_KEY", () => {
    expect(() => new MetaClient({ apiKey: " " })).toThrow(/META_API_KEY/);
  });

  it("generates images with bearer auth on /images/generations", async () => {
    const { fetch, calls } = fakeFetch([
      { body: { data: [{ b64_json: "AAAA" }], output_format: "webp" } },
    ]);
    const client = new MetaClient({ apiKey: "k-test", baseUrl: "https://meta.example/v1/", fetch });
    const res = await client.image({ model: "muse-image-2.0", prompt: "fox", n: 2 });
    expect(res.data).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://meta.example/v1/images/generations");
    expect(header(calls[0], "authorization")).toBe("Bearer k-test");
    expect(jsonBody(calls[0])).toEqual({ model: "muse-image-2.0", prompt: "fox", n: 2 });
  });

  it("sends input images to /images/edits as images[].image_url", async () => {
    const { fetch, calls } = fakeFetch([{ body: { data: [{ b64_json: "AAAA" }] } }]);
    const client = new MetaClient({ apiKey: "k", fetch });
    await client.image({
      model: "muse-image-2.0",
      prompt: "@Image1 in snow",
      images: ["data:image/png;base64,AA", "https://x.example/a.png"],
    });
    expect(calls[0]?.url).toBe("https://api.meta.ai/v1/images/edits");
    expect(jsonBody(calls[0]).images).toEqual([
      { image_url: "data:image/png;base64,AA" },
      { image_url: "https://x.example/a.png" },
    ]);
  });

  it("refuses an image response without images", async () => {
    const { fetch } = fakeFetch([{ body: { data: [] } }]);
    await expect(
      new MetaClient({ apiKey: "k", fetch }).image({ model: "m", prompt: "p" }),
    ).rejects.toThrow(/no images/);
  });

  it("creates a video job and polls it to completion", async () => {
    const { fetch, calls } = fakeFetch([
      { body: { id: "video_1", status: "queued", seconds: "8" } },
      { body: { id: "video_1", status: "in_progress", seconds: "8" } },
      {
        body: {
          id: "video_1",
          status: "completed",
          seconds: "8",
          data: { url: "https://cdn/x.mp4" },
        },
      },
    ]);
    const client = new MetaClient({ apiKey: "k", fetch });
    const job = await client.createVideo({ model: "muse-video-2.0", prompt: "p", duration: 8 });
    expect(jsonBody(calls[0])).toEqual({ model: "muse-video-2.0", prompt: "p", duration: 8 });
    const done = await client.waitForVideo(job.id, { timeoutMs: 60_000, sleep: async () => {} });
    expect(done.status).toBe("completed");
    expect(calls[2]?.url).toBe("https://api.meta.ai/v1/videos/video_1");
    expect(client.videoContentUrl("video_1")).toBe("https://api.meta.ai/v1/videos/video_1/content");
  });

  it("reports a failed video with its error code", () => {
    const err = new MetaVideoFailedError({
      id: "video_2",
      status: "failed",
      error: { code: "content_policy_violation", message: "blocked", retryable: false },
    });
    expect(err.message).toMatch(/video_2 failed: content_policy_violation: blocked/);
  });

  it("transcribes with a multipart request and audio part", async () => {
    const { fetch, calls } = fakeFetch([
      { body: { sessionId: "s1", transcript: "hello", audioDurationMs: 1200, turns: [] } },
    ]);
    const client = new MetaClient({ apiKey: "k", fetch });
    const res = await client.transcribe(
      { model: "muse-voice-transcribe-1.0", audioEncoding: "WAV", mode: "DIARIZATION" },
      { bytes: new Uint8Array([1, 2, 3]), filename: "a.wav", mime: "audio/wav" },
    );
    expect(res.transcript).toBe("hello");
    expect(calls[0]?.url).toBe("https://api.meta.ai/v1/asr/transcribe");
    const form = calls[0]?.init?.body as FormData;
    expect(JSON.parse(await (form.get("request") as Blob).text())).toEqual({
      model: "muse-voice-transcribe-1.0",
      audioEncoding: "WAV",
      mode: "DIARIZATION",
    });
    expect((form.get("audio") as File).name).toBe("a.wav");
  });

  it("streams SAM output, one frame line per delta", async () => {
    const line0 = "<0f>0<|box;x1=1;y1=2;x2=3;y2=4;w=10;h=10|><|mask;x=0;y=0;data=2,2,~ab|c|>";
    const line1 = "<2f>1<|box;x1=5;y1=6;x2=7;y2=8;w=10;h=10|><|mask;x=0;y=0;data=1,1,!z|>";
    const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
    const all = [
      ev({ type: "response.created" }),
      ev({ type: "response.output_text.delta", delta: line0 }),
      ev({ type: "response.output_text.delta", delta: line1 }),
      ev({
        type: "response.completed",
        response: { id: "resp_1", usage: { video_frames_processed: 50 } },
      }),
      "data: [DONE]\n\n",
    ].join("");
    // Split mid-event to exercise buffering.
    const { fetch, calls } = fakeFetch([{ body: null, sse: [all.slice(0, 37), all.slice(37)] }]);
    const res = await new MetaClient({ apiKey: "k", fetch }).segment({
      model: "sam-3.1",
      prompt: "bus",
      media: { kind: "video", url: "https://x.example/v.mp4" },
      maskEncoding: "one_bit",
      includeConfidence: true,
    });
    const body = jsonBody(calls[0]);
    expect(body.stream).toBe(true);
    expect(body.store).toBe(false);
    expect(body.metadata).toEqual({ mask_encoding: "one_bit", include_confidence: "true" });
    expect(body.input[0].content[1]).toEqual({
      type: "input_video",
      video_url: "https://x.example/v.mp4",
    });
    expect(header(calls[0], "accept")).toBe("text/event-stream");
    expect(res.id).toBe("resp_1");
    expect(res.frames.map((f) => f.frame)).toEqual([0, 2]);
    expect(res.parse_errors).toBeUndefined();
    expect(res.frames[0]?.objects[0]?.mask).toMatchObject({
      height: 2,
      width: 2,
      encoding: "lossless",
      data: "2,2,~ab|c",
    });
    expect(res.usage).toEqual({ video_frames_processed: 50 });
  });

  it("treats an empty SAM stream as no match, and a missing completion as an error", async () => {
    const done = 'data: {"type":"response.completed","response":{}}\n\n';
    const a = fakeFetch([{ body: null, sse: [done] }]);
    const res = await new MetaClient({ apiKey: "k", fetch: a.fetch }).segment({
      model: "sam-3.1",
      prompt: "x",
      media: { kind: "image", url: "data:image/png;base64,AA" },
    });
    expect(res.frames).toEqual([]);
    const b = fakeFetch([{ body: null, sse: ['data: {"type":"response.created"}\n\n'] }]);
    await expect(
      new MetaClient({ apiKey: "k", fetch: b.fetch }).segment({
        model: "sam-3.1",
        prompt: "x",
        media: { kind: "image", url: "data:image/png;base64,AA" },
      }),
    ).rejects.toThrow(/before response.completed/);
  });

  it("surfaces an incomplete SAM response with its reason", async () => {
    const ev =
      'data: {"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output"}}}\n\n';
    const { fetch } = fakeFetch([{ body: null, sse: [ev] }]);
    await expect(
      new MetaClient({ apiKey: "k", fetch }).segment({
        model: "sam-3.1",
        prompt: "x",
        media: { kind: "image", url: "data:image/png;base64,AA" },
      }),
    ).rejects.toThrow(/incomplete: max_output/);
  });

  it("lists models from GET /models", async () => {
    const { fetch, calls } = fakeFetch([
      {
        body: {
          object: "list",
          data: [{ id: "muse-image-2.0", created: 1765843200 }, { nope: 1 }],
        },
      },
    ]);
    const res = await new MetaClient({ apiKey: "k", fetch }).listModels();
    expect(calls[0]?.url).toBe("https://api.meta.ai/v1/models");
    expect(res.models.map((m) => m.id)).toEqual(["muse-image-2.0"]);
  });
});

describe("sseEvents", () => {
  it("handles CRLF separators and ignores non-JSON frames", async () => {
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(
          enc.encode(': keep-alive\r\n\r\ndata: {"a":1}\r\n\r\ndata: oops\r\n\r\ndata: {"b":2}'),
        );
        c.close();
      },
    });
    const out: unknown[] = [];
    for await (const e of sseEvents(body)) out.push(e);
    expect(out).toEqual([{ a: 1 }, { b: 2 }]);
  });
});
