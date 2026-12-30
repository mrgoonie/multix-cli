/**
 * `multix prompt verify`: the round-trip check of an image recipe. Generate an
 * image from its prompt, then have a vision model score how close its style
 * came to a reference image, or to the recipe's own style fields (the original
 * media of a recipe is not stored). Two billable Gemini requests.
 */

import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { run } from "../../agent/run-state.js";
import { ProviderError, ValidationError } from "../../core/errors.js";
import { createLogger } from "../../core/logger.js";
import { getOutputDir } from "../../core/output-dir.js";
import { outputStamp } from "../../core/output-name.js";
import { EXTRACT_MODEL_DEFAULT } from "../../prompts/limits.js";
import { parseRecipe } from "../../prompts/normalize.js";
import { renderPrompt } from "../../prompts/render.js";
import { kindFromPath } from "../../prompts/sources/anymd-markdown.js";
import type { PromptRecipe } from "../../prompts/types.js";
import { hasImageStyle, judgeImage } from "../../prompts/verify.js";
import { type ContentPart, extractImages, generateContent } from "../../providers/gemini/client.js";
import { resolveImageOptions } from "../../providers/gemini/commands/image-shared.js";
import { requireGeminiKeys, withGeminiKey } from "../../providers/gemini/key-pool.js";
import { inlinePart } from "../../providers/gemini/local-files.js";
import { IMAGE_MODEL_DEFAULT } from "../../providers/gemini/model-catalog.js";
import { URL_OPTION } from "../library/library-client.js";
import { type BackendOptions, openLibrary } from "./library-backend.js";
import { DEFAULT_PROMPT_DIR } from "./local-library.js";
import { resolveInput } from "./resolve-input.js";

/** The reference goes inline next to the generated image, so it stays small. */
const REFERENCE_MAX_BYTES = 10 * 1024 * 1024;

interface VerifyCliOptions extends BackendOptions {
  reference?: string;
  var?: string[];
  model: string;
  judgeModel: string;
  aspectRatio: string;
  verbose?: boolean;
}

/** A recipe or library entry file, else an entry id. */
async function loadRecipe(input: string, opts: BackendOptions): Promise<PromptRecipe> {
  if (!input.endsWith(".json") && !fs.statSync(input, { throwIfNoEntry: false })?.isFile()) {
    return (await openLibrary(opts, "library:read").get(input)).recipe;
  }
  let raw: { recipe?: unknown } | null;
  try {
    raw = JSON.parse(fs.readFileSync(input, "utf8")) as { recipe?: unknown } | null;
  } catch {
    throw new ValidationError(`Cannot read JSON from ${input}`);
  }
  return parseRecipe(raw?.recipe ?? raw);
}

function variables(pairs: string[] = []): Record<string, string> {
  return Object.fromEntries(
    pairs.map((pair) => {
      const at = pair.indexOf("=");
      if (at < 1) throw new ValidationError(`--var must be name=value, got "${pair}"`);
      return [pair.slice(0, at), pair.slice(at + 1)];
    }),
  );
}

async function referencePart(input: string): Promise<ContentPart> {
  const notAnImage = () =>
    new ValidationError("--reference must be an image file or a direct https image link");
  // A page would be read through a paid service that the cost check does not price.
  if (
    /^https?:\/\//i.test(input) &&
    !(URL.canParse(input) && kindFromPath(new URL(input).pathname) === "image")
  ) {
    throw notAnImage();
  }
  const media = (await resolveInput(input)).media[0];
  if (media?.kind !== "image") throw notAnImage();
  const size = media.path ? fs.statSync(media.path).size : (media.bytes?.byteLength ?? 0);
  if (size > REFERENCE_MAX_BYTES) {
    throw new ValidationError("The reference image must be at most 10 MB");
  }
  if (media.path) return inlinePart(media.path, media.mime);
  if (!media.bytes) throw notAnImage();
  return {
    inlineData: {
      mimeType: media.mime ?? "image/jpeg",
      data: Buffer.from(media.bytes).toString("base64"),
    },
  };
}

async function verify(input: string, opts: VerifyCliOptions): Promise<void> {
  const logger = createLogger({ verbose: opts.verbose ?? false, stderr: true });
  if (!/^gemini-[a-z0-9.-]+$/.test(opts.judgeModel)) {
    throw new ValidationError("--judge-model must be a Gemini model id");
  }
  const image = resolveImageOptions({ model: opts.model, aspectRatio: opts.aspectRatio });
  if (!/^gemini-[a-z0-9.-]+$/.test(image.model)) {
    throw new ValidationError("--model must be a Gemini image model id");
  }
  const vars = variables(opts.var);
  const recipe = await loadRecipe(input, opts);
  if (recipe.modality !== "image") {
    throw new ValidationError(
      `prompt verify checks image recipes only; this one is ${recipe.modality}`,
    );
  }
  const rendered = renderPrompt(recipe, { target: image.model, vars });
  if (rendered.missing.length > 0) {
    throw new ValidationError(`No value for ${rendered.missing.join(", ")}; pass --var name=value`);
  }
  if (!opts.reference && !hasImageStyle(recipe)) {
    throw new ValidationError("The recipe describes no style to compare with; pass --reference");
  }
  const prompt = rendered.negative
    ? `${rendered.prompt}\n\nAvoid: ${rendered.negative}`
    : rendered.prompt;
  requireGeminiKeys();
  // Read before generating: a bad reference must not cost an image.
  const reference = opts.reference ? await referencePart(opts.reference) : undefined;

  const response = await withGeminiKey(
    (apiKey) =>
      generateContent(
        {
          model: image.model,
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: image.generationConfig,
        },
        { apiKey, logger, timeoutMs: image.timeoutMs },
      ),
    { logger },
  );
  const generated = extractImages(response)[0];
  if (!generated) {
    throw new ProviderError(`${image.model} returned no image for this prompt`, "gemini");
  }
  // Saved before the second request: a failed judgement must not lose a paid image.
  const ext = generated.mimeType.includes("png") ? "png" : "jpg";
  const file = path.join(getOutputDir(), `prompt_verify_${outputStamp()}.${ext}`);
  fs.writeFileSync(file, Buffer.from(generated.data, "base64"));
  logger.success(`Saved: ${file}`);

  const result = await withGeminiKey(
    (apiKey) =>
      judgeImage({
        apiKey,
        model: opts.judgeModel,
        recipe,
        prompt,
        generated: { inlineData: generated },
        ...(reference ? { reference } : {}),
      }),
    { logger },
  );
  // A hosted job keeps only the start of stdout, so the long texts come last.
  const { suggested_prompt, ...scores } = result;
  const report = {
    ...scores,
    compared_with: reference ? "reference" : "recipe-style",
    target: rendered.target,
    image: file,
    models: { image: image.model, judge: opts.judgeModel },
    prompt,
    suggested_prompt,
  };
  if (run.json) {
    console.log(JSON.stringify(report));
    return;
  }
  console.log(`Style score: ${report.overall}/100 (against ${report.compared_with})`);
  for (const a of report.aspects) console.log(`  ${a.aspect.padEnd(12)}${a.score}`);
  if (report.differences.length > 0) {
    console.log("\nDifferences:");
    for (const difference of report.differences) console.log(`  - ${difference}`);
  }
  if (report.suggested_prompt) console.log(`\nSuggested prompt:\n${report.suggested_prompt}`);
}

export function registerPromptVerify(prompt: Command): void {
  prompt
    .command("verify")
    .description("Generate from an image recipe and score how close the style came")
    .argument("<recipe>", "Entry id, or a recipe JSON file")
    .option("--reference <source>", "Image file or direct https image link to compare with")
    .option(
      "--var <name=value>",
      "Value of a variable (repeatable)",
      (value, all: string[] = []) => [...all, value],
    )
    .option("--model <id>", "Gemini image model", IMAGE_MODEL_DEFAULT)
    .option("--judge-model <id>", "Gemini model that compares", EXTRACT_MODEL_DEFAULT)
    .option("--aspect-ratio <ratio>", "Aspect ratio of the generated image", "1:1")
    .option("--dir <dir>", "Library directory", DEFAULT_PROMPT_DIR)
    .option("--remote", "Use your library on the multix server instead of the directory")
    .option(...URL_OPTION)
    .option("-v, --verbose", "Verbose logging")
    .action(verify);
}
