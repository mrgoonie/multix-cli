/** Send an analyzed video and its analysis to the media library. */

import path from "node:path";
import { ValidationError } from "../core/errors.js";
import { MAX_UPLOAD_BYTES, describeFile, uploadLocalFile } from "../media-library/file-upload.js";
import type { RemoteLibrary } from "../media-library/remote-library.js";
import type { Analysis } from "./analysis-document.js";

export function assertUploadable(video: string, bytes: number): void {
  if (bytes > MAX_UPLOAD_BYTES) {
    throw new ValidationError(
      `${video} is over the ${MAX_UPLOAD_BYTES / 1024 / 1024} MB the library takes`,
    );
  }
}

/** The video is sent once: the same bytes are not stored twice. Answers its pinned reference. */
export async function saveToLibrary(
  library: RemoteLibrary,
  video: string,
  analysis: Analysis,
  project?: string,
): Promise<string> {
  const file = { ...(await describeFile(video)), path: video, name: path.basename(video) };
  const { provider, model } = analysis.generation;
  const { asset } = await uploadLocalFile(library, file, {
    source: "uploaded",
    project,
    provider: provider ?? undefined,
    model: model ?? undefined,
  });
  await library.analyses.save(asset.id, analysis, String(asset.version));
  return `${asset.ref.replace(/@\d+$/, "")}@${asset.version}`;
}
