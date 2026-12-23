/**
 * What the Seedance commands put on the wire: the documented model ID in place
 * of a legacy multix name (with a warning), and settings the model takes.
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

describe("byteplus Seedance settings on the request", () => {
  const text = () => (posted[0] as { content: { text: string }[] }).content[0]?.text;

  it("lowers the default resolution for a model without 1080p", async () => {
    await run(["video", "--prompt", "p", "-m", "dreamina-seedance-2-0-mini-260615", "--async"]);
    expect(text()).toBe("p --rs 720p --dur 8 --rt 16:9");
  });

  it("sends the adaptive ratio for a first frame on Seedance 2.6", async () => {
    const model = "dreamina-seedance-2-6-261215";
    await run(["i2v", "https://example.com/a.png", "--prompt", "p", "-m", model, "--async"]);
    expect(text()).toBe("p --rs 1080p --dur 8 --rt adaptive");
  });

  it("takes --duration -1 on reference-to-video", async () => {
    const model = "dreamina-seedance-2-5-flash-261115";
    const ref = ["--ref-video", "https\\://example.com/a.mp4:reference_video"];
    await run(
      ["r2v", "--prompt", "p", ...ref, "-m", model].concat([
        "--duration",
        "-1",
        "--aspect-ratio",
        "adaptive",
        "--async",
      ]),
    );
    expect(text()).toBe("p --rs 720p --dur -1 --rt adaptive");
  });

  it("submits nothing when the model does not take the settings", async () => {
    const args = ["video", "--prompt", "p", "-m", "dreamina-seedance-2-5-flash-261115"];
    await expect(run([...args, "--resolution", "1080p"])).rejects.toThrow(/use 480p, 720p/);
    await expect(run([...args, "--duration", "45"])).rejects.toThrow(/4-30/);
    expect(posted).toHaveLength(0);
  });
});
