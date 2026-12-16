/**
 * Optional live probe of the native Fish Audio API (paid, about $0.03 at the
 * Drama 3 list price of $50 per million UTF-8 bytes). Skipped unless
 * MULTIX_LIVE_TESTS=1 and FISH_API_KEY are both set. Sends two Drama 3
 * requests, each once: one English line, and the Vietnamese three-speaker
 * scene from fixtures/drama3-scene-vi.turns.json. Each audio file is kept with
 * its receipt (the `fish tts --json` result: model header sent, UTF-8 bytes,
 * estimate, SHA-256, duration) in MULTIX_FISH_LIVE_OUT, or a new temp
 * directory, so the scene can be checked by ear. The receipts never hold the
 * key, and the test never prints it.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "../../../../src/core/logger.js";
import { type FishTtsResult, runFishTts } from "../../../../src/providers/fish/commands/tts.js";
import { turnsToSpeakerText } from "../../../../src/providers/fish/tts-request.js";

const enabled = process.env.MULTIX_LIVE_TESTS === "1" && Boolean(process.env.FISH_API_KEY);

describe.skipIf(!enabled)("Fish Audio native Drama 3 live probe", () => {
  let outDir = "";
  const logger = createLogger({ verbose: false, stderr: true });

  beforeAll(() => {
    outDir = process.env.MULTIX_FISH_LIVE_OUT
      ? path.resolve(process.env.MULTIX_FISH_LIVE_OUT)
      : fs.mkdtempSync(path.join(os.tmpdir(), "multix-fish-live-"));
    fs.mkdirSync(outDir, { recursive: true });
    console.error(`Fish live probe: audio and receipts in ${outDir}`);
  });

  const keepReceipt = (name: string, result: FishTtsResult) =>
    fs.writeFileSync(path.join(outDir, `${name}.receipt.json`), JSON.stringify(result, null, 2));

  it("speaks one English line with the drama-3 header and a checked mp3", async () => {
    const result = await runFishTts(
      {
        model: "drama-3",
        text: "[warm, unhurried] Welcome to multix. This is a Drama 3 probe.",
        voices: ["sheila"],
        format: "mp3",
      },
      { output: path.join(outDir, "drama3-en.mp3"), logger },
    );
    keepReceipt("drama3-en", result);
    expect(result).toMatchObject({
      provider: "fish",
      model_header_sent: "drama-3",
      model_confirmed_by_response: false,
      signature_ok: true,
      format: "mp3",
    });
    expect(result.bytes).toBeGreaterThan(1000);
    expect(result.duration_s ?? 0).toBeGreaterThan(1);
  }, 120_000);

  it("voices the Vietnamese three-speaker scene in one request", async () => {
    const fixture = path.join(import.meta.dirname, "fixtures", "drama3-scene-vi.turns.json");
    const turns = JSON.parse(fs.readFileSync(fixture, "utf8"));
    const { text, voices } = turnsToSpeakerText(turns);
    const result = await runFishTts(
      { model: "drama-3", text, voices, format: "mp3", language: "vi" },
      { output: path.join(outDir, "drama3-scene-vi.mp3"), logger, turns: turns.length },
    );
    keepReceipt("drama3-scene-vi", result);
    expect(result).toMatchObject({
      model_header_sent: "drama-3",
      speakers: 3,
      turns: 5,
      voices,
      signature_ok: true,
    });
    expect(result.input_utf8_bytes).toBe(new TextEncoder().encode(text).byteLength);
    expect(result.duration_s ?? 0).toBeGreaterThan(3);
  }, 180_000);
});
