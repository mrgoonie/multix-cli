import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  LIGHT_SELECTOR,
  MARKER,
  expandNoJsLightTheme,
  ruleDeclarations,
} from "../scripts/no-js-light-theme.mjs";

const readSrc = (path) => readFile(new URL(`../src/styles/${path}`, import.meta.url), "utf8");
const readDist = (path) => readFile(new URL(`../dist/${path}`, import.meta.url), "utf8");
const [tokensCss, customCss] = await Promise.all([readSrc("tokens.css"), readSrc("custom.css")]);

const NO_JS_MEDIA = /@media\s*\(prefers-color-scheme:\s*light\)\s*and\s*\(scripting:\s*none\)/;

/** Body of the first `{ ... }` block (one nesting level) after `from` in `css`. */
function blockAfter(css, from) {
  const open = css.indexOf("{", from);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error("unbalanced block");
}

test("custom.css copies no light-theme value by hand into the no-JS block", () => {
  const media = customCss.search(NO_JS_MEDIA);
  assert.ok(media >= 0, "custom.css lost its no-JS light theme block");
  const block = blockAfter(customCss, media);
  assert.ok(block.includes(MARKER), "the no-JS block must hold only the marker");
  assert.doesNotMatch(block.replace(MARKER, ""), /--[\w-]+\s*:/, "hand-written declaration");
});

test("the expanded no-JS block holds every light declaration of tokens.css and custom.css", () => {
  const expanded = expandNoJsLightTheme(customCss, tokensCss);
  const block = blockAfter(expanded, expanded.search(NO_JS_MEDIA));
  const inBlock = new Set(ruleDeclarations(`x {${blockAfter(block, 0)}}`, "x"));
  const expected = [
    ...ruleDeclarations(tokensCss, LIGHT_SELECTOR),
    ...ruleDeclarations(customCss, LIGHT_SELECTOR),
  ];
  assert.ok(expected.some((d) => d.startsWith("--mx-bg:")));
  assert.ok(expected.some((d) => d.startsWith("--sl-color-black:")));
  for (const declaration of expected) assert.ok(inBlock.has(declaration), declaration);
  assert.equal(inBlock.size, new Set(expected).size);
});

test("tokens.css's system-preference light theme equals its light rule", () => {
  // tokens.css is embedded verbatim in the worker, so its own no-JS copy stays hand-written.
  const media = tokensCss.search(/@media\s*\(prefers-color-scheme:\s*light\)\s*\{/);
  assert.ok(media >= 0, "tokens.css lost its prefers-color-scheme: light block");
  const copy = ruleDeclarations(blockAfter(tokensCss, media), ":root:not([data-theme])");
  assert.deepEqual(copy, ruleDeclarations(tokensCss, LIGHT_SELECTOR));
});

test("a changed light token reaches the no-JS block", () => {
  const changed = tokensCss.replace(
    /(:root\[data-theme="light"\]\s*\{[^}]*--mx-bg:)[^;]+/,
    "$1 #123456",
  );
  assert.notEqual(changed, tokensCss);
  assert.match(expandNoJsLightTheme(customCss, changed), /--mx-bg: #123456;/);
});

test("expansion fails loudly when a source rule or the marker is missing", () => {
  assert.throws(() => expandNoJsLightTheme(customCss, ":root { --a: 1; }"), /tokens\.css/);
  assert.throws(() => expandNoJsLightTheme(customCss.replace(MARKER, ""), tokensCss), /marker/);
});

test("the built docs CSS carries the expanded no-JS light theme", async () => {
  const html = await readDist("getting-started/index.html");
  const hrefs = [...html.matchAll(/<link rel="stylesheet" href="\/(_astro\/[^"]+\.css)"/g)];
  const css = (await Promise.all(hrefs.map(([, href]) => readDist(href)))).join("\n");
  const media = css.search(NO_JS_MEDIA);
  assert.ok(media >= 0, "built CSS misses the no-JS block");
  const block = blockAfter(css, media);
  assert.ok(!block.includes("mx:no-js-light-theme"), "the marker was not expanded");
  // The minifier may rewrite values, so compare property names with the built light rules.
  const names = (body) =>
    new Set([...body.matchAll(/(--[\w-]+|color-scheme)\s*:/g)].map((m) => m[1]));
  const built = names(block);
  for (const declaration of [
    ...ruleDeclarations(tokensCss, LIGHT_SELECTOR),
    ...ruleDeclarations(customCss, LIGHT_SELECTOR),
  ]) {
    const name = declaration.slice(0, declaration.indexOf(":")).trim();
    assert.ok(built.has(name), `built no-JS block misses ${name}`);
  }
});
