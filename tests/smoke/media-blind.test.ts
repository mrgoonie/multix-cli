import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareBlind, revealBlind } from "../../src/commands/media/media-blind.js";
import { isolatedEnv } from "./child-env.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const fixture = path.join(root, "tests/fixtures/blind-images");
const manifest = path.join(fixture, "manifest.json");
const drawtext = spawnSync("ffmpeg", ["-filters"], { encoding: "utf8" }).stdout?.includes(
  " drawtext ",
);
const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
const score = (id: string, accepted: boolean) => ({
  id,
  composition: 3,
  prompt_adherence: 5,
  identity: 4,
  texture: 2,
  accepted,
});

describe("blind review of saved images", { timeout: 60_000 }, () => {
  let tmp: string;
  const f = (name: string) => path.join(tmp, name);
  const cli = (...args: string[]) =>
    execa("node", [path.join(root, "dist/cli.js"), "media", ...args, "--json"], {
      cwd: tmp,
      env: { ...isolatedEnv(tmp), MULTIX_HISTORY: "1", MULTIX_HISTORY_FILE: f("history.jsonl") },
      extendEnv: false,
      reject: false,
    });
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-blind-"));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it.skipIf(!drawtext)(
    "anonymizes source metadata, requires complete scores and counts the charged failure",
    async () => {
      const made = await cli("blind", manifest, "--seed", "71", "--output-dir", "run");
      expect(made.exitCode, made.stderr).toBe(0);
      const review = f("run/review");
      const key = f("run/answer-key.json");
      const scores = path.join(review, "scores.json");
      const sheet = path.join(review, "1.png");
      expect(fs.readdirSync(review).sort()).toEqual(["1.png", "scores.json"]);
      expect(
        fs.readFileSync(path.join(fixture, "amber-1.png")).includes("amber mock-east v10"),
      ).toBe(true);
      for (const file of [scores, sheet]) {
        expect(fs.readFileSync(file, "latin1")).not.toMatch(
          /amber|indigo|mock-east|mock-west|v10|v21|tEXt|iTXt|zTXt|eXIf|actual_usd|seed|provider|model/,
        );
      }
      await prepareBlind(manifest, f("repeat"), "71");
      expect(fs.readFileSync(f("repeat/review/1.png"))).toEqual(fs.readFileSync(sheet));
      expect(read(f("repeat/answer-key.json"))).toEqual(read(key));
      await prepareBlind(manifest, f("other"), "72");
      expect(fs.readFileSync(f("other/review/1.png"))).not.toEqual(fs.readFileSync(sheet));
      const reveal = () => cli("reveal", key, "--scores", scores);
      const blank = await reveal();
      expect(blank.exitCode).not.toBe(0);
      expect(blank.stdout).not.toMatch(/amber|indigo/);
      const template = read(scores);
      expect(template.scores).toHaveLength(5);
      template.scores = template.scores
        .map(({ id }: { id: string }) => score(id, ["1.1", "1.2", "1.4"].includes(id)))
        .reverse();
      fs.writeFileSync(scores, JSON.stringify(template));
      expect(() => revealBlind(f("other/answer-key.json"), scores)).toThrow(/matching review/);
      const result = await reveal();
      expect(result.exitCode, result.stderr).toBe(0);
      const { results, attempts } = JSON.parse(result.stdout).data;
      expect(results).toHaveLength(2);
      expect(results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            model: "amber",
            attempted: 3,
            accepted: 2,
            failures: 0,
            total_usd: 0.24,
            per_accepted_usd: 0.12,
          }),
          expect.objectContaining({
            model: "indigo",
            attempted: 3,
            accepted: 1,
            failures: 1,
            total_usd: 0.22,
            per_accepted_usd: 0.22,
          }),
        ]),
      );
      expect(attempts).toContainEqual(
        expect.objectContaining({ file: "indigo-3.png", score: score("1.2", true) }),
      );
      expect(fs.existsSync(f("history.jsonl"))).toBe(false);
      template.scores[0] = template.scores[1];
      fs.writeFileSync(scores, JSON.stringify(template));
      expect(() => revealBlind(key, scores)).toThrow(/exactly once/);
    },
  );

  it.skipIf(!drawtext)(
    "separates prompts and resolutions, keeping unpriced failures and zero accepted explicit",
    async () => {
      const base = read(manifest).attempts[0];
      const a = { ...base, file: path.join(fixture, base.file) };
      const attempts = [
        a,
        { ...base, file: undefined, attempt: 2, actual_usd: null, error: "failed" },
        { ...a, resolution: "256x256" },
        { ...a, prompt: "other", actual_usd: undefined },
      ];
      fs.writeFileSync(f("manifest.json"), JSON.stringify({ attempts }));
      await prepareBlind(f("manifest.json"), f("out"), "x");
      const scores = f("out/review/scores.json");
      const template = read(scores);
      template.scores = [score("1.1", true), score("2.1", false), score("3.1", true)];
      fs.writeFileSync(scores, JSON.stringify(template));
      const { results } = revealBlind(f("out/answer-key.json"), scores);
      expect(results).toMatchObject([
        {
          accepted: 1,
          failures: 1,
          unknown_costs: 1,
          known_usd: 0.08,
          total_usd: null,
          per_accepted_usd: null,
        },
        { accepted: 0, unknown_costs: 0, total_usd: 0.08, per_accepted_usd: null },
        { accepted: 1, unknown_costs: 1, known_usd: null, total_usd: null, per_accepted_usd: null },
      ]);
      await expect(prepareBlind(manifest, f("out"), "a")).rejects.toThrow(/new --output-dir/);
    },
  );

  it.skipIf(!drawtext || process.platform === "win32")(
    "resolves directory symlinks before parent segments",
    async () => {
      fs.mkdirSync(f("batch/nested"), { recursive: true });
      fs.symlinkSync(f("batch/nested"), f("current"), "dir");
      fs.copyFileSync(path.join(fixture, "amber-1.png"), f("batch/selected.png"));
      const row = { ...read(manifest).attempts[0], file: "current/../selected.png" };
      fs.writeFileSync(f("manifest.json"), JSON.stringify({ attempts: [row] }));
      await prepareBlind(f("manifest.json"), `${tmp}/current/../out`, "x");
      expect(fs.existsSync(f("batch/out/review/1.png"))).toBe(true);
      expect(fs.existsSync(f("out"))).toBe(false);
    },
  );

  it("reports groups with only failed attempts without inventing images or scores", async () => {
    const failed = read(manifest).attempts.filter((row: { error?: string }) => row.error);
    fs.writeFileSync(f("manifest.json"), JSON.stringify({ attempts: failed }));
    await prepareBlind(f("manifest.json"), f("out"), "a");
    expect(fs.readdirSync(f("out/review"))).toEqual(["scores.json"]);
    const report = revealBlind(f("out/answer-key.json"), f("out/review/scores.json"));
    expect(report.results).toMatchObject([
      { accepted: 0, attempted: 1, failures: 1, total_usd: 0.02, per_accepted_usd: null },
    ]);
    expect(report.attempts[0]?.score).toBeNull();
  });

  it("refuses URLs or duplicate attempts before any composition", async () => {
    const row = { ...read(manifest).attempts[0], file: "https://example.org/one.png" };
    for (const attempts of [[row], [row, row]]) {
      fs.writeFileSync(f("manifest.json"), JSON.stringify({ attempts }));
      await expect(prepareBlind(f("manifest.json"), f("out"), "a")).rejects.toThrow(
        /local file|Duplicate/,
      );
      expect(fs.existsSync(f("out"))).toBe(false);
    }
  });
});
