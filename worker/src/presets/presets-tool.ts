/**
 * multix_presets: the caller's model presets on this server. A preset maps
 * tasks to `provider:model` refs; multix_run (and POST /api/v1/jobs) use the
 * default preset, or the one its `preset` argument names, when a command
 * takes --model and the run gives none. Same store as /api/v1/model-presets.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  MAX_DESCRIPTION_CHARS,
  MAX_REFS_PER_TASK,
  PRESET_SCHEMA,
  PRESET_TASKS,
  PresetError,
} from "../../../src/presets/model-presets.js";
import type { RunToolFn } from "../jobs/job-tools.js";
import { toolInput } from "../jobs/tool-input-schema.js";
import type { PresetStore } from "./preset-store.js";

const ACTIONS = ["list", "get", "save", "delete", "set_default"] as const;

const refsSchema = z.union([
  z.string().max(256),
  z.array(z.string().max(256)).min(1).max(MAX_REFS_PER_TASK),
]);

function requireName(name: string | undefined, action: string): string {
  if (!name) throw new PresetError(`name is required for action=${action}`);
  return name;
}

export function registerPresetsTool(server: McpServer, store: PresetStore, runTool: RunToolFn) {
  server.registerTool(
    "multix_presets",
    {
      title: "multix model presets",
      description: `Your model presets on this server: per task (${PRESET_TASKS.join(", ")}), the model multix_run uses when a command takes --model and you pass none. Refs are <provider>:<model> with provider = the command group (e.g. fal:fal-ai/flux/dev, gemini:gemini-2.5-flash-image); a command uses the first ref of its own provider for one of its tasks, and speech generate also takes --provider from the ref. An explicit options.model always wins. One preset is the default; multix_run's preset argument picks another, or "none". Actions: list; get (name); save (name, models replaces the preset's whole task map when given, description, default: true to make it the default); delete (name); set_default (name, or null for no default).`,
      inputSchema: toolInput({
        action: z.enum(ACTIONS),
        name: z
          .string()
          .max(64)
          .regex(/^[a-z0-9][a-z0-9_-]*$/)
          .optional()
          .describe("Preset name: lower-case letters, digits, _ and -"),
        models: z
          .record(z.string(), refsSchema)
          .optional()
          .describe('save: {"image": ["fal:fal-ai/flux/dev"], "speech": "openai:gpt-4o-mini-tts"}'),
        description: z.string().max(MAX_DESCRIPTION_CHARS).optional().describe("save"),
        default: z
          .boolean()
          .optional()
          .describe("save: make (true) or stop being (false) the default"),
        default_name: z
          .string()
          .max(64)
          .nullable()
          .optional()
          .describe("set_default: the preset to make the default, or null for none"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool("multix_presets", { action: args.action, preset: args.name }, async () => {
        switch (args.action) {
          case "list":
            return { ...(await store.read()), schema: PRESET_SCHEMA };
          case "get": {
            const name = requireName(args.name, "get");
            const book = await store.read();
            const preset = book.presets.find((p) => p.name === name);
            if (!preset) throw new PresetError(`No preset "${name}"`);
            return { schema: PRESET_SCHEMA, preset, default: book.default === name };
          }
          case "save": {
            const name = requireName(args.name, "save");
            const result = await store.save(name, {
              ...(args.models !== undefined ? { models: args.models } : {}),
              ...(args.description !== undefined ? { description: args.description } : {}),
              ...(args.default !== undefined ? { default: args.default } : {}),
            });
            return {
              schema: PRESET_SCHEMA,
              preset: result.preset,
              created: result.created,
              default: result.book.default ?? null,
            };
          }
          case "delete": {
            const name = requireName(args.name, "delete");
            const book = await store.delete(name);
            return { schema: PRESET_SCHEMA, deleted: name, default: book.default ?? null };
          }
          case "set_default": {
            const target = args.default_name !== undefined ? args.default_name : args.name;
            if (target === undefined) {
              throw new PresetError(
                "default_name (a preset name, or null) is required for action=set_default",
              );
            }
            const book = await store.setDefault(target);
            return { schema: PRESET_SCHEMA, default: book.default ?? null };
          }
        }
      }),
  );
}
