import { describe, expect, it } from "vitest";
import { catalogPayload } from "../src/jobs/catalog-view.js";
import type { CliCommand, CliOption } from "../src/jobs/cli-catalog-types.js";
import { CLI_CATALOG, optionName } from "../src/jobs/cli-catalog.js";
import {
  type CommandPolicy,
  EXCLUDED_COMMANDS,
  GROUP_KEYS,
  policyFor,
} from "../src/jobs/cli-command-policy.js";

/**
 * Walks every catalog command that spends on a provider and checks each option
 * able to raise spend past the operator caps: counts, durations, resolutions
 * and raw request bodies, found by name. Per-output settings (image size,
 * quality, steps, fps) are not walked: each stays within the provider's own
 * per-model limits, and the count cap bounds how many outputs pay for them.
 */

type SpendKind = "count" | "duration" | "resolution" | "raw";

/** Groups that get no provider keys because they only work on local files. */
const LOCAL_GROUPS: ReadonlySet<string> = new Set(["media"]);

/**
 * Options that look able to raise spend but do not, or whose spend is bounded
 * another way. Key: `<command> --<option>`. Every entry must still match an
 * option the walk finds; a stale one fails the test.
 */
const NOT_SPEND: Readonly<Record<string, string>> = {
  // The hard token ceiling covers all media and questions together per pass.
  // qa-estimates.test.ts checks high resolution and both window size limits.
  "gemini decide --resolution": "input detail within one 262144-token request",
  "video judge --resolution": "input detail within at most two 262144-token requests",
  "video defects --resolution": "input detail within at most two 262144-token requests",
  "video judge --window-seconds": "groups checks within each request, never adds requests",
  "video defects --window-seconds": "groups checks within each request, never adds requests",
  "elevenlabs transcribe --num-speakers": "a diarization hint; billing is by audio length",
  "elevenlabs dub --num-speakers": "a diarization hint; the command is uncapped anyway",
  "fish tts --chunk-length": "a text chunking size; billing is by the bytes of the text",
  "atlas image --resolution": "an image tier (1k, 2k); --num-images bounds the number of images",
  "atlas image-to-image --resolution":
    "an image tier (1k, 2k); --num-images bounds the number of images",
  "sume image --resolution": "an image tier (1K, 2K); --num-images bounds the number of images",
  "sume estimate --duration": "a price quote; nothing is generated or billed",
  "sume estimate --resolution": "a price quote; nothing is generated or billed",
  "sume estimate --num-images": "a price quote; nothing is generated or billed",
  "toapis quote --resolution": "a price quote; nothing is generated or billed",
  "toapis quote --duration": "a price quote; nothing is generated or billed",
  "toapis quote --count": "a price quote; nothing is generated or billed",
  "iteracompute estimate --count": "a price quote; nothing is generated or billed",
  "speech generate --extra":
    "keys come from a fixed list per provider; the billed ones (previous_text, next_text) add text, which no TTS cap bounds",
};

/** What an option can raise, judged from its name; undefined when nothing. */
function spendKind(option: CliOption, policy: CommandPolicy): SpendKind | undefined {
  if (!option.takesValue) return undefined;
  const name = optionName(option);
  if (/^(n|num|count)$|^num-|-count$/.test(name)) return "count";
  if (/duration|seconds|length/.test(name)) return "duration";
  if (/resolution/.test(name)) return "resolution";
  // A downloaded media file is not a request body.
  if (policy.fileOptions?.[name] && name !== "plan") return undefined;
  if (/^(input|extra|flags|body|params|plan|options)$|-options$/.test(name)) return "raw";
  return undefined;
}

function isCovered(name: string, kind: SpendKind, policy: CommandPolicy): boolean {
  if (policy.uncappedSpend) return true;
  if (policy.uncappedOptions?.includes(name)) return true;
  if (policy.unsupported?.includes(name) || policy.forced?.[name] !== undefined) return true;
  if (kind === "raw") return false;
  if (kind === "duration" && policy.caps?.audioLength?.some((rule) => rule.option === name)) {
    return true;
  }
  return policy.caps?.[kind]?.includes(name) ?? false;
}

/** Commands a remote caller can run that spend on a provider (their group gets provider keys). */
function spendingCommands(): CliCommand[] {
  return CLI_CATALOG.groups
    .filter((group) => (GROUP_KEYS[group.group]?.length ?? 0) > 0)
    .flatMap((group) => group.commands)
    .filter((command) => !EXCLUDED_COMMANDS.has(command.command));
}

describe("spend caps cover every catalog command", () => {
  it("caps or marks uncapped every option that can raise spend", () => {
    const uncovered: string[] = [];
    const exempted = new Set<string>();
    for (const command of spendingCommands()) {
      const policy = policyFor(command.command);
      for (const option of command.options) {
        const kind = spendKind(option, policy);
        if (!kind) continue;
        const name = optionName(option);
        const key = `${command.command} --${name}`;
        if (NOT_SPEND[key]) exempted.add(key);
        else if (!isCovered(name, kind, policy)) uncovered.push(`${key} (${kind})`);
      }
    }
    expect(uncovered, "cap these in cli-command-policy.ts or mark them uncapped").toEqual([]);
    expect(Object.keys(NOT_SPEND).filter((key) => !exempted.has(key))).toEqual([]);
  });

  it("leaves no provider group out of the walk", () => {
    const unwalked = CLI_CATALOG.groups
      .filter((group) => (GROUP_KEYS[group.group]?.length ?? 0) === 0)
      .filter((group) => !LOCAL_GROUPS.has(group.group))
      .filter((group) => group.commands.some((c) => !EXCLUDED_COMMANDS.has(c.command)))
      .map((group) => group.group);
    expect(unwalked, "add the group's keys to GROUP_KEYS, or to LOCAL_GROUPS here").toEqual([]);
  });

  it("does not mark uncapped only when given an option the model fills when omitted", () => {
    const leftToModel: string[] = [];
    for (const command of spendingCommands()) {
      const policy = policyFor(command.command);
      if (policy.uncappedSpend) continue;
      for (const name of policy.uncappedOptions ?? []) {
        const option = command.options.find((o) => optionName(o) === name);
        const kind = option && spendKind(option, policy);
        if (kind && kind !== "raw" && option.default === undefined) {
          leftToModel.push(`${command.command} --${name}`);
        }
      }
    }
    expect(leftToModel, "an omitted value is uncapped too: mark the command").toEqual([]);
  });

  it("does not leave an omitted capped resolution to the model", () => {
    const leftToModel: string[] = [];
    for (const command of spendingCommands()) {
      const policy = policyFor(command.command);
      const caps = policy.caps;
      if (policy.uncappedSpend || caps?.fillResolution || caps?.resolutionFromModel) continue;
      for (const name of caps?.resolution ?? []) {
        const option = command.options.find((o) => optionName(o) === name);
        if (option?.default === undefined) leftToModel.push(`${command.command} --${name}`);
      }
    }
    expect(leftToModel, "set fillResolution or resolutionFromModel").toEqual([]);
  });

  it("flags an unclassified spend option on a new command", () => {
    const option: CliOption = {
      long: "--num-videos",
      flags: "--num-videos <n>",
      description: "How many videos",
      required: false,
      takesValue: true,
      valueOptional: false,
      variadic: false,
      negatable: false,
    };
    expect(spendKind(option, {})).toBe("count");
    expect(isCovered("num-videos", "count", {})).toBe(false);
    expect(isCovered("num-videos", "count", { caps: { count: ["num-videos"] } })).toBe(true);
    const body = { ...option, long: "--options", flags: "--options <json>", description: "x" };
    expect(spendKind(body, {})).toBe("raw");
    expect(isCovered("options", "raw", { uncappedOptions: ["options"] })).toBe(true);
  });

  it("shows the new uncapped cases in multix_catalog", () => {
    // biome-ignore lint/suspicious/noExplicitAny: JSON payloads are untyped in tests
    const commands = (group: string): any[] => catalogPayload({}, group).commands as any[];
    const atlasVideo = commands("atlas").find((c) => c.command === "atlas video");
    expect(atlasVideo.options.find((o: { name: string }) => o.name === "resolution")).toMatchObject(
      { uncapped_spend: "when omitted, the model picks the resolution" },
    );
    const falVideo = commands("fal").find((c) => c.command === "fal video");
    expect(falVideo.uncapped_spend).toBe(
      "the model picks the resolution (fal video has no --resolution)",
    );
    const tts = commands("openrouter").find((c) => c.command === "openrouter tts");
    expect(tts.options.find((o: { name: string }) => o.name === "provider-options")).toMatchObject({
      uncapped_spend: "with this option, the server caps do not bound the request",
    });
  });
});
