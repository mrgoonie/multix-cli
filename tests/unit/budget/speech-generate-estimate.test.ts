import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runtimeDefaults } from "../../../src/agent/cost-preflight.js";
import { checkBudget, estimateCommand, pricedCommands } from "../../../src/budget/command-cost.js";
import { resolveRate } from "../../../src/budget/pricing-catalog.js";
import { SPEECH_ADAPTERS } from "../../../src/commands/speech/speech-adapters.js";
import { BudgetError } from "../../../src/core/errors.js";

const AT = new Date("2026-10-26T12:00:00Z");
const TEXT = "Xin chào thế giới";
const speech = (options: Record<string, unknown>, defaults = {}) =>
  estimateCommand("speech generate", options, { at: AT, ...defaults });

describe("speech generate estimates", () => {
  it("is a priced command", () => {
    expect(pricedCommands()).toContain("speech generate");
  });

  it("prices an ElevenLabs route like elevenlabs tts, with a proven ceiling", () => {
    const viaSpeech = speech({ provider: "elevenlabs", text: TEXT });
    const direct = estimateCommand("elevenlabs tts", { text: TEXT }, { at: AT });
    expect(viaSpeech).toMatchObject({
      status: "estimated",
      upper_bound: "proven",
      provider: "elevenlabs",
      high_usd: direct.high_usd,
    });
  });

  it("prices a Gemini route like gemini generate-speech, counting --style in the high end", () => {
    const plain = speech({ provider: "gemini", text: TEXT });
    const styled = speech({
      provider: "gemini",
      text: TEXT,
      style: "warm, unhurried, a little amused",
    });
    const direct = estimateCommand(
      "gemini generate-speech",
      { text: TEXT, style: "warm, unhurried, a little amused" },
      { at: AT },
    );
    expect(plain).toMatchObject({ status: "estimated", upper_bound: "estimated" });
    expect(styled.high_usd).toBe(direct.high_usd);
    expect(styled.high_usd ?? 0).toBeGreaterThan(plain.high_usd ?? 0);
  });

  it("uses the caller's default model and infers the provider from a model only one serves", () => {
    const lite = speech(
      { provider: "gemini", text: TEXT },
      { speechModels: { gemini: "gemini-2.5-pro-preview-tts" } },
    );
    expect(lite.model).toBe("gemini-2.5-pro-preview-tts");
    expect(speech({ model: "eleven_v3", text: TEXT })).toMatchObject({
      status: "estimated",
      provider: "elevenlabs",
      model: "eleven_v3",
    });
  });

  it("counts ElevenLabs previous/next text from --extra in the high end (record or repeated strings)", () => {
    const base = speech({ provider: "elevenlabs", text: TEXT });
    const fromRecord = speech({
      provider: "elevenlabs",
      text: TEXT,
      extra: { "elevenlabs.previous_text": "Before this.", "elevenlabs.next_text": "After." },
    });
    const fromList = speech({
      provider: "elevenlabs",
      text: TEXT,
      extra: ["elevenlabs.previous_text=Before this.", "elevenlabs.next_text=After."],
    });
    expect(fromRecord.high_usd ?? 0).toBeGreaterThan(base.high_usd ?? 0);
    expect(fromList.high_usd).toBe(fromRecord.high_usd);
  });

  it("prices a fallback plan at its most expensive route", () => {
    const flash = speech({ provider: "elevenlabs", model: "eleven_flash_v2_5", text: TEXT });
    const v3 = speech({ provider: "elevenlabs", model: "eleven_v3", text: TEXT });
    expect(v3.high_usd ?? 0).toBeGreaterThan(flash.high_usd ?? 0);
    const plan = speech({
      provider: "elevenlabs",
      model: "eleven_flash_v2_5",
      fallback: ["elevenlabs:eleven_v3"],
      text: TEXT,
    });
    expect(plan).toMatchObject({ status: "estimated", model: "eleven_v3", high_usd: v3.high_usd });
    expect(plan.upper_bound).toBe("proven");
    expect(plan.assumptions.join(" ")).toContain("most expensive of 2 routes");
  });

  it("a plan mixing a proven and an estimated route has only an estimated ceiling", () => {
    const plan = speech({
      provider: "elevenlabs",
      fallback: "gemini",
      text: TEXT,
    });
    expect(plan.status).toBe("estimated");
    expect(plan.upper_bound).toBe("estimated");
  });

  it("is unknown when any route is unpriced, so --max-cost fails closed", () => {
    const plan = speech({ provider: "elevenlabs", fallback: ["openai"], text: TEXT });
    expect(plan).toMatchObject({ status: "unknown", reason: "unsupported", high_usd: null });
    expect(plan.detail).toContain("openai/");
    expect(() => checkBudget(plan, 100, "estimate")).toThrow(BudgetError);
    expect(speech({ provider: "minimax", text: TEXT }).status).toBe("unknown");
  });

  it("is unknown without text or a resolvable route", () => {
    expect(speech({ provider: "gemini" })).toMatchObject({
      status: "unknown",
      reason: "missing_input",
    });
    expect(speech({ text: TEXT })).toMatchObject({ status: "unknown", reason: "missing_input" });
    expect(speech({ provider: "nope", text: TEXT }).status).toBe("unknown");
    expect(speech({ provider: "gemini", fallback: ["nope"], text: TEXT }).status).toBe("unknown");
  });

  it("prices text a CLI caller read from --text-file, and accepts MCP flag spellings", () => {
    const fromFile = speech({ provider: "elevenlabs" }, { text: `  ${TEXT}\n` });
    const fromFlag = speech({ "--provider": "elevenlabs", "--text": TEXT });
    expect(fromFile).toMatchObject({ status: "estimated", text: { characters: 17 } });
    expect(fromFlag.high_usd).toBe(fromFile.high_usd);
  });

  it("prices the default model each priced provider's adapter runs", () => {
    for (const provider of ["gemini", "elevenlabs", "fish"] as const) {
      expect(speech({ provider, text: TEXT }).model).toBe(SPEECH_ADAPTERS[provider].defaultModel());
    }
  });

  it("a fallback plan's range spans its routes and expects the primary route's cost", () => {
    const flash = speech({ provider: "elevenlabs", model: "eleven_flash_v2_5", text: TEXT });
    const plan = speech({
      provider: "elevenlabs",
      model: "eleven_flash_v2_5",
      fallback: ["elevenlabs:eleven_v3"],
      text: TEXT,
    });
    expect(plan.low_usd).toBe(flash.low_usd);
    expect(plan.expected_usd).toBe(flash.expected_usd);
    expect(plan.high_usd ?? 0).toBeGreaterThan(flash.high_usd ?? 0);
  });

  it("names no empty model in the refusal of an unresolvable route", () => {
    const unknown = speech({ text: TEXT });
    expect(() => checkBudget(unknown, 1, "strict")).toThrow(/cost of speech is unknown/);
  });
});

describe("fish tts estimates", () => {
  const PROMO = new Date("2026-11-01T12:00:00Z");
  const LIST = new Date("2026-12-01T12:00:00Z");
  const bytes = new TextEncoder().encode(TEXT).byteLength;

  it("prices UTF-8 bytes, not characters, at the Drama 3 promotion and list price", () => {
    expect(bytes).toBeGreaterThan(TEXT.length);
    const promo = estimateCommand("fish tts", { text: TEXT }, { at: PROMO });
    expect(promo).toMatchObject({ status: "estimated", provider: "fish", model: "drama-3" });
    expect(promo.expected_usd).toBeCloseTo((bytes * 10) / 1_000_000, 12);
    const list = estimateCommand("fish tts", { text: TEXT }, { at: LIST });
    expect(list.expected_usd).toBeCloseTo((bytes * 50) / 1_000_000, 12);
  });

  it("follows --model, the caller's default model and text read from a file", () => {
    const s2 = estimateCommand("fish tts", { text: TEXT, model: "s2.1-pro" }, { at: PROMO });
    expect(s2.expected_usd).toBeCloseTo((bytes * 15) / 1_000_000, 12);
    const free = estimateCommand("fish tts", {}, { at: PROMO, text: TEXT, model: "s3-pro-free" });
    expect(free).toMatchObject({ status: "estimated", expected_usd: 0 });
  });

  it("does not price the deprecated s2.1-pro-free at $0: Fish no longer lists it", () => {
    const old = estimateCommand("fish tts", { text: TEXT, model: "s2.1-pro-free" }, { at: LIST });
    expect(old).toMatchObject({ status: "unknown", reason: "no_price", high_usd: null });
    expect(old.detail).toMatch(/deprecated: Fish replaced it with s3-pro-free/);
    expect(() => checkBudget(old, 1, "strict")).toThrow(
      expect.objectContaining({ code: "BUDGET_UNPROVEN" }),
    );
    // speech generate prices Fish through the catalog, which has no entry for it either.
    expect(resolveRate("fish", "s2.1-pro-free", LIST)).toMatchObject({
      ok: false,
      reason: "no_price",
    });
  });

  it("prices s3-pro at USD 15 and s3-pro-free at USD 0 per million UTF-8 bytes", () => {
    const s3 = estimateCommand("fish tts", { text: TEXT, model: "s3-pro" }, { at: LIST });
    expect(s3).toMatchObject({ status: "estimated", model: "s3-pro" });
    expect(s3.expected_usd).toBeCloseTo((bytes * 15) / 1_000_000, 12);
    const free = estimateCommand("fish tts", { text: TEXT, model: "s3-pro-free" }, { at: LIST });
    expect(free).toMatchObject({ status: "estimated", expected_usd: 0 });
  });

  it("prices the text after inline alias rules from a dictionary file read by the caller", () => {
    const fishDictionaries = [
      { items: [{ key: "km/h", value: "kilometers per hour", type: "alias" as const }] },
    ];
    const plain = estimateCommand("fish tts", { text: "50 km/h" }, { at: LIST });
    const aliased = estimateCommand(
      "fish tts",
      { text: "50 km/h", dictionaryFile: "dict.json" },
      { at: LIST, fishDictionaries },
    );
    expect(plain.expected_usd).toBeCloseTo((7 * 50) / 1_000_000, 12);
    expect(aliased.expected_usd).toBeCloseTo((22 * 50) / 1_000_000, 12);
  });

  it("prices a shortening alias from the aliased bytes up to the raw bytes, as Fish's docs disagree", () => {
    const fishDictionaries = [
      { items: [{ key: "kilometers per hour", value: "km/h", type: "alias" as const }] },
    ];
    const text = "50 kilometers per hour";
    const est = estimateCommand(
      "fish tts",
      { text, dictionaryFile: "dict.json" },
      { at: LIST, fishDictionaries },
    );
    expect(est).toMatchObject({ status: "estimated", upper_bound: "proven" });
    expect(est.units.utf8_bytes).toEqual({ low: 7, expected: 7, high: 22 });
    expect(est.low_usd).toBeCloseTo((7 * 50) / 1_000_000, 12);
    expect(est.high_usd).toBeCloseTo((22 * 50) / 1_000_000, 12);
    expect(est.assumptions.join("\n")).toMatch(/high end bills the longer reading/);
    // An expanding alias keeps one reading: the aliased text is the longer.
    const longer = estimateCommand(
      "fish tts",
      { text: "50 km/h", dictionaryFile: "dict.json" },
      {
        at: LIST,
        fishDictionaries: [
          { items: [{ key: "km/h", value: "kilometers per hour", type: "alias" as const }] },
        ],
      },
    );
    expect(longer.units.utf8_bytes).toEqual({ low: 22, expected: 22, high: 22 });
  });

  it("is unknown with published dictionaries, whose alias rules multix cannot read", () => {
    for (const [options, defaults] of [
      [{ text: "50 km/h", dictionary: ["dict_1@ver_9"] }, {}],
      [{ text: "50 km/h", dictionary: "dict_1@ver_9" }, {}],
      [
        { text: "50 km/h", dictionaryFile: "refs.json" },
        { fishDictionaries: [{ id: "dict_1", version: "ver_9" }] },
      ],
    ] as const) {
      const est = estimateCommand("fish tts", options, { at: LIST, ...defaults });
      expect(est).toMatchObject({ status: "unknown", reason: "missing_input" });
      expect(est.detail).toMatch(/published pronunciation dictionaries/);
      expect(() => checkBudget(est, 1, "strict")).toThrow(
        expect.objectContaining({ code: "BUDGET_UNPROVEN" }),
      );
    }
  });

  it("is unknown when a --dictionary-file is named but its rules were not read, so --max-cost fails closed", () => {
    const unread = estimateCommand(
      "fish tts",
      { text: "50 km/h", "dictionary-file": "dict.json" },
      { at: LIST },
    );
    expect(unread).toMatchObject({ status: "unknown", reason: "missing_input" });
    expect(unread.detail).toMatch(/--dictionary-file alias rules could not be read/);
    expect(() => checkBudget(unread, 1, "strict")).toThrow(
      expect.objectContaining({ code: "BUDGET_UNPROVEN" }),
    );
  });

  it("reads a --dictionary-file in the CLI preflight; an invalid file is left out", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-fish-dict-"));
    try {
      const good = path.join(dir, "good.json");
      const items = [{ key: "km/h", value: "kilometers per hour", type: "alias" }];
      fs.writeFileSync(good, JSON.stringify(items));
      expect(runtimeDefaults("fish tts", { text: "x", dictionaryFile: good })).toMatchObject({
        fishDictionaries: [{ items }],
      });
      const bad = path.join(dir, "bad.json");
      fs.writeFileSync(bad, "{");
      expect(
        runtimeDefaults("fish tts", { text: "x", dictionaryFile: bad }).fishDictionaries,
      ).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is unknown for a model with no price, so --max-cost fails closed instead of pricing it at $0", () => {
    const unknown = estimateCommand("fish tts", { text: TEXT, model: "drama-4" }, { at: PROMO });
    expect(unknown.status).not.toBe("estimated");
    expect(() => checkBudget(unknown, 1, "strict")).toThrow(BudgetError);
  });

  it("prices speech generate --provider fish like fish tts", () => {
    const viaSpeech = speech({ provider: "fish", text: TEXT });
    const direct = estimateCommand("fish tts", { text: TEXT }, { at: AT });
    expect(viaSpeech).toMatchObject({ status: "estimated", provider: "fish", model: "drama-3" });
    expect(viaSpeech.high_usd).toBe(direct.high_usd);
    expect(pricedCommands()).toContain("fish tts");
  });
});
