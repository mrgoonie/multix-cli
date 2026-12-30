/** `multix prompt` over a library directory, with no key and no network. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { afterAll, describe, expect, it } from "vitest";
import { isolatedEnv } from "../smoke/child-env.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/cli.js");
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "multix-prompt-"));

async function multix(...args: string[]) {
  return execa("node", [CLI, ...args], {
    cwd,
    env: isolatedEnv(cwd),
    extendEnv: false,
    reject: false,
  });
}

const data = async (...args: string[]) => {
  const result = await multix(...args, "--json");
  expect(result.exitCode, result.stdout + result.stderr).toBe(0);
  return JSON.parse(result.stdout).data;
};

afterAll(() => fs.rmSync(cwd, { recursive: true, force: true }));

describe("multix prompt", () => {
  it("saves, searches, edits, renders and removes an entry", async () => {
    const saved = await data(
      "prompt",
      "save",
      "--title",
      "Ink sketch",
      "--prompt",
      "Ink sketch of {subject}",
      "--style",
      "Ink Wash",
    );
    const files = fs.readdirSync(path.join(cwd, "prompts")).sort();
    expect(files).toEqual([`${saved.id}.json`, `${saved.id}.md`]);
    expect((await data("prompt", "search", "sketch")).total).toBe(1);
    expect((await data("prompt", "list", "--style", "oil")).total).toBe(0);
    await data("prompt", "edit", saved.id.slice(0, 12), "--tag", "line art");
    expect((await data("prompt", "show", saved.id)).recipe.tags).toEqual(["line-art"]);
    expect((await data("prompt", "render", saved.id, "--var", "subject=a cat")).prompt).toBe(
      "Ink sketch of a cat",
    );
    await data("prompt", "rm", saved.id);
    expect(fs.readdirSync(path.join(cwd, "prompts"))).toEqual([]);
  }, 60_000);

  it("prices an extraction and keeps local commands free of cost flags", async () => {
    fs.writeFileSync(path.join(cwd, "a.png"), "x");
    const estimate = await multix("prompt", "extract", "a.png", "--estimate");
    expect(estimate.exitCode).toBe(0);
    expect(estimate.stdout).toContain("proven ceiling");
    expect((await multix("prompt", "list", "--help")).stdout).not.toContain("--estimate");
  }, 60_000);
});
