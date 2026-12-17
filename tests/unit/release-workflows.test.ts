import fs from "node:fs";
import { describe, expect, it } from "vitest";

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
