import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("release workflows", () => {
  it("auto-completes stable releases from the main release-please workflow", () => {
    const workflow = fs.readFileSync(".github/workflows/release-please.yml", "utf8");

    expect(workflow).toContain("id: release");
    expect(workflow).toContain("steps.release.outputs.prs_created");
    expect(workflow).toContain("Resolve release PR");
    expect(workflow).toContain('--repo "$GITHUB_REPOSITORY"');
    expect(workflow).toContain("Validate stable release PR");
    expect(workflow).toContain("gh pr merge");
    expect(workflow).toContain(
      'gh pr merge "${{ steps.release-pr.outputs.number }}" --repo "$GITHUB_REPOSITORY"',
    );
    expect(workflow).toContain("skip-github-pull-request: true");
    expect(workflow).toContain("npm publish --access public --tag latest");
    expect(workflow).toContain("npm install -g npm@latest");
    expect(workflow).not.toContain("secrets.NPM_TOKEN");
    expect(workflow).toContain("id-token: write");
  });

  it("auto-completes beta releases from the dev release-please workflow", () => {
    const workflow = fs.readFileSync(".github/workflows/release-please-beta.yml", "utf8");

    expect(workflow).toContain("steps.release.outputs.prs_created");
    expect(workflow).toContain("Resolve release PR");
    expect(workflow).toContain("Validate beta release PR");
    expect(workflow).toContain(
      'gh pr merge "${{ steps.release-pr.outputs.number }}" --repo "$GITHUB_REPOSITORY"',
    );
    expect(workflow).toContain("id: merged-release");
    expect(workflow).toContain("skip-github-pull-request: true");
    expect(workflow).toContain("steps.merged-release.outputs.release_created");
    expect(workflow).toContain("group: release-please-beta");
  });

  it("keeps beta versions out of the stable manifest and stable releases", () => {
    const stable = fs.readFileSync(".github/workflows/release-please.yml", "utf8");
    const beta = fs.readFileSync(".github/workflows/release-please-beta.yml", "utf8");

    expect(stable).toContain("manifest-file: .release-please-manifest.json");
    expect(stable).not.toContain(".release-please-manifest-beta.json");
    expect(beta).toContain("manifest-file: .release-please-manifest-beta.json");
    expect(beta).not.toContain("manifest-file: .release-please-manifest.json");
    expect(stable.match(/refusing stable release of prerelease version/g)).toHaveLength(2);
    expect(beta).toContain("refusing beta release of non-beta version");

    const stableManifest = JSON.parse(fs.readFileSync(".release-please-manifest.json", "utf8"));
    const betaManifest = JSON.parse(fs.readFileSync(".release-please-manifest-beta.json", "utf8"));
    expect(Object.keys(betaManifest)).toEqual(Object.keys(stableManifest));
  });

  it("repairs the release branch before validating it, and merges only that commit", () => {
    for (const file of ["release-please.yml", "release-please-beta.yml"]) {
      const workflow = fs.readFileSync(`.github/workflows/${file}`, "utf8");
      const repair = workflow.indexOf("repair-release-branch.mjs");
      expect(repair).toBeGreaterThan(0);
      expect(workflow.indexOf("npm run typecheck")).toBeGreaterThan(repair);
      expect(workflow).toContain('--match-head-commit "$(git rev-parse HEAD)"');
      expect(workflow).toContain("fetch-depth: 0");
    }
  });

  it("keeps release branches so their queued PR runs do not fail", () => {
    for (const file of ["release-please.yml", "release-please-beta.yml"]) {
      const workflow = fs.readFileSync(`.github/workflows/${file}`, "utf8");
      expect(workflow).not.toContain("--delete-branch");
    }
    for (const file of ["ci.yml", "self-hosted-images.yml"]) {
      const workflow = fs.readFileSync(`.github/workflows/${file}`, "utf8");
      expect(workflow).toContain("!startsWith(github.head_ref, 'release-please--')");
    }
  });

  it("hands beta releases to publish.yml, the npm trusted publisher", () => {
    const workflow = fs.readFileSync(".github/workflows/release-please-beta.yml", "utf8");
    const publish = fs.readFileSync(".github/workflows/publish.yml", "utf8");

    expect(workflow).toContain("id: release");
    expect(workflow).toContain("steps.release.outputs.release_created");
    expect(workflow).toContain("actions: write");
    expect(workflow).toContain(
      'gh workflow run publish.yml --repo "$GITHUB_REPOSITORY" --ref "$TAG_NAME" -f tag=beta',
    );
    expect(workflow).toContain(
      "TAG_NAME: ${{ steps.release.outputs.tag_name || steps.merged-release.outputs.tag_name }}",
    );
    expect(workflow).not.toContain("npm publish");
    expect(workflow).not.toContain("secrets.NPM_TOKEN");

    expect(publish).toContain("workflow_dispatch:");
    expect(publish).toContain("id-token: write");
    expect(publish).toContain(
      'npm publish --access public --tag "${{ steps.dist-tag.outputs.tag }}"',
    );
    expect(publish).not.toContain("secrets.NPM_TOKEN");
  });
});

describe("repair of a release branch", () => {
  const script = path.resolve(".github/scripts/repair-release-branch.mjs");
  let repo: string;

  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: repo,
      stdio: "pipe",
    });
  const write = (name: string, text: string) => fs.writeFileSync(path.join(repo, name), text);
  const read = (name: string) => fs.readFileSync(path.join(repo, name), "utf8");
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-qm", message);
  };
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const skill = (version: string, body: string) =>
    `version: ${version} # x-release-please-version\n${body}\n`;
  const repair = () =>
    execFileSync(process.execPath, [script, "dev", "config.json", "manifest.json"], {
      cwd: repo,
      encoding: "utf8",
      stdio: "pipe",
    });

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "multix-release-"));
    git("init", "-qb", "dev");
    write("config.json", json({ packages: { ".": { "extra-files": [{ path: "SKILL.md" }] } } }));
    write("manifest.json", json({ ".": "1.0.0" }));
    write("package.json", json({ name: "x", version: "1.0.0", dependencies: { a: "2.0.0" } }));
    write("package-lock.json", json({ version: "1.0.0", packages: { "": { version: "1.0.0" } } }));
    write("CHANGELOG.md", "# Changelog\n\n## 1.0.0\n\n* first\n");
    write("SKILL.md", skill("1.0.0", "old line\nnew line, needs 1.0.0"));
    commit("base");
    git("checkout", "-qb", "release");
    write("manifest.json", json({ ".": "1.1.0-beta.1" }));
    write(
      "package.json",
      json({ name: "x", version: "1.1.0-beta.1", dependencies: { a: "2.0.0" } }),
    );
    write(
      "package-lock.json",
      json({ version: "1.1.0-beta.1", packages: { "": { version: "1.1.0-beta.1" } } }),
    );
    write("CHANGELOG.md", "# Changelog\n\n## 1.1.0-beta.1\n\n* second\n\n## 1.0.0\n\n* first\n");
    write("SKILL.md", skill("1.1.0-beta.1", "old line\nnew line, needs 1.0.0"));
  });

  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

  it("leaves a correct release alone", () => {
    commit("release");
    expect(repair()).toBe("");
  });

  it("puts back lines and dependencies the release would revert", () => {
    write("SKILL.md", skill("1.1.0-beta.1", "old line"));
    write(
      "package.json",
      json({ name: "x", version: "1.1.0-beta.1", dependencies: { a: "1.0.0" } }),
    );
    commit("release");
    expect(repair().trim().split("\n").sort()).toEqual(["SKILL.md", "package.json"]);
    expect(read("SKILL.md")).toBe(skill("1.1.0-beta.1", "old line\nnew line, needs 1.0.0"));
    expect(JSON.parse(read("package.json"))).toMatchObject({
      version: "1.1.0-beta.1",
      dependencies: { a: "2.0.0" },
    });
  });

  it("refuses a release that touches other files or drops changelog entries", () => {
    write("other.ts", "export {};\n");
    commit("release");
    expect(repair).toThrow(/must not: other\.ts/);
    git("rm", "-q", "other.ts");
    write("CHANGELOG.md", "# Changelog\n\n## 1.1.0-beta.1\n\n* second\n");
    commit("release again");
    expect(repair).toThrow(/lost earlier entries/);
  });
});
