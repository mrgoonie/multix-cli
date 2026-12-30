/**
 * What the server stores: the shared check of src/prompts/normalize.ts, which
 * the CLI uses too, plus what only a server needs: a size cap and links without
 * credentials. Every string is data, never instructions.
 */

import { ValidationError } from "../../../src/core/errors.js";
import {
  parseExamples as parseSharedExamples,
  parseRecipe as parseSharedRecipe,
} from "../../../src/prompts/normalize.js";
import type { PromptRecipe } from "../../../src/prompts/types.js";

export const MAX_RECIPE_BYTES = 64 * 1024;
export const MAX_EXAMPLES = 10;

/** Query parameters of signed or credentialed links. */
const SECRET_PARAM_RE =
  /^(?:x-amz-|x-goog-)|^(?:sig|signature|token|access_token|key|api_?key|secret|auth|authorization|credential|expires|policy|password)$/i;

/** A web link with its signed query parameters dropped; no user name or password. */
function publicLink(value: string, name: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ValidationError(`${name} must be a web address`);
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    throw new ValidationError(`${name} must be an http(s) address without credentials`);
  }
  if ([...url.searchParams.keys()].some((key) => SECRET_PARAM_RE.test(key))) url.search = "";
  url.hash = "";
  return url.toString();
}

export function parseRecipe(value: unknown): PromptRecipe {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("recipe must be an object");
  }
  // A recipe written by hand has no source.
  const given = value as Record<string, unknown>;
  const recipe = parseSharedRecipe({ ...given, source: given.source ?? { type: "manual" } });
  if (recipe.source.url) recipe.source.url = publicLink(recipe.source.url, "source.url");
  if (new TextEncoder().encode(JSON.stringify(recipe)).length > MAX_RECIPE_BYTES) {
    throw new ValidationError(`The recipe is larger than ${MAX_RECIPE_BYTES} bytes`);
  }
  return recipe;
}

export function parseExamples(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_EXAMPLES) {
    throw new ValidationError(`examples must be a list of at most ${MAX_EXAMPLES}`);
  }
  return parseSharedExamples(value).map((example) =>
    example.startsWith("multix:") ? example : publicLink(example, "examples"),
  );
}
