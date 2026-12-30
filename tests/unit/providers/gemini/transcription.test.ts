import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ValidationError } from "../../../../src/core/errors.js";
import { registerTranscribeCommand } from "../../../../src/providers/gemini/commands/transcribe.js";
import { INLINE_MAX_BYTES } from "../../../../src/providers/gemini/local-files.js";
import { ANALYSIS_MODEL_DEFAULT } from "../../../../src/providers/gemini/models.js";

const model = "gemini-transcribe-1";
const words = [
  { word: "Xin", startOffset: "0s", endOffset: "0.300s" },
  { word: "chào", startOffset: "0.300s", endOffset: "0.800s" },
  { word: "World", startOffset: "1s", endOffset: "1.500s" },
];
const parts = [
  { text: "Xin chào!", audioTranscription: { text: "Xin chào!", words: words.slice(0, 2) } },
  { audioTranscription: { text: "World.", words: words.slice(2) } },
];
const reply = async () =>
  Response.json({ candidates: [{ content: { parts }, finishReason: "STOP" }] });

let dir: string;
let file: string;
let output: string;
const fetchMock = vi.fn<typeof fetch>();

async function run(...args: string[]) {
  const cli = new Command();
  registerTranscribeCommand(cli);
  await cli.parseAsync(["transcribe", "--output", output, ...args], { from: "user" });
  return fs.readFileSync(output, "utf8");
}

const body = (index = 0) => JSON.parse(String(fetchMock.mock.calls[index]?.[1]?.body));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-transcribe-"));
  file = path.join(dir, "interview.mp3");
  output = path.join(dir, "out.txt");
  fs.writeFileSync(file, "ID3");
  vi.stubEnv("GEMINI_API_KEY", "test-key");
  vi.stubEnv("MULTIMODAL_MODEL", "");
  vi.stubEnv("GEMINI_MODEL", "");
  vi.stubGlobal("fetch", fetchMock.mockReset().mockImplementation(reply));
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("gemini transcribe", () => {
  it("sends only audio and requests word timing, preserving each turn and punctuation in JSON", async () => {
    const json = await run("--files", file, "--model", model, "--format", "json");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    );
    expect(body()).toEqual({
      contents: [{ parts: [{ inlineData: { mimeType: "audio/mp3", data: "SUQz" } }] }],
      generationConfig: { audioTranscriptionConfig: { wordTimestamp: true } },
    });
    expect(JSON.parse(json)).toEqual([
      { file, status: "success", response: "Xin chào! World.", words },
    ]);
  });

  it("shows one time range per turn in human-readable formats", async () => {
    const text = await run("--files", file, "--model", `models/${model}`);
    expect(text).toContain("[0s – 0.800s] Xin chào!\n[1s – 1.500s] World.");
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/\/models\/gemini-transcribe-1:generateContent$/);
  });

  it("keeps plain text when timing annotations are absent", async () => {
    const opus = path.join(dir, "talk.opus");
    fs.writeFileSync(opus, "OggS");
    fetchMock.mockResolvedValueOnce(
      Response.json({ candidates: [{ content: { parts: [{ text: "Hello" }] } }] }),
    );
    const json = await run("--files", opus, "--model", model, "--format", "json");
    expect(body().contents[0].parts[0].inlineData.mimeType).toBe("audio/opus");
    expect(JSON.parse(json)).toEqual([
      { file: opus, status: "success", response: "Hello", words: [] },
    ]);
  });

  it("uploads large M4A audio with its transcription MIME type and the same key", async () => {
    const large = path.join(dir, "talk.M4A");
    fs.writeFileSync(large, "");
    fs.truncateSync(large, INLINE_MAX_BYTES + 1);
    const uri = "https://generativelanguage.googleapis.com/v1beta/files/talk";
    fetchMock
      .mockResolvedValueOnce(
        new Response(null, { headers: { "x-goog-upload-url": "https://upload.test/session" } }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { file: { name: "files/talk", uri, mimeType: "audio/m4a", state: "ACTIVE" } },
          { headers: { "x-goog-upload-status": "final" } },
        ),
      );
    await run("--files", large, "--model", model);
    const uploadHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(uploadHeaders.get("x-goog-upload-header-content-type")).toBe("audio/m4a");
    expect(new Headers(fetchMock.mock.calls[2]?.[1]?.headers).get("x-goog-api-key")).toBe(
      uploadHeaders.get("x-goog-api-key"),
    );
    expect(body(2).contents).toEqual([
      { parts: [{ fileData: { mimeType: "audio/m4a", fileUri: uri } }] },
    ]);
  });

  it("rejects a custom prompt, a live model or any video in a batch before the first request", async () => {
    const video = path.join(dir, "clip.mp4");
    fs.writeFileSync(video, "video");
    const empty = path.join(dir, "empty.mp3");
    fs.writeFileSync(empty, "");
    fs.writeFileSync(output, "untouched");
    for (const args of [
      ["--model", model, "--prompt", "Translate"],
      ["--model", "gemini-transcribe-live-1"],
      [video, "--model", model],
      [empty, "--model", model],
    ]) {
      await expect(run("--files", file, ...args)).rejects.toBeInstanceOf(ValidationError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fs.readFileSync(output, "utf8")).toBe("untouched");
  });

  it("does not mark a truncated result as a successful transcription", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(
      Response.json({ candidates: [{ content: { parts }, finishReason: "MAX_TOKENS" }] }),
    );
    await expect(run("--files", file, "--model", model, "--format", "json")).rejects.toThrow(
      "exit 1",
    );
    expect(JSON.parse(fs.readFileSync(output, "utf8"))).toEqual([
      { file, status: "error", error: expect.stringContaining("MAX_TOKENS") },
    ]);
  });

  it("keeps video and free-form prompts on the default multimodal model", async () => {
    const video = path.join(dir, "clip.mp4");
    fs.writeFileSync(video, "video");
    const text = await run("--files", video, "--prompt", "Translate");
    expect(fetchMock.mock.calls[0]?.[0]).toContain(
      `/models/${ANALYSIS_MODEL_DEFAULT}:generateContent`,
    );
    expect(body()).toEqual({
      contents: [
        {
          parts: [
            { text: "Translate" },
            { inlineData: { mimeType: "video/mp4", data: "dmlkZW8=" } },
          ],
        },
      ],
    });
    expect(text).toContain("Xin chào!");
  });
});
