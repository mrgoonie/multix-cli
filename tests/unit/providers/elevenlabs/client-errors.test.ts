/**
 * ElevenLabs client HTTP errors keep the response's Retry-After header, so a
 * 429 classifies as RATE_LIMITED with retry_after_s in the result envelope.
 * Global fetch is stubbed; no network or paid calls.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyError } from "../../../../src/core/error-classify.js";
import { HttpError } from "../../../../src/core/errors.js";
import {
  apiDelete,
  apiGet,
  apiPostBinary,
  apiPostMultipart,
} from "../../../../src/providers/elevenlabs/client.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stub429(headers: Record<string, string>) {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(JSON.stringify({ detail: { status: "concurrent_limit_exceeded" } }), {
        status: 429,
        headers: { "content-type": "application/json", ...headers },
      }),
  );
}

async function caught(call: () => Promise<unknown>): Promise<HttpError> {
  const err = await call().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(HttpError);
  return err as HttpError;
}

const calls: Array<[string, () => Promise<unknown>]> = [
  ["apiPostBinary", () => apiPostBinary("sound-generation", { text: "rain" }, "test-key")],
  ["apiPostMultipart", () => apiPostMultipart("dubbing", new FormData(), "test-key")],
  ["apiDelete", () => apiDelete("voices/abc", "test-key")],
  ["apiGet", () => apiGet("voices/abc", "test-key")],
];

describe("elevenlabs client rate limits", () => {
  it.each(calls)("%s reports retry_after_s from Retry-After", async (_name, call) => {
    stub429({ "retry-after": "7" });
    const err = await caught(call);
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(7000);
    const info = classifyError(err);
    expect(info.code).toBe("RATE_LIMITED");
    expect(info.retry_after_s).toBe(7);
  });

  it.each(calls)("%s leaves retry_after_s unset without the header", async (_name, call) => {
    stub429({});
    const info = classifyError(await caught(call));
    expect(info.code).toBe("RATE_LIMITED");
    expect(info.retry_after_s).toBeUndefined();
  });
});
