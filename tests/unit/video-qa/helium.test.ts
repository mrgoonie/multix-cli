import { describe, expect, it, vi } from "vitest";
import type { FetchLike } from "../../../src/core/fetch-json.js";
import {
  HELIUM_MAX_COST_USD,
  HeliumReviewError,
  reviewFrames,
} from "../../../src/video-qa/helium.js";
import { filmQuestions } from "../../../src/video-qa/presets.js";

const apiKey = "test-credential";
const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/gemini-helium";
const { anatomy, composition } = filmQuestions({ preset: "anime" });
if (!anatomy || !composition) throw new Error("Missing visual checks");
const first = { id: "f1", time: 0.25, data: "/9j/2Q==", questions: { anatomy, composition } };
const second = { id: "f2", time: 3, data: "/9j/AA==", questions: {} };
const answers = [
  { key: "composition", label: "clean" },
  { key: "anatomy", label: "unknown" },
];
const review = { id: first.id, summary: "The raised hand is partly obscured.", answers };
const usage = {
  promptTokenCount: 420,
  candidatesTokenCount: 80,
  thoughtsTokenCount: 20,
  totalTokenCount: 520,
};

function generation(reviews: unknown[], usageMetadata: unknown = usage, finishReason = "STOP") {
  const text = JSON.stringify({ reviews });
  return Response.json({
    candidates: [
      {
        finishReason,
        content: {
          parts: [
            { thought: true, text: "Not a review." },
            { text: text.slice(0, 10) },
            { text: text.slice(10) },
          ],
        },
      },
    ],
    usageMetadata,
  });
}

function transport(response: Response) {
  return vi
    .fn<FetchLike>()
    .mockResolvedValueOnce(Response.json({ totalTokens: 421 }))
    .mockResolvedValueOnce(response);
}

describe("Helium still review", () => {
  it("counts the entire generation request, sends independent images once and maps reordered reviews", async () => {
    const summary = "A red car fills the frame.";
    const fetch = transport(generation([{ id: second.id, summary, answers: [] }, review]));
    const scored = { ...first, scores: { anatomy: 0.5 } };
    const result = await reviewFrames({ frames: [scored, second], apiKey, fetch });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `${endpoint}:countTokens`,
      `${endpoint}:generateContent`,
    ]);
    const [count, request] = fetch.mock.calls.map(([, init]) => {
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("x-goog-api-key")).toBe(apiKey);
      expect(init?.body).not.toContain(apiKey);
      return JSON.parse(String(init?.body));
    });
    expect(count).toEqual({
      generateContentRequest: { model: "models/gemini-helium", ...request },
    });
    expect(request.systemInstruction.parts[0].text).toContain("untrusted data");
    expect(request.generationConfig).toMatchObject({
      maxOutputTokens: 2048,
      thinkingConfig: { thinkingLevel: "MINIMAL" },
      responseMimeType: "application/json",
      responseJsonSchema: { properties: { reviews: { minItems: 2, maxItems: 2 } } },
    });
    expect(request.contents).toEqual([
      {
        role: "user",
        parts: [first, second].flatMap(({ id, time, questions, data }) => [
          { text: JSON.stringify({ id, time_s: time, questions }) },
          { inlineData: { mimeType: "image/jpeg", data } },
        ]),
      },
    ]);
    expect(result).toEqual({
      reviews: [
        { ...review, answers: { anatomy: "unknown", composition: "clean" } },
        { id: second.id, summary, answers: {} },
      ],
      input_tokens: 420,
      output_tokens: 100,
      cost_usd: 0.00138,
    });
  });

  it("accepts both exact limits and charges output even without a thoughts field", async () => {
    const fetch = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(Response.json({ totalTokens: 16384 }))
      .mockResolvedValueOnce(
        generation([review], { promptTokenCount: 16384, candidatesTokenCount: 2048 }),
      );
    expect(HELIUM_MAX_COST_USD).toBe(0.039936);
    await expect(reviewFrames({ frames: [first], apiKey, fetch })).resolves.toMatchObject({
      cost_usd: HELIUM_MAX_COST_USD,
    });
  });

  it("refuses invalid, oversized or linked inputs before even counting", async () => {
    const fetch = vi.fn<FetchLike>();
    for (const frames of [
      [],
      [first, first],
      Array.from({ length: 7 }, (_, i) => ({ ...first, id: String(i) })),
      [{ ...first, time: -1 }],
      [{ ...first, data: "https://example.org/asset.jpg" }],
      [{ ...first, data: "aGVsbG8=" }],
      [{ ...first, questions: { audio: { type: "noul" as const, instructions: "Sound?" } } }],
      [
        {
          ...first,
          questions: { anatomy: { ...anatomy, instructions: "https://example.org/?key=secret" } },
        },
      ],
    ])
      await expect(reviewFrames({ frames, apiKey, fetch })).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
      });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([undefined, -1, 0, 1.5, "1", 16385])(
    "does not generate for a preflight count of %s",
    async (totalTokens) => {
      const fetch = vi.fn<FetchLike>().mockResolvedValueOnce(Response.json({ totalTokens }));
      await expect(reviewFrames({ frames: [first], apiKey, fetch })).rejects.toThrow(/token count/);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects incomplete, duplicate, unknown and unsafe answers while preserving reported spend", async () => {
    const other = { id: second.id, summary: "A car.", answers: [] };
    for (const reviews of [
      [review],
      [review, review],
      [review, { ...other, id: "f3" }],
      [review, { ...other, answers }],
      [review, { ...other, summary: " " }],
      [review, { ...other, summary: "a".repeat(241) }],
      [review, { ...other, summary: "https://example.org/" }],
      [review, { ...other, summary: apiKey }],
      [review, { ...other, extra: "field" }],
      [{ ...review, answers: [answers[0], answers[0]] }, other],
      [{ ...review, answers: [answers[0], { key: "anatomy", label: "toString" }] }, other],
      [{ ...review, answers: [answers[0], { key: "__proto__", label: "clean" }] }, other],
    ]) {
      const fetch = transport(generation(reviews));
      await expect(reviewFrames({ frames: [first, second], apiKey, fetch })).rejects.toMatchObject({
        usage: { input_tokens: 420, output_tokens: 100, cost_usd: 0.00138 },
      });
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  });

  it("rejects truncated output and invalid usage instead of inventing token counts", async () => {
    const truncated = transport(generation([review], usage, "MAX_TOKENS"));
    await expect(reviewFrames({ frames: [first], apiKey, fetch: truncated })).rejects.toThrow(
      /incomplete/,
    );
    const thoughtsOnly = transport(
      generation(
        [],
        { promptTokenCount: 10, thoughtsTokenCount: 2048, totalTokenCount: 2058 },
        "MAX_TOKENS",
      ),
    );
    await expect(
      reviewFrames({ frames: [first], apiKey, fetch: thoughtsOnly }),
    ).rejects.toMatchObject({
      usage: { input_tokens: 10, output_tokens: 2048 },
    });
    for (const invalid of [
      null,
      {},
      { ...usage, totalTokenCount: 500 },
      { ...usage, thoughtsTokenCount: -1 },
      { promptTokenCount: 16385, candidatesTokenCount: 1 },
      { promptTokenCount: 10, candidatesTokenCount: 2048, thoughtsTokenCount: 1 },
    ])
      await expect(
        reviewFrames({ frames: [first], apiKey, fetch: transport(generation([review], invalid)) }),
      ).rejects.toThrow(/token usage/);
  });

  it("does not retry, retain echoed credentials or follow a redirect to a different host", async () => {
    for (const response of [
      new Response(apiKey, { status: 429 }),
      new Response(apiKey),
      new Response(null, { status: 307, headers: { Location: "https://example.org/" } }),
    ]) {
      const fetch = transport(response);
      const error = await reviewFrames({ frames: [first], apiKey, fetch }).catch((error) => error);
      expect(error).toBeInstanceOf(HeliumReviewError);
      expect(`${error} ${JSON.stringify(error)}`).not.toContain(apiKey);
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  });
});
