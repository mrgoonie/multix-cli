/**
 * `multix presets` — model presets on this machine (~/.multix/presets.json).
 *
 *   multix presets set fast --model image=fal:fal-ai/flux/schnell --model speech=openai:gpt-4o-mini-tts --default
 *   multix presets list
 *   multix presets show fast
 *   multix presets default quality        # or: multix presets default --none
 *   multix presets resolve gemini generate
 *   multix presets delete fast
 *
 * A command that takes --model and is run without one uses the model the
 * active preset names for its task (MULTIX_PRESET=<name> picks another preset
 * for one command, MULTIX_PRESET=none none). An explicit --model always wins.
 * Presets on a multix server live on that server (MCP multix_presets, REST
 * /api/v1/model-presets).
 */

import type { Command } from "commander";
import { run } from "../../agent/run-state.js";
import { ValidationError } from "../../core/errors.js";
import {
  type ModelPreset,
  NO_PRESET,
  PRESET_SCHEMA,
  PRESET_TASKS,
  type PresetBook,
  activePreset,
  deletePreset,
  presetChoice,
  savePreset,
  setDefaultPreset,
} from "../../presets/model-presets.js";
import {
  PRESET_ENV,
  presetsFile,
  readPresetFile,
  writePresetFile,
} from "../../presets/preset-file.js";

const print = (payload: Record<string, unknown>) =>
  console.log(JSON.stringify({ schema: PRESET_SCHEMA, ...payload }));

function collect(value: string, prev: string[]): string[] {
  return [...prev, value];
}

/** `task=provider:model` flags, grouped by task in the order given. */
export function parseModelFlags(values: readonly string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const value of values) {
    const eq = value.indexOf("=");
    const task = eq > 0 ? value.slice(0, eq).trim() : "";
    const ref = eq > 0 ? value.slice(eq + 1).trim() : "";
    if (!task || !ref) {
      throw new ValidationError(
        `--model ${value}: expected <task>=<provider>:<model>, e.g. image=fal:fal-ai/flux/dev (tasks: ${PRESET_TASKS.join(", ")})`,
      );
    }
    out[task] = [...(out[task] ?? []), ref];
  }
  return out;
}

function describe(preset: ModelPreset, book: PresetBook): string[] {
  const lines = [
    `${preset.name}${book.default === preset.name ? " (default)" : ""}${preset.description ? ` — ${preset.description}` : ""}`,
  ];
  const tasks = Object.entries(preset.models);
  if (tasks.length === 0) lines.push("  (no models yet)");
  for (const [task, refs] of tasks) lines.push(`  ${task.padEnd(15)} ${(refs ?? []).join(", ")}`);
  return lines;
}

function find(book: PresetBook, name: string): ModelPreset {
  const preset = book.presets.find((p) => p.name === name);
  if (!preset) throw new ValidationError(`No preset "${name}". List them: multix presets list`);
  return preset;
}

export function registerPresetsCommand(program: Command): void {
  const presets = program
    .command("presets")
    .description(
      "Model presets: per task, the model a command uses when you give no --model (one preset is the default)",
    );

  presets
    .command("list", { isDefault: true })
    .description("Saved presets, the default marked")
    .action(() => {
      const book = readPresetFile();
      if (run.json) return print({ file: presetsFile() ?? null, ...book });
      if (book.presets.length === 0) {
        console.log(
          "No presets yet: multix presets set <name> --model image=<provider>:<model> --default",
        );
        return;
      }
      for (const preset of book.presets) console.log(describe(preset, book).join("\n"));
      if (process.env[PRESET_ENV])
        console.log(`\n${PRESET_ENV}=${process.env[PRESET_ENV]} is set.`);
    });

  presets
    .command("show <name>")
    .description("One preset's models per task")
    .action((name: string) => {
      const book = readPresetFile();
      const preset = find(book, name);
      if (run.json) return print({ preset, default: book.default === name });
      console.log(describe(preset, book).join("\n"));
    });

  presets
    .command("set <name>")
    .description(
      "Create a preset or change one: --model replaces that task's models, other tasks stay",
    )
    .option(
      "-m, --model <task=provider:model>",
      "Model for a task, e.g. image=fal:fal-ai/flux/dev (repeat a task for fallbacks of other providers)",
      collect,
      [],
    )
    .option("--clear <task>", "Remove a task's models (repeatable)", collect, [])
    .option("-d, --description <text>", "Short description")
    .option("--default", "Make it the default preset")
    .action(
      (
        name: string,
        opts: { model: string[]; clear: string[]; description?: string; default?: boolean },
      ) => {
        const book = readPresetFile();
        const result = savePreset(
          book,
          name,
          {
            ...(opts.model.length > 0 ? { models: parseModelFlags(opts.model) } : {}),
            ...(opts.description !== undefined ? { description: opts.description } : {}),
            ...(opts.default ? { default: true } : {}),
          },
          { merge: true, clear: opts.clear },
        );
        const file = writePresetFile(result.book);
        if (run.json) {
          return print({
            preset: result.preset,
            created: result.created,
            default: result.book.default === name,
            file,
          });
        }
        console.log(`${result.created ? "Created" : "Updated"} preset in ${file}:`);
        console.log(describe(result.preset, result.book).join("\n"));
      },
    );

  presets
    .command("delete <name>")
    .alias("rm")
    .description("Delete a preset (if it was the default, no preset is the default)")
    .action((name: string) => {
      const book = deletePreset(readPresetFile(), name);
      const file = writePresetFile(book);
      if (run.json) return print({ deleted: name, default: book.default ?? null, file });
      console.log(`Deleted preset ${name}.`);
    });

  presets
    .command("default [name]")
    .description("Show the default preset, set it, or clear it with --none")
    .option("--none", "No default preset: commands use their own defaults")
    .action((name: string | undefined, opts: { none?: boolean }) => {
      if (name !== undefined && opts.none) {
        throw new ValidationError("Give a preset name or --none, not both");
      }
      if (name === undefined && !opts.none) {
        const book = readPresetFile();
        if (run.json) return print({ default: book.default ?? null });
        console.log(book.default ?? "No default preset.");
        return;
      }
      const book = setDefaultPreset(readPresetFile(), opts.none ? null : name);
      const file = writePresetFile(book);
      if (run.json) return print({ default: book.default ?? null, file });
      console.log(book.default ? `Default preset: ${book.default}.` : "No default preset.");
    });

  presets
    .command("resolve <command...>")
    .description(
      "Which model a command would get from the active preset, e.g. `multix presets resolve gemini generate`",
    )
    .option("-t, --task <task>", "Task of `generate` (image, video, ...)")
    .option("-p, --provider <name>", "--provider of `generate` or `speech generate`")
    .option("--preset <name>", `Preset to use instead of the default (or ${NO_PRESET})`)
    .action((words: string[], opts: { task?: string; provider?: string; preset?: string }) => {
      const command = words.join(" ").trim().replace(/\s+/g, " ");
      const book = readPresetFile();
      const preset = activePreset(book, opts.preset ?? process.env[PRESET_ENV]);
      const choice = preset
        ? presetChoice(preset, {
            command,
            ...(opts.task ? { task: opts.task } : {}),
            ...(opts.provider ? { provider: opts.provider } : {}),
          })
        : undefined;
      if (run.json) return print({ command, preset: preset?.name ?? null, choice: choice ?? null });
      if (!preset) return console.log("No preset applies: the command uses its own default.");
      if (!choice) {
        return console.log(
          `Preset "${preset.name}" has no model for ${command}; it uses its own default.`,
        );
      }
      const flags = Object.entries(choice.options)
        .map(([k, v]) => `--${k} ${v}`)
        .join(" ");
      console.log(`${command}: ${flags} (preset "${choice.preset}", task ${choice.task})`);
    });
}
