/** English strings of the media library tab; plain text, escaped by the page. */

import type { LibraryErrorCode } from "../library/library-errors.js";
import type { AssetSource, MediaKind } from "../library/library-types.js";

export const LIBRARY_EN = {
  title: "Media library",
  lede: "Files your multix commands made and files you added. Select a name to open the file. Files stay in your own bucket.",
  filters: "Filters",
  search: "File name",
  kind: "Type",
  source: "Added by",
  any: "Any",
  kinds: {
    image: "Images",
    video: "Videos",
    audio: "Audio",
    document: "Documents",
    model: "3D models",
    other: "Other",
  } as Record<MediaKind, string>,
  sources: {
    generated: "Generated here",
    synced: "Synced from a computer",
    uploaded: "Uploaded",
  } as Record<AssetSource, string>,
  files: "Files",
  columns: {
    name: "File",
    kind: "Type",
    size: "Size",
    added: "Created (UTC)",
    from: "Made by",
  },
  disconnected: "in another bucket; connect it again to open this file",
  missing: "deleted from the bucket",
  empty: "No files yet. Files appear here by themselves after your first job, or add one below.",
  noMatch: "No files match these filters.",
  pending: (jobs: string) => `Files of ${jobs} recent job(s) are still being added.`,
  noStorage: "Connect a bucket in Settings first: your files are stored there.",
  add: "Add a file",
  addHelp: (max: string) =>
    `Up to ${max} here. For larger files or many at once, use the multix library command.`,
  choose: "File",
  upload: "Add to library",
  problems: {
    bad_request: "That did not work. Check the file or the filters and try again.",
    not_found: "This file is not in your library.",
    storage_not_configured: "Connect a bucket in Settings first: your files are stored there.",
    storage_disconnected:
      "This file is in a bucket that is no longer connected. Connect it again in Settings.",
    file_missing: "The bucket no longer has this file.",
    upload_too_large: "This file is too large to add here. Nothing was stored.",
    upload_incomplete: "The file did not arrive completely. Try again.",
    content_mismatch: "The file did not arrive intact, so it was not added. Try again.",
    upload_expired: "This upload took too long. Try again.",
    busy: "Too many uploads are under way. Wait a moment and try again.",
    storage_error: "Your bucket did not answer. Try again, or check it in Settings.",
    unavailable: "The media library is turned off on this server.",
  } as Record<LibraryErrorCode, string>,
};

export type LibraryMessages = typeof LIBRARY_EN;
