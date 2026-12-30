/** A recipe's prompt for one target with its variables filled in. Runtime-neutral. */

import { ValidationError } from "../core/errors.js";
import { PLACEHOLDER_RE } from "./normalize.js";
import type { PromptRecipe } from "./types.js";

export interface RenderedPrompt {
  /** The entry used: the asked target, or `generic` when the recipe has none for it. */
  target: string;
  prompt: string;
  negative?: string;
  params?: Record<string, string>;
  /** Variables with neither a given value nor a default; their placeholders stay. */
  missing: string[];
}

export function renderPrompt(
  recipe: PromptRecipe,
  options: { target?: string; vars?: Record<string, string> } = {},
): RenderedPrompt {
  const vars = options.vars ?? {};
  const names = new Set(recipe.variables.map((v) => v.name));
  const unknown = Object.keys(vars).filter((name) => !names.has(name));
  if (unknown.length > 0) {
    throw new ValidationError(
      `Unknown variable ${unknown.join(", ")}; this recipe has: ${[...names].join(", ") || "none"}`,
    );
  }
  const chosen =
    recipe.prompts.find((p) => p.target === (options.target ?? "generic")) ??
    recipe.prompts.find((p) => p.target === "generic");
  if (!chosen) throw new ValidationError("The recipe has no generic prompt");
  const values = new Map(
    recipe.variables.map((v) => [
      v.name,
      Object.hasOwn(vars, v.name) ? (vars[v.name] as string) : v.default || undefined,
    ]),
  );
  const missing = new Set<string>();
  const fill = (text: string) =>
    text.replace(PLACEHOLDER_RE, (placeholder, name: string) => {
      const value = values.get(name);
      if (value !== undefined) return value;
      missing.add(name);
      return placeholder;
    });
  const prompt = fill(chosen.prompt);
  const negative = chosen.negative ? fill(chosen.negative) : undefined;
  return {
    target: chosen.target,
    prompt,
    ...(negative ? { negative } : {}),
    ...(chosen.params ? { params: chosen.params } : {}),
    missing: [...missing],
  };
}
