/**
 * An account's model presets on this server: one JSON record in ACCOUNTS_KV
 * under `presets:<userId>` (src/presets/model-presets.ts owns the shape and
 * the validation). Presets name models only, never keys, so the record is
 * stored as plain JSON.
 *
 * Each change is a read-modify-write of the whole record; KV is eventually
 * consistent, so two writes from different locations within about a minute
 * can lose the earlier one, as with the account's other settings.
 */

import {
  type PresetBook,
  type PresetChoice,
  type PresetInput,
  activePreset,
  deletePreset,
  presetApplies,
  presetChoice,
  readBook,
  savePreset,
  setDefaultPreset,
} from "../../../src/presets/model-presets.js";
import { CatalogIndex, normaliseCommand, optionName } from "../jobs/cli-catalog.js";
import type { RunRequest } from "../jobs/run-argv-builder.js";

const defaultIndex = new CatalogIndex();

export function presetsKey(userId: string): string {
  return `presets:${userId}`;
}

export class PresetStore {
  constructor(
    private readonly kv: KVNamespace,
    readonly userId: string,
  ) {}

  async read(): Promise<PresetBook> {
    return readBook(await this.kv.get(presetsKey(this.userId), { type: "json" }));
  }

  private async write(book: PresetBook): Promise<PresetBook> {
    await this.kv.put(presetsKey(this.userId), JSON.stringify(book));
    return book;
  }

  async save(name: unknown, input: PresetInput) {
    const result = savePreset(await this.read(), name, input);
    await this.write(result.book);
    return result;
  }

  async delete(name: unknown): Promise<PresetBook> {
    return this.write(deletePreset(await this.read(), name));
  }

  async setDefault(name: unknown): Promise<PresetBook> {
    return this.write(setDefaultPreset(await this.read(), name));
  }
}

/**
 * multix_run / POST /jobs: when the command takes --model and the request
 * names none, add the model of the selected (else default) preset. Runs
 * before prepareRun, so the model still passes the server's model caps, the
 * spend guard and the cost pre-flight. Reads the store only when a preset
 * could apply.
 */
export async function withPresetModel(
  request: RunRequest,
  store: PresetStore | undefined,
  selected?: string,
  index: CatalogIndex = defaultIndex,
): Promise<{ request: RunRequest; preset?: PresetChoice }> {
  if (!store) return { request };
  const command = normaliseCommand(request.command);
  const entry = index.find(command);
  const options = new Set(entry?.command.options.map(optionName) ?? []);
  const given = new Set(Object.keys(request.options ?? {}).map((n) => n.replace(/^-+/, "")));
  if (!entry || !options.has("model") || given.has("model") || !presetApplies(command)) {
    // A named preset is still checked, so a typo is reported instead of ignored.
    if (selected && selected !== "none") activePreset(await store.read(), selected);
    return { request };
  }
  const preset = activePreset(await store.read(), selected);
  if (!preset) return { request };
  const provider = request.options?.provider;
  // File options arrive as inputs (URLs); they tell the task as much as options do.
  const inputs = Object.keys(request.inputs ?? {}).map((n) => n.replace(/^-+/, ""));
  const choice = presetChoice(preset, {
    command,
    ...(typeof provider === "string" ? { provider } : {}),
    given: [...given, ...inputs],
  });
  if (!choice) return { request };
  return {
    request: { ...request, options: { ...request.options, ...choice.options } },
    preset: choice,
  };
}

/** The `preset` field a run result reports. */
export function presetSummary(choice: PresetChoice | undefined): Record<string, unknown> {
  return choice
    ? {
        preset: {
          name: choice.preset,
          task: choice.task,
          model: `${choice.provider}:${choice.model}`,
        },
      }
    : {};
}
