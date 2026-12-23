/**
 * Optional live probe of a self-hosted VieNeu-TTS v3 Turbo server (free, but
 * it needs a running server). Skipped unless MULTIX_LIVE_TESTS=1 and
 * VIENEU_LOCAL_BASE_URL are both set. Never prints the key.
 */

import { describe, expect, it } from "vitest";
import { localVieneuClient } from "../../../../src/providers/vieneu/client.js";
import {
  getVieneuLocalHealth,
  listVieneuLocalModels,
  listVieneuLocalVoices,
} from "../../../../src/providers/vieneu/local-client.js";
import { streamVieneuLocalSpeech } from "../../../../src/providers/vieneu/local-speech.js";

const enabled = process.env.MULTIX_LIVE_TESTS === "1" && Boolean(process.env.VIENEU_LOCAL_BASE_URL);

describe.skipIf(!enabled)("self-hosted VieNeu-TTS live probe", () => {
  it("is ready and speaks one line at 24 kHz", async () => {
    const client = localVieneuClient();
    expect((await getVieneuLocalHealth(client)).status).toBe("ok");
    expect((await listVieneuLocalModels(client))[0]?.id).toBe("vieneu-v3-turbo");
    const [voice] = await listVieneuLocalVoices(client);
    const result = await streamVieneuLocalSpeech({
      ...client,
      text: "Xin chào Việt Nam.",
      voice: voice?.id,
      sampleRate: 24000,
      stream: "sse",
      maxBytes: 50_000_000,
      timeoutMs: 280_000,
      onChunk: () => {},
    });
    expect(result).toMatchObject({ sample_rate_hz: 24000, completion_proven: true });
    expect(result.bytes).toBeGreaterThan(24_000);
  }, 300_000);
});
