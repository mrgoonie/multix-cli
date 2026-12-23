import type { SumeModel, SumeRequestField } from "./types.js";

export function isTopazVideo(model: SumeModel): boolean {
  return (
    model.kind === "video" &&
    model.id === "topaz-video" &&
    model.capabilities.video_tool === "upscale"
  );
}

// Sume's router OpenAPI schema and Topaz catalog constraints define these
// controls even when the public request_fields row lists only prompt.omit.
// The schema names profiles the catalog does not offer: Sume quoted Gaia CG and
// then refused the job, so `upscale.model` follows the row's constraints.
const fields: Record<string, SumeRequestField> = {
  video_url: { required: true, media: "video" },
  duration: { required: true, type: "integer" },
  resolution: { default: "4K" },
  "upscale.factor": { type: "number", min: 1, max: 4 },
  "upscale.fps": { type: "integer", min: 16, max: 60 },
};

const DEFAULT_PROFILES = ["Proteus"];

/** Profiles from a constraints line such as "upscale.model one of Proteus, Nyx (default Proteus)". */
function profiles(model: SumeModel): string[] {
  for (const line of model.constraints) {
    const listed = /\bupscale\.model one of ([^(;]+)/.exec(line)?.[1];
    const names = (listed ?? "")
      .split(/,|\bor\b/)
      .map((name) => name.trim())
      .filter(Boolean);
    if (names.length > 0) return names;
  }
  return DEFAULT_PROFILES;
}

/** Keep the cached catalog intact and respect explicit provider restrictions. */
export function withTopazFields(model: SumeModel): SumeModel {
  if (!isTopazVideo(model)) return model;
  const upscaleModel: SumeRequestField = { type: "string", options: profiles(model) };
  return {
    ...model,
    request_fields: { ...fields, "upscale.model": upscaleModel, ...model.request_fields },
  };
}
