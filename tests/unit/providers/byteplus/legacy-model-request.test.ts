/**
 * The image-to-video and reference-to-video commands send the documented
 * Seedance model ID in place of a legacy multix name, and warn about it.
 */

import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerBytePlusCommands } from "../../../../src/providers/byteplus/commands/index.js";

let posted: Record<string, unknown>[] = [];
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  posted = [];
  vi.stubEnv("BYTEPLUS_API_KEY", "bp-test-key");
  vi.stubGlobal("fetch", async (_input: string | URL | Request, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "POST") posted.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: "task-1" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function run(args: string[]): Promise<void> {
  const program = new Command().exitOverride();
  registerBytePlusCommands(program);
  await program.parseAsync(["byteplus", ...args], { from: "user" });
}

describe("byteplus legacy Seedance names on the request", () => {
  it.each([
    [
      "image-to-video -m seedance-2.0-pro",
      [
        "image-to-video",
        "https://example.com/first.png",
        "--prompt",
        "slow pan",
        "-m",
        "seedance-2.0-pro",
        "--async",
      ],
      "seedance-2.0-pro",
    ],
    [
      "r2v -m seedance-2.0",
      [
        "r2v",
        "--prompt",
        "slow pan",
        "--ref-image",
        "https\\://example.com/ref.png",
        "-m",
        "seedance-2.0",
        "--async",
      ],
      "seedance-2.0",
    ],
  ])("%s sends dreamina-seedance-2-0-260128 and warns", async (_name, args, legacy) => {
    await run(args);

    expect(posted).toHaveLength(1);
    expect(posted[0]?.model).toBe("dreamina-seedance-2-0-260128");
    const warnings = warnSpy.mock.calls.map((call) => String(call[0]));
    expect(
      warnings.some(
        (w) =>
          w.includes(`"${legacy}" is not a documented BytePlus model ID`) &&
          w.includes("dreamina-seedance-2-0-260128"),
      ),
    ).toBe(true);
  });
});
