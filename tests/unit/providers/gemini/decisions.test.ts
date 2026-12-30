import { describe, expect, it, vi } from "vitest";
import { ProviderError, ValidationError } from "../../../../src/core/errors.js";
import {
  DECISION_MAX_COST_USD,
  type DecisionInput,
  type DecisionQuestion,
  decide,
  validateDecisionQuestions,
} from "../../../../src/providers/gemini/decisions.js";

const questions: Record<string, DecisionQuestion> = {
  visible: {
    type: "noul",
    instructions: "Is the subject visible?",
    criteria: { true_description: "In frame", false_description: "Off screen" },
  },
  shot: { type: "choice", instructions: "Select the shot", criteria: { "Close up": "", Wide: "" } },
  stability: {
    type: "score",
    instructions: "How stable is the camera?",
    criteria: ["Shaky", "Minor shakes", "Still"],
  },
};
const answers = {
  visible: { type: "noul", noul: 0.997, confidence: 0.997 },
  shot: {
    type: "choice",
    choice: "Wide",
    probabilities: { "Close up": 0.2, Wide: 0.8 },
    confidence: 0.8,
  },
  stability: {
    type: "score",
    score: 1.12,
    confidence: 0.73,
    legend: { 0: "Shaky", 1: "Minor shakes", 2: "Still" },
    probabilities: { 0: 0.03, 1: 0.83, 2: 0.15 },
  },
};
const usage = {
  total_input_tokens: 1200,
  total_output_tokens: 0,
  total_tokens: 1200,
  input_tokens_by_modality: [
    { modality: "image", tokens: 1000 },
    { modality: "text", tokens: 200 },
  ],
};
const input: DecisionInput[] = [
  { type: "text", text: "Review this clip" },
  {
    type: "video",
    uri: "https://generativelanguage.googleapis.com/v1beta/files/a",
    mime_type: "video/mp4",
    resolution: "low",
  },
];
const request = { apiKey: "test-key", input, questions };

describe("Gemini Decisions", () => {
  it("asks mixed questions in one authenticated request and prices shared input once", async () => {
    const fetch = vi.fn(async () => Response.json({ answers, usage }));
    const result = await decide({ ...request, fetch });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      "https://generativelanguage.googleapis.com/v1beta/decisions",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "x-goog-api-key": "test-key" }),
        body: JSON.stringify({ model: "gemini-decision-2", input, questions }),
      }),
    );
    expect(result).toEqual({ model: "gemini-decision-2", answers, usage, costUsd: 0.00012 });
    expect(DECISION_MAX_COST_USD).toBe(0.0262144);
  });

  it("supports the inclusive probability bounds and protects keys that are object properties", async () => {
    const q = JSON.parse('{"__proto__":{"type":"noul","instructions":"In frame?"}}');
    const result = await decide({
      ...request,
      questions: q,
      fetch: async () =>
        Response.json({
          answers: JSON.parse('{"__proto__":{"type":"noul","noul":0,"confidence":1}}'),
          usage,
        }),
    });
    expect(Object.hasOwn(result.answers, "__proto__")).toBe(true);
    expect(result.answers.__proto__).toMatchObject({ noul: 0, confidence: 1 });
  });

  it("rejects malformed questions and bounds before sending a request", () => {
    const choice = { type: "choice", instructions: "Select" };
    const score = { type: "score", instructions: "Score" };
    for (const invalid of [
      undefined,
      [],
      {},
      { "bad key": questions.visible },
      { ["q".repeat(65)]: questions.visible },
      Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [i, questions.visible])),
      { q: { type: "noul", instructions: " " } },
      { q: { type: "noul", instructions: "OK?", criteria: { yes: "yes" } } },
      { q: { type: "noul", instructions: "OK?", unexpected: true } },
      { q: { type: "bool", instructions: "OK?" } },
      { q: { ...choice, criteria: { a: "" } } },
      { q: { ...choice, criteria: { a: "", " b": "" } } },
      { q: { ...choice, criteria: { a: "", "b\u00a0c": "" } } },
      { q: { ...choice, criteria: { a: "", b: 1 } } },
      { q: { ...score, criteria: { 0: "", 1: "" } } },
      { q: { ...score, criteria: ["a", " "] } },
      { q: { ...score, criteria: Array(256).fill("good") } },
    ])
      expect(() => validateDecisionQuestions(invalid)).toThrow(ValidationError);
  });

  it("validates media, text and model before network access", async () => {
    const fetch = vi.fn();
    const invalid: DecisionInput[][] = [
      [],
      [{ type: "text", text: "" }],
      [{ type: "audio", mime_type: "audio/mp3", data: "YWJj", resolution: "low" }],
      [{ type: "image", mime_type: "video/mp4", data: "YWJj" }],
      [{ type: "video", mime_type: "video/mp4", data: "%%%INVALID" }],
      [{ type: "image", mime_type: "image/png", data: "a=" }],
      [{ type: "document", mime_type: "application/pdf", uri: "gs://bucket/a.pdf" }],
      [{ type: "image", mime_type: "image/jpeg", uri: "https://example.com/a", data: "YWJj" }],
    ];
    for (const input of invalid) {
      await expect(decide({ ...request, input, fetch })).rejects.toThrow(ValidationError);
    }
    await expect(decide({ ...request, model: "gemini-flash", fetch })).rejects.toThrow(
      ValidationError,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects incomplete answers, wrong scales or missing usage instead of reporting a partial decision", async () => {
    for (const body of [
      {},
      { answers },
      { answers, usage: { total_input_tokens: -1 } },
      { answers, usage: { ...usage, total_output_tokens: 1 } },
      { usage, answers: { visible: answers.visible } },
      ...[
        { visible: { ...answers.visible, confidence: -1 } },
        { visible: { ...answers.visible, noul: 1.01 } },
        { shot: answers.visible },
        { shot: { ...answers.shot, choice: "Unknown" } },
        { shot: { ...answers.shot, probabilities: { Wide: 1 } } },
        { shot: { ...answers.shot, probabilities: { Wide: 0.1, "Close up": 0.2 } } },
        { stability: { ...answers.stability, score: 2.5 } },
        { stability: { ...answers.stability, probabilities: { 0: 0, 1: -1, 2: 2 } } },
        {
          stability: {
            ...answers.stability,
            legend: { 0: "Other", 1: "Minor shakes", 2: "Still" },
          },
        },
      ].map((patch) => ({ usage, answers: { ...answers, ...patch } })),
    ]) {
      await expect(decide({ ...request, fetch: async () => Response.json(body) })).rejects.toThrow(
        ProviderError,
      );
    }
  });

  it("propagates safety rejections and quota information as structured HTTP errors", async () => {
    for (const [status, code] of [
      [400, "safety"],
      [429, "RESOURCE_EXHAUSTED"],
    ] as const) {
      const fetch = async () =>
        Response.json({ error: { code } }, { status, headers: { "retry-after": "4" } });
      await expect(decide({ ...request, fetch })).rejects.toMatchObject({
        status,
        snippet: expect.stringContaining(code),
        retryAfterMs: 4000,
      });
    }
  });
});
