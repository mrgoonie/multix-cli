/**
 * A loopback HTTP server with the contract of the self-hosted VieNeu-TTS v3
 * Turbo server (apps/openai_speech.py in pnnbao97/VieNeu-TTS): the same
 * routes, validation, status codes, error shape, chunked bodies and SSE
 * events. The "speech" is a counting PCM ramp, so tests can compare samples.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";

const RATES = [48000, 24000, 16000, 8000];
const LABEL = /^[^\W_][\w .-]{0,63}$/u;
const BUILTIN = [
  { id: "Mai Anh", name: "Mai Anh", description: "Nữ miền Bắc", gender: "female", featured: true },
  {
    id: "Minh Đức",
    name: "Minh Đức",
    description: "Nam miền Bắc",
    gender: "male",
    featured: false,
  },
];

export interface LocalServerRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  body: string;
}

export interface LocalServerBehaviour {
  apiKey?: string;
  /** Answer this many speech requests with 429 first. */
  busy?: number;
  /** Destroy the connection after this many audio pieces. */
  breakAfter?: number;
  /** End the body cleanly after this many pieces, without speech.audio.done. */
  endAfter?: number;
  /** Stop sending after this many pieces but keep the connection open. */
  stallAfter?: number;
  /** The speech scheduler died: /health and /audio/speech answer 503. */
  engineDown?: boolean;
  /** Claim this many samples in speech.audio.done. */
  claimedSamples?: number;
}

/** The PCM each request yields: 4 pieces of 101 samples. */
export const PIECES = 4;
export const PIECE_SAMPLES = 101;
export function piece(index: number): Buffer {
  const out = Buffer.alloc(PIECE_SAMPLES * 2);
  for (let i = 0; i < PIECE_SAMPLES; i++) out.writeInt16LE(index * PIECE_SAMPLES + i, i * 2);
  return out;
}
export const fullPcm = () => Buffer.concat(Array.from({ length: PIECES }, (_, i) => piece(i)));

export async function startVieneuLocalServer(behaviour: LocalServerBehaviour = {}) {
  const requests: LocalServerRequest[] = [];
  const cloned = new Map<string, string>();
  let closedEarly = 0;

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const { authorization } = req.headers;
    requests.push({ method: req.method ?? "", path, authorization, body: raw.toString("latin1") });
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    const fail = (status: number, message: string, headers: Record<string, string> = {}) =>
      json(status, { error: { message, type: "invalid_request_error", code: status } }, headers);

    if (path === "/health") {
      const body = {
        status: behaviour.engineDown ? "error" : "ok",
        backend: "onnx",
        max_streams: 1,
        active: 0,
        waiting: 0,
        sample_rate: 48000,
      };
      return behaviour.engineDown
        ? json(503, { ...body, error: "stream scheduler is down: RuntimeError()" })
        : json(200, body);
    }
    if (behaviour.apiKey && authorization !== `Bearer ${behaviour.apiKey}`) {
      return fail(401, "invalid api key");
    }
    if (path === "/v1/models") {
      return json(200, {
        object: "list",
        data: [
          {
            id: "vieneu-v3-turbo",
            object: "model",
            sample_rate: 48000,
            backend: "onnx",
            max_streams: 1,
            response_formats: ["pcm", "wav"],
            stream_formats: ["audio", "sse"],
            sample_rates: RATES,
          },
        ],
      });
    }
    if (path === "/v1/voices" && req.method === "GET") {
      const mine = [...cloned].map(([id, description]) => ({ id, name: id, description }));
      return json(200, {
        object: "list",
        data: [...BUILTIN.map((v) => ({ ...v, aliases: [] })), ...mine],
      });
    }
    if (path === "/v1/voices") {
      const form = await new Response(raw, {
        headers: { "content-type": req.headers["content-type"] ?? "" },
      }).formData();
      const name = String(form.get("name") ?? "");
      const file = form.get("file");
      const description = String(form.get("description") ?? "");
      if (!LABEL.test(name.normalize("NFC").replace(/\p{L}/gu, "a"))) {
        return fail(400, "voice name: 1-64 letters, digits, spaces, '.', '-' or '_'");
      }
      if (BUILTIN.some((v) => v.id === name)) {
        return fail(409, `'${name}' is a built-in voice; choose another name`);
      }
      if (!(file instanceof Blob)) return fail(400, "file: Field required");
      if (file.size > 20 * 1024 * 1024) return fail(413, "reference clip larger than 20 MB");
      cloned.set(name, description);
      return json(200, { id: name, name, description });
    }
    if (path !== "/v1/audio/speech") return fail(404, "Not Found");

    const body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    const rate = Number(body.sample_rate ?? 48000);
    const voice = body.voice as string | undefined;
    if (body.response_format !== "pcm" && body.response_format !== "wav") {
      return fail(
        400,
        `response_format '${body.response_format}' not supported; use 'pcm' or 'wav'`,
      );
    }
    if (!RATES.includes(rate)) return fail(400, `sample_rate must be one of (${RATES.join(", ")})`);
    if (voice && !BUILTIN.some((v) => v.id === voice) && !cloned.has(voice)) {
      return fail(400, `unknown voice '${voice}'; see GET /v1/voices`);
    }
    if (behaviour.engineDown) {
      return fail(503, "speech engine is down; restart the server (see /health)");
    }
    if ((behaviour.busy ?? 0) > 0) {
      behaviour.busy = (behaviour.busy ?? 0) - 1;
      return fail(429, "too many concurrent streams; try again shortly", { "retry-after": "1" });
    }
    const sse = body.stream_format === "sse";
    res.on("close", () => {
      if (!res.writableFinished) closedEarly++;
    });
    res.writeHead(200, {
      "content-type": sse ? "text/event-stream" : "audio/pcm",
      "x-request-id": "spk-0a1b2c3d",
      "x-sample-rate": String(rate),
      "cache-control": "no-store",
    });
    const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
    for (let i = 0; i < PIECES; i++) {
      if (behaviour.breakAfter === i) {
        // Let what was written reach the client before the connection drops.
        await new Promise((r) => setTimeout(r, 30));
        return void res.destroy();
      }
      if (behaviour.endAfter === i) return void res.end();
      if (behaviour.stallAfter === i) return;
      const audio = piece(i);
      res.write(
        sse ? event({ type: "speech.audio.delta", audio: audio.toString("base64") }) : audio,
      );
    }
    const samples = behaviour.claimedSamples ?? PIECES * PIECE_SAMPLES;
    if (sse) {
      const usage = { output_samples: samples, sample_rate: rate, seconds: samples / rate };
      res.write(event({ type: "speech.audio.done", usage }));
    }
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    host: `127.0.0.1:${port}`,
    requests,
    behaviour,
    /** Speech responses whose client went away before they ended. */
    closedEarly: () => closedEarly,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
