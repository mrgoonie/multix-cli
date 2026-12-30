/** A paid recipe is printed even when saving it fails. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerPromptCommands } from "../../src/commands/prompt/index.js";

vi.mock("../../src/providers/gemini/key-pool.js", () => ({
  requireGeminiKeys: () => undefined,
  withGeminiKey: async () => ({ recipe: { title: "Paid recipe" } }),
}));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-save-"));
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("prompt extract --save", () => {
  it("keeps the recipe on stdout when the library cannot be written", async () => {
    const media = path.join(dir, "a.png");
    const blocked = path.join(dir, "not-a-directory");
    fs.writeFileSync(media, "x");
    fs.writeFileSync(blocked, "x");
    const printed: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => void printed.push(String(line)));
    const program = new Command().exitOverride();
    registerPromptCommands(program);
    await expect(
      program.parseAsync(["prompt", "extract", media, "--save", "--dir", blocked], {
        from: "user",
      }),
    ).rejects.toThrow();
    expect(printed.join("\n")).toContain("Paid recipe");
  });
});
