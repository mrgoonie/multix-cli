/**
 * IDs and language codes that go into ElevenLabs URL paths (voices get/delete,
 * voice-changer, dub, dub-status) are validated before any request, upload or
 * file write, so `..`, `/` or `?` can neither reach another endpoint nor write
 * outside the output dir. Global fetch is stubbed; no network or paid calls.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyError } from "../../../../src/core/error-classify.js";
import { HttpError, ValidationError } from "../../../../src/core/errors.js";
import { _resetOutputDir } from "../../../../src/core/output-dir.js";
import { registerElevenLabsCommands } from "../../../../src/providers/elevenlabs/commands/index.js";
import { pathId } from "../../../../src/providers/elevenlabs/path-id.js";

const BAD = ["..", "../history/x", "a/b", "id?x=1", "a b", "", "x".repeat(65)];

let tmp: string;
let outDir: string;
let requests: Array<{ url: string; method: string }>;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-elevenlabs-ids-"));
  outDir = path.join(tmp, "out");
  vi.stubEnv("MULTIX_OUTPUT_DIR", outDir);
  vi.stubEnv("ELEVENLABS_API_KEY", "test-key");
  vi.stubEnv("NO_COLOR", "1");
  _resetOutputDir();
  requests = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  _resetOutputDir();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function stubFetch(respond: (url: string) => Response) {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    requests.push({ url, method: init?.method ?? "GET" });
    return respond(url);
  });
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

async function run(...args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeErr: () => {}, writeOut: () => {} });
  registerElevenLabsCommands(program);
  await program.parseAsync(["node", "multix", "elevenlabs", ...args]);
}

/** Every file under the temp dir, so a write outside the output dir is caught too. */
function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.join(d.parentPath, d.name));
}

describe("pathId", () => {
  it("encodes a valid ID and refuses path-unsafe input", () => {
    expect(pathId("--voice", "voice ID", "kdmDKE6EkgrWrrykO9Qt")).toBe("kdmDKE6EkgrWrrykO9Qt");
    expect(pathId("--download", "language code", "pt-BR")).toBe("pt-BR");
    for (const bad of BAD) {
      expect(() => pathId("--voice", "voice ID", bad), bad).toThrow(ValidationError);
    }
  });
});

describe("elevenlabs commands refuse unsafe path IDs before any request", () => {
  it.each(BAD.filter(Boolean))("voices get / delete %j", async (bad) => {
    stubFetch(() => json({}));
    await expect(run("voices", "get", bad)).rejects.toThrow(
      /voiceId must be an ElevenLabs voice ID/,
    );
    await expect(run("voices", "delete", bad)).rejects.toThrow(ValidationError);
    expect(requests).toEqual([]);
  });

  it.each(BAD)("voice-changer --voice %j", async (bad) => {
    stubFetch(() => new Response(new Uint8Array([1, 2]), { status: 200 }));
    const input = path.join(tmp, "in.wav");
    fs.writeFileSync(input, "RIFF");
    await expect(run("voice-changer", "--input", input, "--voice", bad)).rejects.toThrow(
      /--voice must be an ElevenLabs voice ID/,
    );
    expect(requests).toEqual([]);
  });

  it.each(BAD.filter(Boolean))("dub-status id %j", async (bad) => {
    stubFetch(() => json({ status: "dubbed" }));
    await expect(run("dub-status", bad, "--download", "es")).rejects.toThrow(
      /dubbingId must be an ElevenLabs dubbing ID/,
    );
    expect(requests).toEqual([]);
    expect(filesUnder(tmp)).toEqual([]);
  });

  it.each(BAD)("dub-status --download %j", async (bad) => {
    stubFetch(() => json({ status: "dubbed" }));
    await expect(run("dub-status", "dub123", "--download", bad)).rejects.toThrow(
      /--download must be an ElevenLabs language code/,
    );
    expect(requests).toEqual([]);
    expect(filesUnder(tmp)).toEqual([]);
  });

  it.each(BAD)("dub --target-lang %j refuses before the upload", async (bad) => {
    stubFetch(() => json({ dubbing_id: "dub123" }));
    await expect(
      run("dub", "--source-url", "https://example.com/v.mp4", "--target-lang", bad, "--download"),
    ).rejects.toThrow(/--target-lang must be an ElevenLabs language code/);
    expect(requests).toEqual([]);
  });

  it("dub refuses a path-unsafe dubbing_id from the API before polling or writing", async () => {
    stubFetch(() => json({ dubbing_id: "../../voices/x" }));
    await expect(
      run("dub", "--source-url", "https://example.com/v.mp4", "--target-lang", "es", "--download"),
    ).rejects.toThrow(ValidationError);
    expect(requests.map((r) => r.method)).toEqual(["POST"]);
    expect(filesUnder(tmp)).toEqual([]);
  });

  it.each(BAD)(
    "voices design refuses a path-unsafe generated_voice_id %j before any write",
    async (bad) => {
      const audio = Buffer.from([1, 2, 3]).toString("base64");
      stubFetch(() =>
        json({
          previews: [
            { generated_voice_id: "okPreview1", audio_base_64: audio },
            { generated_voice_id: bad, audio_base_64: audio },
          ],
        }),
      );
      await expect(run("voices", "design", "--description", "calm", "--auto-text")).rejects.toThrow(
        /generated_voice_id must be an ElevenLabs voice ID/,
      );
      expect(filesUnder(tmp)).toEqual([]);
    },
  );
});

describe("dub-status --download errors", () => {
  it("a 429 on the audio download is RATE_LIMITED with retry_after_s", async () => {
    stubFetch((url) =>
      url.includes("/audio/")
        ? new Response("slow down", { status: 429, headers: { "retry-after": "9" } })
        : json({ status: "dubbed", target_languages: ["es"] }),
    );
    const err = await run("dub-status", "dub_123", "--download", "es").then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(429);
    const info = classifyError(err);
    expect(info.code).toBe("RATE_LIMITED");
    expect(info.retry_after_s).toBe(9);
    expect(filesUnder(tmp)).toEqual([]);
  });
});

describe("valid IDs still reach the intended endpoint", () => {
  it("voices get and delete use /v1/voices/<id>", async () => {
    stubFetch(() => json({ voice_id: "kdmDKE6EkgrWrrykO9Qt" }));
    await run("voices", "get", "kdmDKE6EkgrWrrykO9Qt");
    await run("voices", "delete", "kdmDKE6EkgrWrrykO9Qt");
    expect(requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      "GET /v1/voices/kdmDKE6EkgrWrrykO9Qt",
      "DELETE /v1/voices/kdmDKE6EkgrWrrykO9Qt",
    ]);
  });

  it("dub-status --download writes the default file inside the output dir", async () => {
    stubFetch((url) =>
      url.includes("/audio/")
        ? new Response(new Uint8Array([0, 1, 2]), { status: 200 })
        : json({ status: "dubbed", target_languages: ["es"] }),
    );
    await run("dub-status", "dub_123", "--download", "es");
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual([
      "/v1/dubbing/dub_123",
      "/v1/dubbing/dub_123/audio/es",
    ]);
    expect(filesUnder(tmp)).toEqual([path.join(outDir, "elevenlabs_dub_dub_123_es.mp4")]);
  });

  it("voices design saves previews named with valid generated_voice_ids", async () => {
    const audio = Buffer.from([1, 2, 3]).toString("base64");
    stubFetch(() =>
      json({ previews: [{ generated_voice_id: "gen_Voice-1", audio_base_64: audio }] }),
    );
    await run("voices", "design", "--description", "calm", "--auto-text");
    const files = filesUnder(tmp);
    expect(files).toHaveLength(1);
    expect(path.dirname(files[0] ?? "")).toBe(outDir);
    expect(path.basename(files[0] ?? "")).toContain("design_1_gen_Voice-1");
  });
});
