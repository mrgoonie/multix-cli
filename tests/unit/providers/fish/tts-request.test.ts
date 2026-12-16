/**
 * Fish Audio TTS request planning: body shape, UTF-8 byte count, voice ids,
 * multi-speaker tags, pronunciation dictionaries and parameter ranges. Pure;
 * nothing is sent.
 */

import { describe, expect, it } from "vitest";
import { ValidationError } from "../../../../src/core/errors.js";
import { FISH_PUBLIC_VOICES } from "../../../../src/providers/fish/models.js";
import {
  type FishTtsInput,
  applyAliasRules,
  dictionariesFromJson,
  parseDictionaryRef,
  planFishTts,
  resolveFishVoice,
  speakerIndexes,
  turnsToSpeakerText,
  utf8Length,
  validateDictionaries,
} from "../../../../src/providers/fish/tts-request.js";

const VOICE_A = "aaaabbbbccccddddeeeeffff00001111";
const VOICE_B = "2222333344445555666677778888aaaa";

const plan = (over: Partial<FishTtsInput> = {}) =>
  planFishTts({ model: "drama-3", text: "Hello there.", voices: [], format: "mp3", ...over });

describe("planFishTts", () => {
  it("sends the text exactly as written, tags included, and counts UTF-8 bytes", () => {
    const text = "[whispering] Xin chào <|phoneme_start|>t o m ɑ t o<|phoneme_end|>";
    const result = plan({ text });
    expect(result.body).toEqual({ text, format: "mp3" });
    expect(result.utf8Bytes).toBe(new TextEncoder().encode(text).byteLength);
    expect(result.utf8Bytes).toBeGreaterThan(text.length);
    expect(result.warnings).toEqual([]);
  });

  it("warns that s2.1-pro-free is deprecated in favour of s3-pro-free, and still sends it", () => {
    const result = plan({ model: "s2.1-pro-free" });
    expect(result.warnings.join("\n")).toMatch(
      /s2\.1-pro-free is deprecated: Fish replaced it with s3-pro-free.*--model s3-pro-free/,
    );
    expect(plan({ model: "s3-pro-free" }).warnings).toEqual([]);
  });

  it("uses a string reference_id for one voice and maps public names to ids", () => {
    expect(plan({ voices: ["Adrian"] }).body.reference_id).toBe(FISH_PUBLIC_VOICES.adrian);
    expect(plan({ voices: [VOICE_A] }).body.reference_id).toBe(VOICE_A);
  });

  it("uses a reference_id array for tagged multi-speaker text", () => {
    const result = plan({
      text: "<|speaker:0|>Hi.<|speaker:1|>Hello.<|speaker:0|>Bye.",
      voices: [VOICE_A, VOICE_B],
    });
    expect(result.body.reference_id).toEqual([VOICE_A, VOICE_B]);
    expect(result.speakers).toEqual([0, 1]);
  });

  it("rejects multi-speaker text the request cannot carry", () => {
    expect(() => plan({ model: "s1", text: "<|speaker:0|>Hi", voices: [VOICE_A] })).toThrow(
      /one voice/,
    );
    expect(() => plan({ voices: [VOICE_A, VOICE_B] })).toThrow(/no <\|speaker:N\|> tags/);
    expect(() =>
      plan({ text: "<|speaker:0|>Hi<|speaker:2|>Yo", voices: [VOICE_A, VOICE_B] }),
    ).toThrow(/speaker:2/);
  });

  it("accepts multi-speaker text on s3-pro and s3-pro-free", () => {
    for (const model of ["s3-pro", "s3-pro-free"] as const) {
      const result = plan({
        model,
        text: "<|speaker:0|>Hi.<|speaker:1|>Hello.",
        voices: [VOICE_A, VOICE_B],
      });
      expect(result.body.reference_id).toEqual([VOICE_A, VOICE_B]);
    }
  });

  it("refuses --latency low on s3-pro-free, which Fish does not offer it on", () => {
    expect(() => plan({ model: "s3-pro-free", latency: "low" })).toThrow(
      /not available on s3-pro-free/,
    );
    expect(plan({ model: "s3-pro-free", latency: "balanced" }).body.latency).toBe("balanced");
    expect(plan({ model: "s3-pro", latency: "low" }).body.latency).toBe("low");
  });

  it("warns, without failing, on unbalanced phoneme tags and unused voices", () => {
    const result = plan({
      text: "<|speaker:0|>Say <|phoneme_start|>t o",
      voices: [VOICE_A, VOICE_B],
    });
    expect(result.warnings.join("\n")).toMatch(/unbalanced phoneme tags/);
    expect(result.warnings.join("\n")).toMatch(/1 voice\(s\) are not used/);
  });

  it("maps options to the documented body fields", () => {
    const result = plan({
      format: "opus",
      sampleRate: 48_000,
      opusBitrate: 32_000,
      temperature: 0.7,
      topP: 0.8,
      speed: 1.2,
      volume: -3,
      normalizeLoudness: false,
      chunkLength: 200,
      normalize: false,
      language: "vi",
      latency: "balanced",
    });
    expect(result.body).toEqual({
      text: "Hello there.",
      format: "opus",
      sample_rate: 48_000,
      opus_bitrate: 32_000,
      temperature: 0.7,
      top_p: 0.8,
      prosody: { speed: 1.2, volume: -3, normalize_loudness: false },
      chunk_length: 200,
      normalize: false,
      language: "vi",
      latency: "balanced",
    });
  });

  it.each([
    [{ text: "   " }, /empty/],
    [{ text: "a".repeat(200_001) }, /UTF-8 bytes/],
    [{ temperature: 1.5 }, /--temperature/],
    [{ topP: -0.1 }, /--top-p/],
    [{ speed: 3 }, /--speed/],
    [{ volume: Number.NaN }, /--volume/],
    [{ chunkLength: 50 }, /--chunk-length/],
    [{ sampleRate: 22_050.5 }, /--sample-rate/],
    [{ sampleRate: 16_000 }, /--sample-rate for mp3 must be one of 32000, 44100/],
    [{ format: "wav" as const, sampleRate: 22_050 }, /--sample-rate for wav/],
    [{ chunkLength: 150.5 }, /--chunk-length must be a whole number/],
    [{ format: "opus" as const, sampleRate: 44_100 }, /Opus output is 48000/],
    [{ mp3Bitrate: 128, format: "wav" as const }, /--format mp3 only/],
    [{ mp3Bitrate: 96 }, /64, 128, 192/],
    [{ opusBitrate: 24_000 }, /--format opus only/],
    [{ language: "en US" }, /--language/],
    [{ latency: "fast" }, /--latency/],
    [{ voices: ["not a voice!"] }, /not a Fish Audio voice id/],
  ])("rejects %o", (over, message) => {
    expect(() => plan(over)).toThrow(ValidationError);
    expect(() => plan(over)).toThrow(message);
  });

  it("warns that Fish skips an unresolvable dictionary reference", () => {
    const result = plan({ dictionaries: [{ id: "dict_1", version: "ver_9" }] });
    expect(result.body.pronunciation_dictionary).toEqual([{ id: "dict_1", version: "ver_9" }]);
    expect(result.warnings.join("\n")).toMatch(/does not prove the dictionary was applied/);
  });
});

describe("validateDictionaries", () => {
  const inline = { items: [{ key: "Nguyen", value: "win", case_sensitive: true }] };

  it("accepts up to three inline or three reference dictionaries", () => {
    expect(validateDictionaries([inline])).toEqual([inline]);
    expect(
      validateDictionaries([
        { id: "a", version: "b" },
        { id: "c", version: "d" },
      ]),
    ).toEqual([
      { id: "a", version: "b" },
      { id: "c", version: "d" },
    ]);
  });

  it.each([
    [[], /1 to 3/],
    [[inline, inline, inline, inline], /1 to 3/],
    [[inline, { id: "a", version: "b" }], /cannot mix/],
    [[{ id: "a", version: "latest" }], /pin a published version/],
    [[{ id: "a", version: "V2" }], /pin a published version/],
    [[{ id: "a b", version: "x" }], /"id" must match/],
    [[{ id: "a", version: "b", extra: 1 }], /unexpected field/],
    [[{ items: [] }], /1 to 5000 items/],
    [[{ items: [{ key: "a", value: "<|phoneme_start|>a" }] }], /must not contain/],
    [[{ items: [{ key: "a", value: "b", case_sensitive: "yes" }] }], /case_sensitive/],
    [[{ items: [{ key: "a", value: "b", note: "x" }] }], /unexpected field/],
    [[{ items: [{ key: "a".repeat(257), value: "b" }] }], /"key" must be 1 to 256/],
    [[{ items: [{ key: "a", value: "b", type: "ipa" }] }], /"type" must be phoneme or alias/],
    [[{ items: [{ key: " km", value: "b", type: "alias" }] }], /whitespace/],
    [[{ items: [{ key: "km/h ", value: "b", type: "alias" }] }], /whitespace/],
    [[{ items: [{ key: "a(b)", value: "b", type: "alias" }] }], /control characters, <, >/],
    [[{ items: [{ key: "[x]", value: "b", type: "alias" }] }], /control characters, <, >/],
    [[{ items: [{ key: "a<b", value: "b", type: "alias" }] }], /control characters, <, >/],
    [[{ items: [{ key: "a\tb", value: "b", type: "alias" }] }], /control characters, <, >/],
    [[{ items: [{ key: "a", value: "x <|speaker:0|>", type: "alias" }] }], /<\| or \|>/],
  ])("rejects %j", (value, message) => {
    expect(() => validateDictionaries(value)).toThrow(message);
  });

  it("keeps the rule type (phoneme or alias) and treats null as the phoneme default", () => {
    const items = [
      { key: "km/h", value: "kilometers per hour", type: "alias" },
      { key: "SQL", value: "EH1 S K Y UW1 EH1 L", type: "phoneme", case_sensitive: true },
      { key: "Kubernetes", value: "K UW2 B ER0 N EH1 T IY0 Z", type: null },
    ];
    expect(validateDictionaries([{ items }])).toEqual([
      {
        items: [
          { key: "km/h", value: "kilometers per hour", type: "alias" },
          { key: "SQL", value: "EH1 S K Y UW1 EH1 L", type: "phoneme", case_sensitive: true },
          { key: "Kubernetes", value: "K UW2 B ER0 N EH1 T IY0 Z" },
        ],
      },
    ]);
    // A phoneme value may hold brackets; only alias keys are restricted.
    expect(() =>
      validateDictionaries([{ items: [{ key: "a(b)", value: "b", type: "phoneme" }] }]),
    ).not.toThrow();
  });

  it("reads a dictionary file as a list, one object or a bare items array", () => {
    const items = [{ key: "Nguyen", value: "win" }];
    expect(dictionariesFromJson(items)).toEqual([{ items }]);
    expect(dictionariesFromJson({ items })).toEqual([{ items }]);
    expect(dictionariesFromJson([{ items }, { items }])).toEqual([{ items }, { items }]);
    expect(dictionariesFromJson([{ id: "d", version: "v" }])).toEqual([{ id: "d", version: "v" }]);
  });

  it("parses id@version and refuses a missing version", () => {
    expect(parseDictionaryRef("dict_1@ver_2")).toEqual({ id: "dict_1", version: "ver_2" });
    expect(() => parseDictionaryRef("dict_1")).toThrow(/pinned version/);
    expect(() => parseDictionaryRef("dict_1@")).toThrow(/pinned version/);
  });
});

describe("speaker helpers", () => {
  it("turns dialogue into tagged text with one voice per distinct speaker", () => {
    const result = turnsToSpeakerText([
      { text: "Hi.", voice: "adrian" },
      { text: "Hello.", voice: VOICE_B },
      { text: "Bye.", voice: "Adrian" },
    ]);
    expect(result).toEqual({
      text: "<|speaker:0|>Hi.<|speaker:1|>Hello.<|speaker:0|>Bye.",
      voices: [FISH_PUBLIC_VOICES.adrian, VOICE_B],
    });
    expect(speakerIndexes(result.text)).toEqual([0, 1]);
  });

  it("resolves voices and counts bytes", () => {
    expect(resolveFishVoice(" delia ")).toBe(FISH_PUBLIC_VOICES.delia);
    expect(() => resolveFishVoice("https://fish.audio/m/x")).toThrow(/voice id/);
    expect(utf8Length("é")).toBe(2);
  });
});

describe("applyAliasRules (the text Fish bills)", () => {
  const dicts = (...items: Array<Record<string, unknown>>) => validateDictionaries([{ items }]);

  it("leaves the text unchanged without alias rules, or with references only", () => {
    expect(applyAliasRules("Kubernetes 1", dicts({ key: "Kubernetes", value: "K UW2" }))).toBe(
      "Kubernetes 1",
    );
    expect(applyAliasRules("a", [{ id: "d", version: "v" }])).toBe("a");
    expect(applyAliasRules("a")).toBe("a");
  });

  it("replaces alias keys case-insensitively unless case_sensitive is set", () => {
    const d = dicts(
      { key: "km/h", value: "kilometers per hour", type: "alias" },
      { key: "Dr.", value: "Doctor", type: "alias", case_sensitive: true },
    );
    expect(applyAliasRules("50 KM/H, ask Dr. Lee and dr. Kim", d)).toBe(
      "50 kilometers per hour, ask Doctor Lee and dr. Kim",
    );
  });

  it("picks the earliest match, then the longest key, then the first rule; phoneme rules keep the key", () => {
    const d = validateDictionaries([
      {
        items: [
          { key: "SQL", value: "sequel", type: "alias" },
          { key: "SQL Server", value: "EH1 S", type: "phoneme" },
          { key: "QL", value: "never", type: "alias" },
        ],
      },
      { items: [{ key: "sql", value: "ignored, the first rule wins", type: "alias" }] },
    ]);
    expect(applyAliasRules("SQL Server and SQL", d)).toBe("SQL Server and sequel");
  });

  it("does not match a replacement again", () => {
    const d = dicts(
      { key: "k8s", value: "Kubernetes k8s", type: "alias" },
      { key: "Kubernetes", value: "K8", type: "alias" },
    );
    expect(applyAliasRules("k8s", d)).toBe("Kubernetes k8s");
  });

  it("bills the expanded text: billedUtf8Bytes follows the aliases, utf8Bytes the text as sent", () => {
    const result = plan({
      text: "Đi 50 km/h.",
      dictionaries: dicts({ key: "km/h", value: "ki-lô-mét mỗi giờ", type: "alias" }),
    });
    expect(result.body.text).toBe("Đi 50 km/h.");
    expect(result.billedText).toBe("Đi 50 ki-lô-mét mỗi giờ.");
    expect(result.utf8Bytes).toBe(utf8Length("Đi 50 km/h."));
    expect(result.billedUtf8Bytes).toBe(utf8Length("Đi 50 ki-lô-mét mỗi giờ."));
  });

  it("warns that published versions can hold alias rules the estimate cannot see", () => {
    const result = plan({ dictionaries: [{ id: "dict_1", version: "ver_9" }] });
    expect(result.billedUtf8Bytes).toBe(result.utf8Bytes);
    expect(result.warnings.join("\n")).toMatch(/alias rules in a published dictionary version/);
  });
});
