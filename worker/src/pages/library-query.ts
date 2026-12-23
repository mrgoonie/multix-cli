/** What the library page shows, read from and written to its URL. */

import type { AssetView } from "../library/library-views.js";
import { FILTER_FIELDS } from "../library/organise-input.js";

export const LIBRARY_PATH = "/dashboard/library";
export const LIBRARY_VIEWS = ["grid", "list", "masonry", "timeline"] as const;
export type LibraryView = (typeof LIBRARY_VIEWS)[number];

export interface LibraryQuery {
  filter: Partial<Record<(typeof FILTER_FIELDS)[number], string>>;
  view: LibraryView;
  /** The file whose details are open. */
  file?: string;
  cursor?: string;
  /** The smart collection whose filters are being changed. */
  editing?: string;
}

export function readQuery(params: URLSearchParams): LibraryQuery {
  const filter: LibraryQuery["filter"] = {};
  for (const name of FILTER_FIELDS) {
    const value = params.get(name)?.trim();
    if (value) filter[name] = value;
  }
  const view = params.get("view") as LibraryView;
  return {
    filter,
    view: LIBRARY_VIEWS.includes(view) ? view : "grid",
    file: params.get("file") || undefined,
    cursor: params.get("cursor") || undefined,
    editing: params.get("editing") || undefined,
  };
}

/** The query string of a page, without a leading "?". */
export function queryText(query: LibraryQuery): string {
  const params = new URLSearchParams();
  for (const name of FILTER_FIELDS) {
    const value = query.filter[name];
    if (value) params.set(name, value);
  }
  if (query.view !== "grid") params.set("view", query.view);
  if (query.editing) params.set("editing", query.editing);
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.file) params.set("file", query.file);
  return params.toString();
}

export function libraryHref(query: LibraryQuery, change: Partial<LibraryQuery> = {}): string {
  const text = queryText({ ...query, ...change });
  return text ? `${LIBRARY_PATH}?${text}` : LIBRARY_PATH;
}

/** Image types every browser draws and none can run code in. SVG is not one of them. */
const SHOWN_IMAGES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);
/** Pictures are shown at full size as their own thumbnails, so very large ones are not. */
export const MAX_PREVIEW_BYTES = 15 * 1024 * 1024;

/** The type a file is previewed as; null when it is not. */
export function previewType(asset: Pick<AssetView, "mime" | "bytes" | "status">): string | null {
  const type = asset.mime?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (asset.status !== "ready" || asset.bytes > MAX_PREVIEW_BYTES) return null;
  return SHOWN_IMAGES.has(type) ? type : null;
}

/** Changes with the version, so a browser may keep what it has. */
export const previewPath = (asset: Pick<AssetView, "id" | "version">): string =>
  `${LIBRARY_PATH}/${asset.id}/preview?v=${asset.version}`;
