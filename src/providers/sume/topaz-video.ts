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
const fields: Record<string, SumeRequestField> = {
  video_url: { required: true, media: "video" },
  duration: { required: true, type: "integer" },
  resolution: { default: "4K" },
  "upscale.factor": { type: "number", min: 1, max: 4 },
  "upscale.fps": { type: "integer", min: 16, max: 60 },
  "upscale.model": {
    type: "string",
    options: [
      "Proteus",
      "Artemis HQ",
      "Artemis MQ",
      "Artemis LQ",
      "Nyx",
      "Nyx Fast",
      "Nyx XL",
      "Nyx HF",
      "Gaia HQ",
      "Gaia CG",
    ],
  },
};

/** Keep the cached catalog intact and respect explicit provider restrictions. */
export function withTopazFields(model: SumeModel): SumeModel {
  if (!isTopazVideo(model)) return model;
  return { ...model, request_fields: { ...fields, ...model.request_fields } };
}
