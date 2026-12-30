/**
 * `multix prompt`: turn media and links into reusable style prompts, and keep
 * them in a local library.
 */

import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { run } from "../../agent/run-state.js";
import { findModelCapability } from "../../capabilities/model-registry.js";
import { ValidationError } from "../../core/errors.js";
import { createLogger } from "../../core/logger.js";
import { EXTRACT_MODEL_DEFAULT, extractRecipe, mediaPart } from "../../prompts/extract.js";
import { DEFAULT_PAGE } from "../../prompts/filter.js";
import {
  cleanText,
  isKind,
  isModality,
  newEntry,
  parseExamples,
  parseRecipe,
  variablesFor,
} from "../../prompts/normalize.js";
import { renderPrompt } from "../../prompts/render.js";
import {
  PROMPT_FORMAT,
  PROMPT_KINDS,
  PROMPT_MODALITIES,
  type PromptEntry,
  type PromptFilter,
  type PromptRecipe,
  type SourceMedia,
} from "../../prompts/types.js";
import { requireGeminiKeys, withGeminiKey } from "../../providers/gemini/key-pool.js";
import {
  inlinePart,
  shouldUseFileApi,
  uploadLocalFile,
} from "../../providers/gemini/local-files.js";
import { URL_OPTION } from "../library/library-client.js";
import { type BackendOptions, connectPrompts, openLibrary } from "./library-backend.js";
import { DEFAULT_PROMPT_DIR, entryMarkdown } from "./local-library.js";
import { resolveInput } from "./resolve-input.js";
import { registerPromptVerify } from "./verify.js";

const DIR_OPTION = ["--dir <dir>", "Library directory", DEFAULT_PROMPT_DIR] as const;
const collect = (value: string, all: string[] = []): string[] => [...all, value];

function withLibrary(command: Command): Command {
  return command
    .option(...DIR_OPTION)
    .option("--remote", "Use your library on the multix server instead of the directory")
    .option(...URL_OPTION);
}

/** One JSON value under --json, readable lines otherwise. */
function print(value: unknown, lines: string[]): void {
  if (run.json) console.log(JSON.stringify(value));
  else for (const line of lines) console.log(line);
}

/** A server library takes whole ids only; a local one takes a unique prefix. */
const line = (e: PromptEntry, wholeId: boolean): string =>
  `${wholeId ? e.id : e.id.slice(0, 12)}  ${e.recipe.modality.padEnd(6)}  ${e.recipe.kind.padEnd(13)}  ${e.recipe.title}`;

function checkTargets(targets: string[] = []): string[] {
  for (const target of targets) {
    if (target !== "generic" && !findModelCapability(target)) {
      throw new ValidationError(
        `Unknown target "${target}"; use a model id listed by \`multix models\``,
      );
    }
  }
  return targets;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new ValidationError(`Cannot read JSON from ${file}`);
  }
}

/** A recipe file, or the entry file of a library. */
function recipeFrom(file: string): PromptRecipe {
  const raw = readJson(file) as { recipe?: unknown } | null;
  return parseRecipe(raw?.recipe ?? raw);
}

interface ExtractCliOptions {
  model: string;
  target?: string[];
  language: string;
  save?: boolean;
  dir: string;
  remote?: boolean;
  url?: string;
  output?: string;
  verbose?: boolean;
}

async function extract(input: string, opts: ExtractCliOptions): Promise<void> {
  const logger = createLogger({ verbose: opts.verbose ?? false, stderr: true });
  if (!/^gemini-[a-z0-9.-]+$/.test(opts.model)) {
    throw new ValidationError("--model must be a Gemini model id");
  }
  const targets = checkTargets(opts.target);
  // Before anything is downloaded or read through a paid service.
  requireGeminiKeys();
  // A missing server key must not surface after the paid request.
  const library = opts.save ? openLibrary(opts, "library:write") : undefined;
  const source = await resolveInput(input);
  for (const warning of source.warnings) logger.warn(warning);
  // One key for upload and request: an uploaded file only exists for that key.
  const { recipe } = await withGeminiKey(
    (apiKey) =>
      extractRecipe({
        source,
        apiKey,
        model: opts.model,
        targets,
        language: opts.language,
        toPart: async (media: SourceMedia, key: string) => {
          if (!media.path) return mediaPart(media, key);
          if (!shouldUseFileApi(media.path)) return inlinePart(media.path, media.mime);
          const ref = await uploadLocalFile(media.path, {
            apiKey: key,
            logger,
            mimeType: media.mime,
          });
          return { fileData: { mimeType: ref.mimeType, fileUri: ref.uri } };
        },
      }),
    { logger },
  );
  const json = JSON.stringify(recipe, null, run.json ? undefined : 2);
  if (opts.output) {
    fs.mkdirSync(path.dirname(path.resolve(opts.output)), { recursive: true });
    fs.writeFileSync(opts.output, `${JSON.stringify(recipe, null, 2)}\n`);
    logger.success(`Recipe written to ${opts.output}`);
  }
  // Exactly the recipe on stdout, so it can be piped, parsed and saved as it is.
  // Printed before saving: a failed save must not lose a recipe that was paid for.
  console.log(json);
  if (library) {
    const { entry, at } = await library.add(newEntry(recipe));
    logger.success(`Saved as ${entry.id} in ${at}`);
  }
}

interface FilterCliOptions extends BackendOptions {
  kind?: string;
  modality?: string;
  style?: string;
  useCase?: string;
  technique?: string;
  mood?: string;
  model?: string;
  tag?: string;
  platform?: string;
  limit: string;
  offset: string;
}

function whole(value: string, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new ValidationError(`--${name} must be 0 or more`);
  return n;
}

function filterOf(opts: FilterCliOptions, q?: string): PromptFilter {
  if (opts.kind && !isKind(opts.kind)) {
    throw new ValidationError(`--kind must be one of ${PROMPT_KINDS.join(", ")}`);
  }
  if (opts.modality && !isModality(opts.modality)) {
    throw new ValidationError(`--modality must be one of ${PROMPT_MODALITIES.join(", ")}`);
  }
  return {
    ...(q ? { q } : {}),
    ...(opts.kind ? { kind: opts.kind as PromptFilter["kind"] } : {}),
    ...(opts.modality ? { modality: opts.modality as PromptFilter["modality"] } : {}),
    style: opts.style,
    use_case: opts.useCase,
    technique: opts.technique,
    mood: opts.mood,
    model: opts.model,
    tag: opts.tag,
    platform: opts.platform,
    limit: whole(opts.limit, "limit"),
    offset: whole(opts.offset, "offset"),
  };
}

async function show(opts: FilterCliOptions, q?: string): Promise<void> {
  const logger = createLogger({ verbose: false, stderr: true });
  const library = openLibrary(opts, "library:read", (name) =>
    logger.warn(`Skipped ${name}: not a prompt library entry`),
  );
  const result = await library.list(filterOf(opts, q));
  print(result, [
    ...result.entries.map((e) => line(e, Boolean(opts.remote || opts.url))),
    `${result.entries.length} of ${result.total} in ${library.where}`,
  ]);
}

async function showByMeaning(opts: FilterCliOptions, q: string): Promise<void> {
  if (!(opts.remote || opts.url)) throw new ValidationError("--meaning needs --remote");
  const { offset, ...filter } = filterOf(opts, q);
  if (offset) throw new ValidationError("--meaning takes no --offset");
  const server = connectPrompts(opts.url, "library:ai + library:read");
  const answer = await server.searchByMeaning(filter);
  const { fallback, results } = answer;
  print(answer, [
    ...(fallback
      ? [
          `Searched by words, not by meaning: ${fallback.reason.replaceAll("_", " ")}${fallback.detail ? ` (${fallback.detail})` : ""}.`,
        ]
      : []),
    ...results.map(
      ({ entry, score }) =>
        `${line(entry, true)}${score === null ? "" : `  (closeness ${score.toFixed(2)})`}`,
    ),
    `${results.length} found in ${server.url}`,
    ...(!fallback && answer.not_compared
      ? [
          `${answer.not_compared} could not be compared: multix library ai preview --work embed --prompts`,
        ]
      : []),
  ]);
}

function withFilters(command: Command): Command {
  return withLibrary(command)
    .option("--kind <kind>", PROMPT_KINDS.join("|"))
    .option("--modality <modality>", PROMPT_MODALITIES.join("|"))
    .option("--style <facet>", "Style facet")
    .option("--use-case <facet>", "Use case facet")
    .option("--technique <facet>", "Technique facet")
    .option("--mood <facet>", "Mood facet")
    .option("--model <id>", "Model the prompts are meant for")
    .option("--tag <tag>", "Tag")
    .option("--platform <name>", "Source platform")
    .option("--limit <n>", "Most entries to list (at most 100 with --remote)", String(DEFAULT_PAGE))
    .option("--offset <n>", "Entries to skip", "0");
}

interface WriteCliOptions extends BackendOptions {
  job?: string;
  title?: string;
  summary?: string;
  prompt?: string;
  negative?: string;
  kind?: string;
  modality?: string;
  tag?: string[];
  style?: string[];
  useCase?: string[];
  technique?: string[];
  mood?: string[];
  example?: string[];
}

/** The recipe with the given options put over it, validated as a whole. */
function edited(recipe: PromptRecipe, opts: WriteCliOptions): PromptRecipe {
  const prompts = recipe.prompts.map((p) =>
    p.target === "generic"
      ? {
          ...p,
          prompt: opts.prompt ?? p.prompt,
          ...(opts.negative === undefined ? {} : { negative: opts.negative }),
        }
      : p,
  );
  return parseRecipe({
    ...recipe,
    title: opts.title ?? recipe.title,
    summary: opts.summary ?? recipe.summary,
    kind: opts.kind ?? recipe.kind,
    modality: opts.modality ?? recipe.modality,
    prompts,
    variables: variablesFor(prompts, recipe.variables),
    tags: opts.tag ?? recipe.tags,
    facets: {
      styles: opts.style ?? recipe.facets.styles,
      use_cases: opts.useCase ?? recipe.facets.use_cases,
      techniques: opts.technique ?? recipe.facets.techniques,
      moods: opts.mood ?? recipe.facets.moods,
    },
  });
}

function withFields(command: Command): Command {
  return withLibrary(command)
    .option("--title <text>", "Title")
    .option("--summary <text>", "Summary")
    .option("--prompt <text>", "Generic prompt; {name} marks a variable")
    .option("--negative <text>", "Negative prompt")
    .option("--kind <kind>", PROMPT_KINDS.join("|"))
    .option("--modality <modality>", PROMPT_MODALITIES.join("|"))
    .option("--tag <tag>", "Tag (repeatable; replaces the list)", collect)
    .option("--style <facet>", "Style facet (repeatable)", collect)
    .option("--use-case <facet>", "Use case facet (repeatable)", collect)
    .option("--technique <facet>", "Technique facet (repeatable)", collect)
    .option("--mood <facet>", "Mood facet (repeatable)", collect)
    .option("--example <ref>", "Example: multix://media/... or https link (repeatable)", collect);
}

export function registerPromptCommands(program: Command): void {
  const prompt = program
    .command("prompt")
    .description("Extract style prompts from media and links, and keep a prompt library");

  prompt
    .command("extract")
    .description("Analyze a file or URL with Gemini into a recipe that re-creates its style")
    .argument("<source>", "Image, video or audio file, or a media, YouTube, social or web URL")
    .option(
      "--model <id>",
      "Gemini model; gemini-3.5-flash-lite is the cheaper one",
      EXTRACT_MODEL_DEFAULT,
    )
    .option("--target <model>", "Also write a prompt for this model (repeatable)", collect)
    .option("--language <code>", "Language of the descriptions", "en")
    .option("--save", "Save the recipe in the library")
    .option(...DIR_OPTION)
    .option("--remote", "With --save, save to your library on the multix server")
    .option(...URL_OPTION)
    .option("--output <path>", "Also write the recipe JSON to a file")
    .option("-v, --verbose", "Verbose logging")
    .action(extract);

  withFilters(prompt.command("list").description("List the library")).action(
    (opts: FilterCliOptions) => show(opts),
  );

  withFilters(
    prompt
      .command("search")
      .description("Search the library by words, or by meaning on the server")
      .argument("<query...>", "Words that must all appear; with --meaning, any text")
      .option(
        "--meaning",
        "With --remote: find by meaning; sends the text to your AI provider and needs the library:ai and library:read scopes",
      ),
  ).action((query: string[], opts: FilterCliOptions & { meaning?: boolean }) =>
    opts.meaning ? showByMeaning(opts, query.join(" ")) : show(opts, query.join(" ")),
  );

  withLibrary(
    prompt
      .command("show")
      .description("Show one entry")
      .argument("<id>", "Entry id; locally a unique prefix of it is enough"),
  ).action(async (id: string, opts: BackendOptions) => {
    const entry = await openLibrary(opts, "library:read").get(id);
    print(entry, [entryMarkdown(entry)]);
  });

  withFields(
    prompt
      .command("save")
      .description("Save a recipe file, or a prompt written by hand")
      .argument("[file]", "Recipe JSON, as `prompt extract` prints it")
      .option("--job <id>", "With --remote, save what a finished server extraction printed"),
  ).action(async (file: string | undefined, opts: WriteCliOptions) => {
    if (opts.job) {
      if (file || !(opts.remote || opts.url)) {
        throw new ValidationError("--job needs --remote and no recipe file");
      }
      const server = connectPrompts(opts.url, "library:write");
      const stored = await server.saveJob(opts.job, opts.example);
      print(stored, [`Saved ${stored.id} to ${server.url}`]);
      return;
    }
    let recipe: PromptRecipe;
    if (file) recipe = edited(recipeFrom(file), opts);
    else {
      if (!opts.title || !opts.prompt) {
        throw new ValidationError("Give a recipe file, or --title and --prompt");
      }
      const blank: PromptRecipe = {
        format: PROMPT_FORMAT,
        title: cleanText(opts.title, 160),
        summary: "",
        kind: "prompt",
        modality: "image",
        style: {},
        variables: [],
        prompts: [{ target: "generic", prompt: opts.prompt }],
        facets: { styles: [], use_cases: [], techniques: [], moods: [] },
        models: [],
        language: "en",
        tags: [],
        source: { type: "manual", fetched_at: new Date().toISOString() },
      };
      recipe = edited(blank, opts);
    }
    const { entry, at } = await openLibrary(opts, "library:write").add(
      newEntry(recipe, opts.example),
    );
    print(entry, [`Saved ${entry.id} to ${at}`]);
  });

  withFields(
    prompt
      .command("edit")
      .description("Change an entry")
      .argument("<id>", "Entry id or a unique prefix of it")
      .option("--from <file>", "Replace the recipe with the one in this file"),
  ).action(async (id: string, opts: WriteCliOptions & { from?: string }) => {
    const library = openLibrary(opts, "library:write");
    const current = await library.get(id);
    const entry: PromptEntry = {
      ...current,
      updated_at: new Date().toISOString(),
      examples: opts.example ? parseExamples(opts.example) : current.examples,
      recipe: edited(opts.from ? recipeFrom(opts.from) : current.recipe, opts),
    };
    const stored = await library.update(entry);
    print(stored, [`Updated ${stored.id}`]);
  });

  withLibrary(
    prompt
      .command("rm")
      .description("Remove an entry")
      .argument("<id>", "Entry id; locally a unique prefix of it is enough"),
  ).action(async (id: string, opts: BackendOptions) => {
    const removed = await openLibrary(opts, "library:write").remove(id);
    print({ removed }, [`Removed ${removed}`]);
  });

  withLibrary(
    prompt
      .command("render")
      .description("Print a prompt with its variables filled in")
      .argument("<id>", "Entry id, or a recipe JSON file")
      .option("--target <model>", "Model the prompt is for; the generic prompt when it has none")
      .option("--var <name=value>", "Value of a variable (repeatable)", collect),
  ).action(async (id: string, opts: BackendOptions & { target?: string; var?: string[] }) => {
    const recipe = id.endsWith(".json")
      ? recipeFrom(id)
      : (await openLibrary(opts, "library:read").get(id)).recipe;
    const vars = Object.fromEntries(
      (opts.var ?? []).map((pair) => {
        const at = pair.indexOf("=");
        if (at < 1) throw new ValidationError(`--var must be name=value, got "${pair}"`);
        return [pair.slice(0, at), pair.slice(at + 1)];
      }),
    );
    const rendered = renderPrompt(recipe, { target: opts.target, vars });
    const logger = createLogger({ verbose: false, stderr: true });
    if (rendered.missing.length > 0) {
      logger.warn(`No value for ${rendered.missing.join(", ")}; pass --var name=value`);
    }
    if (opts.target && rendered.target !== opts.target) {
      logger.warn(`No prompt written for ${opts.target}; this is the generic one`);
    }
    print(rendered, [
      rendered.prompt,
      ...(rendered.negative ? ["", `Negative: ${rendered.negative}`] : []),
    ]);
  });

  registerPromptVerify(prompt);
}
