/** Resolve Gemini defaults after the CLI has loaded its environment. */
import { envDefault } from "../../core/env-default.js";
import { MUSIC_MODEL_DEFAULT } from "./lyria.js";
import {
  ANALYSIS_MODEL_DEFAULT,
  IMAGE_MODEL_DEFAULT,
  VIDEO_MODEL_DEFAULT,
} from "./model-catalog.js";
import { TTS_MODEL_DEFAULT } from "./voices.js";

export * from "./model-catalog.js";
export { MUSIC_MODEL_DEFAULT, TTS_MODEL_DEFAULT };

/**
 * Get default model for a given task, with env overrides matching the Python source.
 */
export function getDefaultModel(
  task:
    | "generate"
    | "generate-video"
    | "generate-speech"
    | "generate-music"
    | "analyze"
    | "transcribe"
    | "extract",
): string {
  // A blank name (as in a copied .env.example) falls through to the next one.
  if (task === "generate") {
    return envDefault("IMAGE_GEN_MODEL", envDefault("GEMINI_IMAGE_GEN_MODEL", IMAGE_MODEL_DEFAULT));
  }
  if (task === "generate-video") {
    return envDefault("VIDEO_GEN_MODEL", VIDEO_MODEL_DEFAULT);
  }
  if (task === "generate-speech") {
    return envDefault("GEMINI_TTS_MODEL", envDefault("TTS_MODEL", TTS_MODEL_DEFAULT));
  }
  if (task === "generate-music") {
    return envDefault("GEMINI_MUSIC_MODEL", MUSIC_MODEL_DEFAULT);
  }
  // analyze / transcribe / extract
  return envDefault("MULTIMODAL_MODEL", envDefault("GEMINI_MODEL", ANALYSIS_MODEL_DEFAULT));
}
