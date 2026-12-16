/**
 * Fills the docs' no-JS light theme from the light rules it must match, so no
 * colour is copied by hand.
 *
 * Starlight renders html[data-theme="dark"] on the server and resolves the
 * real theme with an inline script. Without scripting the system preference
 * decides, through the `@media (prefers-color-scheme: light) and (scripting:
 * none)` block in src/styles/custom.css. That block holds only a marker; at
 * build time (a Vite `pre` transform) the marker becomes the declarations of
 * `:root[data-theme="light"]` in tokens.css, then those of the same rule in
 * custom.css (the Starlight ramp). Editing either light rule changes the no-JS
 * theme with it.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LIGHT_SELECTOR = ':root[data-theme="light"]';
export const MARKER = "/* mx:no-js-light-theme */";

const tokensPath = fileURLToPath(new URL("../src/styles/tokens.css", import.meta.url));
const customCssId = /[\\/]src[\\/]styles[\\/]custom\.css(\?.*)?$/;

/** The declarations of the top-level rule whose selector is exactly `selector`. */
export function ruleDeclarations(css, selector, source = "stylesheet") {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, (c) => " ".repeat(c.length));
  let depth = 0;
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (ch === "{") {
      if (depth === 0) {
        const start = Math.max(stripped.lastIndexOf("}", i), stripped.lastIndexOf(";", i)) + 1;
        if (stripped.slice(start, i).trim() === selector) {
          const end = stripped.indexOf("}", i);
          if (end < 0) break;
          return stripped
            .slice(i + 1, end)
            .split(";")
            .map((d) => d.replace(/\s+/g, " ").trim())
            .filter(Boolean);
        }
      }
      depth++;
    } else if (ch === "}") depth--;
  }
  throw new Error(`${source}: no top-level rule ${selector}`);
}

/** Replace the marker in custom.css with the light declarations of both files. */
export function expandNoJsLightTheme(customCss, tokensCss) {
  const at = customCss.indexOf(MARKER);
  if (at < 0 || customCss.indexOf(MARKER, at + 1) >= 0) {
    throw new Error(`custom.css must hold the ${MARKER} marker exactly once`);
  }
  const lineStart = customCss.lastIndexOf("\n", at) + 1;
  const indent = customCss.slice(lineStart, at);
  const declarations = [
    ...ruleDeclarations(tokensCss, LIGHT_SELECTOR, "tokens.css"),
    ...ruleDeclarations(customCss, LIGHT_SELECTOR, "custom.css"),
  ];
  const body = declarations.map((d) => `${d};`).join(`\n${indent}`);
  return customCss.slice(0, at) + body + customCss.slice(at + MARKER.length);
}

/** Vite plugin: expands the marker whenever custom.css is loaded. */
export function noJsLightTheme() {
  return {
    name: "multix-no-js-light-theme",
    enforce: "pre",
    transform(code, id) {
      if (!customCssId.test(id)) return null;
      this.addWatchFile?.(tokensPath);
      return { code: expandNoJsLightTheme(code, readFileSync(tokensPath, "utf8")), map: null };
    },
  };
}
