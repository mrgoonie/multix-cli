#!/usr/bin/env node
/**
 * Keep a release-please branch to what a release may change.
 *
 * release-please reads the files it updates and picks the commit it builds on
 * in separate requests. A merge that lands between the two leaves the branch
 * with the older text of a file, and merging it reverts that merge without a
 * conflict. This rebuilds every such file from the commit the branch starts
 * at, changing only the version, and refuses a branch that touches others.
 *
 * Usage: node repair-release-branch.mjs <target branch ref> <release-please config> <manifest>
 * Prints the repaired files, one per line. It writes them; the caller commits.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [target, configPath, manifestPath] = process.argv.slice(2);
if (!target || !configPath || !manifestPath) {
  console.error("usage: repair-release-branch.mjs <target ref> <config> <manifest>");
  process.exit(2);
}

const VERSION = /\d+\.\d+\.\d+(?:-[\w.]+)?/;
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const base = git("merge-base", "HEAD", target).trim();
const atBase = (path) => git("show", `${base}:${path}`);
const now = (path) => readFileSync(path, "utf8");

const from = JSON.parse(atBase("package.json")).version;
const to = JSON.parse(now(manifestPath))["."];
if (!to || to === from) throw new Error(`no new version in ${manifestPath}`);

const options = JSON.parse(atBase(configPath)).packages["."];
const changelog = options["changelog-path"] ?? "CHANGELOG.md";
const marked = options["extra-files"].map((file) => file.path);

/** The base text with the version of this release on its marked lines. */
const withMarkedVersion = (path) =>
  atBase(path)
    .split("\n")
    .map((line) => (line.includes("x-release-please-version") ? line.replace(VERSION, to) : line))
    .join("\n");

/** The base JSON with the package's own version replaced. */
const withPackageVersion = (path) => {
  const json = JSON.parse(atBase(path));
  json.version = to;
  if (json.packages?.[""]) json.packages[""].version = to;
  return `${JSON.stringify(json, null, 2)}\n`;
};

const expected = new Map([
  ...marked.map((path) => [path, withMarkedVersion(path)]),
  ...["package.json", "package-lock.json"].map((path) => [path, withPackageVersion(path)]),
]);

const allowed = new Set([...expected.keys(), changelog, manifestPath]);
const others = git("diff", "--name-only", "-z", base, "HEAD")
  .split("\0")
  .filter((path) => path && !allowed.has(path));
if (others.length > 0) {
  throw new Error(`the release branch changes files a release must not: ${others.join(", ")}`);
}

// A release only adds its own entry, so every earlier one has to be there still.
const entries = (text) => text.slice(Math.max(text.indexOf("\n## "), 0)).trimEnd();
if (
  !now(changelog)
    .trimEnd()
    .endsWith(entries(atBase(changelog)))
) {
  throw new Error(`${changelog} lost earlier entries`);
}

for (const [path, text] of expected) {
  if (!text.includes(to)) throw new Error(`${path} has no version to update`);
  const same = path.endsWith(".json")
    ? JSON.stringify(JSON.parse(now(path))) === JSON.stringify(JSON.parse(text))
    : now(path) === text;
  if (same) continue;
  writeFileSync(path, text);
  console.log(path);
}
