/**
 * The WaveSpeedAI client and model list must stay reusable by the Cloudflare
 * Worker: they may not reach node:* builtins, dotenv or `process.` through
 * their imports. Key and base-URL resolution belongs to the command layer.
 */

import { describe, expect, it } from "vitest";
import { findNodeOnlyUses, formatNodeOnlyUses } from "../../../helpers/import-graph.js";

describe("WaveSpeedAI runtime-neutral modules", () => {
  it.each([
    "src/providers/wavespeed/client.ts",
    "src/providers/wavespeed/models.ts",
    "src/providers/fal/three-d-models.ts",
  ])("%s reaches no Node built-ins, dotenv or process through its imports", (file) => {
    expect(formatNodeOnlyUses(findNodeOnlyUses(file))).toEqual([]);
  });
});
