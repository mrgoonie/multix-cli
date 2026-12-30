import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../../../../src/agent/run-state.js";
import { ValidationError } from "../../../../src/core/errors.js";
import { _resetOutputDir } from "../../../../src/core/output-dir.js";
import { acceptKeyStandIns, missingKeys } from "../../../../src/core/required-key.js";
import { registerDecideCommand } from "../../../../src/providers/gemini/commands/decide.js";
import { _resetGeminiKeyCooldowns } from "../../../../src/providers/gemini/key-pool.js";
import { INLINE_MAX_BYTES } from "../../../../src/providers/gemini/local-files.js";

const questions = { shadow: { type: "noul", instructions: "Is a shadow visible?" } };
const inline = JSON.stringify(questions);
const answers = { shadow: { type: "noul", confidence: 0.98, noul: 0.02 } };
const usage = { total_input_tokens: 1500 };
const fetch = vi.fn<typeof globalThis.fetch>();
const body = (i = 0) => JSON.parse(String(fetch.mock.calls[i]?.[1]?.body));
const key = (i: number) => new Headers(fetch.mock.calls[i]?.[1]?.headers).get("x-goog-api-key");

let dir: string;
function file(name: string, content: string): string {
  const full = path.join(dir, name);
  fs.writeFileSync(full, content);
  return full;
}

async function invoke(...args: string[]) {
  const program = new Command();
  registerDecideCommand(program);
  await program.parseAsync(["decide", ...args], { from: "user" });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-decisions-"));
  vi.stubEnv("MULTIX_OUTPUT_DIR", undefined);
  vi.stubEnv("MULTIX_JOB_OUTPUT", undefined);
  for (const name of Object.keys(process.env)) {
    if (/^GEMINI_API_KEY_\d+$/.test(name)) vi.stubEnv(name, undefined);
  }
  vi.stubEnv("GEMINI_API_KEY", "first-test-key");
  vi.stubGlobal(
    "fetch",
    fetch.mockReset().mockImplementation(async () => Response.json({ answers, usage })),
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  run.dryRun = false;
  acceptKeyStandIns(false);
  _resetOutputDir();
  _resetGeminiKeyCooldowns();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("gemini decide", () => {
  it("sends text-only input and saves the same JSON to stdout and the requested output", async () => {
    const output = path.join(dir, "results", "decision.json");
    await invoke(
      "--questions",
      inline,
      "--model",
      "gemini-decision-1",
      "--text",
      "A shadow",
      "--output",
      output,
    );
    expect(body()).toEqual({
      model: "gemini-decision-1",
      questions,
      input: [{ type: "text", text: "A shadow" }],
    });
    const raw = fs.readFileSync(output, "utf8").trim();
    expect(console.log).toHaveBeenCalledWith(raw);
    expect(JSON.parse(raw)).toEqual({
      model: "gemini-decision-1",
      answers,
      usage,
      costUsd: 0.00015,
    });
  });

  it("reads the question map from disk, orders all modalities and keeps audio free of resolution", async () => {
    const out = path.join(dir, "out");
    vi.stubEnv("MULTIX_OUTPUT_DIR", out);
    vi.stubEnv("MULTIX_JOB_OUTPUT", "1");
    await invoke(
      "--questions",
      file("questions.json", `\uFEFF${inline}`),
      "--text",
      "Compare",
      "--resolution",
      "high",
      "--files",
      file("a.png", "abc"),
      file("b.m4a", "abc"),
      file("c.mov", "abc"),
      file("d.pdf", "abc"),
    );
    expect(body()).toEqual({
      model: "gemini-decision-2",
      questions,
      input: [
        { type: "text", text: "Compare" },
        { type: "image", mime_type: "image/png", data: "YWJj", resolution: "high" },
        { type: "audio", mime_type: "audio/m4a", data: "YWJj" },
        { type: "video", mime_type: "video/mov", data: "YWJj", resolution: "high" },
        { type: "document", mime_type: "application/pdf", data: "YWJj", resolution: "high" },
      ],
    });
    const outputs = fs.readdirSync(out);
    expect(outputs).toEqual([expect.stringMatching(/^gemini_decisions_.*\.json$/)]);
    expect(JSON.parse(fs.readFileSync(path.join(out, outputs[0] as string), "utf8"))).toMatchObject(
      { answers, usage },
    );
  });

  it("previews file inputs without reading local bytes or needing a credential", async () => {
    vi.stubEnv("GEMINI_API_KEY", undefined);
    run.dryRun = true;
    acceptKeyStandIns(true);
    // The agent runtime normally exits here after intercepting the request.
    await invoke("--questions", "not-opened.json", "--files", "not-opened.mp4");
    expect(missingKeys()).toEqual(["GEMINI_API_KEY"]);
    expect(key(0)).toBe("GEMINI_API_KEY_NOT_SET");
    expect(body()).toMatchObject({
      model: "gemini-decision-2",
      input: [{ type: "video", mime_type: "video/mp4", resolution: "medium" }],
      questions: "<local JSON file>",
    });
    expect(console.log).not.toHaveBeenCalled();
  });

  it("validates all files and questions before any upload", async () => {
    const large = file("a.mp4", "");
    fs.truncateSync(large, INLINE_MAX_BYTES + 1);
    for (const args of [
      ["--questions", inline],
      ["--questions", inline, "--files", large, file("unsupported.txt", "a")],
      ["--questions", inline, "--files", large, file("empty.pdf", "")],
      ["--questions", inline, "--files", large, "--resolution", "ultra_high"],
      ["--questions", inline, "--files", large, "--model", "gemini-flash"],
      ["--questions", file("invalid.json", "[]"), "--files", large],
      ["--questions", "{bad", "--files", large],
      ["--questions", "https://example.com/questions.json", "--files", large],
    ])
      await expect(invoke(...args)).rejects.toThrow(ValidationError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rotates the whole upload and decision together on quota errors", async () => {
    vi.stubEnv("GEMINI_API_KEY_2", "second-test-key");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const large = file("large.mp4", "");
    fs.truncateSync(large, INLINE_MAX_BYTES + 1);
    const upload = (id: string) => {
      const uri = `https://generativelanguage.googleapis.com/v1beta/files/${id}`;
      fetch
        .mockResolvedValueOnce(
          new Response(null, { headers: { "x-goog-upload-url": "https://upload.test/session" } }),
        )
        .mockResolvedValueOnce(
          Response.json(
            {
              file: {
                name: `files/${id}`,
                uri,
                mimeType: "video/mp4",
                state: "ACTIVE",
              },
            },
            { headers: { "x-goog-upload-status": "final" } },
          ),
        );
      return uri;
    };
    const first = upload("first");
    fetch.mockResolvedValueOnce(Response.json({ error: "RESOURCE_EXHAUSTED" }, { status: 429 }));
    const second = upload("second");
    await invoke("--questions", inline, "--files", large);
    expect(fetch).toHaveBeenCalledTimes(6);
    expect([key(0), key(2), key(3), key(5)]).toEqual([
      "first-test-key",
      "first-test-key",
      "second-test-key",
      "second-test-key",
    ]);
    expect(body(2).input[0].uri).toBe(first);
    expect(body(5).input).toEqual([
      { type: "video", mime_type: "video/mp4", uri: second, resolution: "medium" },
    ]);
  });
});
