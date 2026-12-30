/** Local Gemini Decisions inputs. Keep uploads and the decision on the same key. */
import fs from "node:fs";
import path from "node:path";
import { ValidationError } from "../../core/errors.js";
import { FILES_API_MAX_BYTES } from "../../core/limits.js";
import type { DecisionInput, DecisionResolution } from "./decisions.js";
import { INLINE_MAX_BYTES, uploadLocalFile } from "./local-files.js";
import { getMimeType } from "./task-resolver.js";

// The Decisions API uses different names from generateContent for some media.
const MEDIA_TYPES: Record<string, string> = {
  ".m4a": "audio/m4a",
  ".opus": "audio/opus",
  ".weba": "audio/webm",
  ".l16": "audio/l16",
  ".alaw": "audio/alaw",
  ".mulaw": "audio/mulaw",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".mov": "video/mov",
  ".avi": "video/avi",
  ".wmv": "video/wmv",
  ".3gp": "video/3gpp",
};

export function decisionMediaInfo(file: string, resolution: DecisionResolution) {
  const mime = MEDIA_TYPES[path.extname(file).toLowerCase()] ?? getMimeType(file);
  const type = mime === "application/pdf" ? "document" : mime.split("/")[0];
  if (type !== "image" && type !== "video" && type !== "document" && type !== "audio") {
    throw new ValidationError("Expected image, video, audio or PDF files. Use --text for text.");
  }
  return { type, mime_type: mime, ...(type === "audio" ? {} : { resolution }) } as const;
}

/** Preflight every file in a batch before starting the first upload. */
export function validateDecisionFile(file: string): number {
  decisionMediaInfo(file, "medium");
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || !stat.size) {
    throw new ValidationError(`Expected a non-empty local media file: ${path.basename(file)}`);
  }
  if (stat.size > FILES_API_MAX_BYTES) {
    throw new ValidationError(
      `Media exceeds the 2 GB Gemini Files API limit: ${path.basename(file)}`,
    );
  }
  return stat.size;
}

export async function decisionMedia(
  file: string,
  apiKey: string,
  resolution: DecisionResolution,
  inlineBytes = INLINE_MAX_BYTES,
): Promise<DecisionInput> {
  const size = validateDecisionFile(file);
  const info = decisionMediaInfo(file, resolution);
  if (size > inlineBytes) {
    const { uri } = await uploadLocalFile(file, { apiKey, mimeType: info.mime_type });
    return { ...info, uri };
  }
  return { ...info, data: fs.readFileSync(file, "base64") };
}
