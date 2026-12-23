/**
 * The files of the library page. All four views share this markup and differ
 * in CSS; only the timeline splits it into days. The same markup is sent alone
 * when the page's script asks for more files or for files it just changed.
 */

import { escapeHtml } from "../http-responses.js";
import type { AssetView } from "../library/library-views.js";
import { MAX_THUMBNAIL_BYTES, previewOf } from "../library/preview-types.js";
import type { LibraryMessages } from "./i18n-library-en.js";
import type { Lang } from "./i18n.js";
import { LIBRARY_PATH, type LibraryQuery, libraryHref, previewPath } from "./library-query.js";
import { bytesText, durationText, timeText } from "./usage-format.js";

export const BULK_FORM_ID = "lib-edit";

const extension = (name: string): string => /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1] ?? "";

/** What the page's script needs to show the file full screen (client/shared/types.ts). */
export const fileData = (asset: AssetView, m: LibraryMessages): string =>
  escapeHtml(
    JSON.stringify({
      name: asset.name,
      problem:
        asset.status === "ready"
          ? null
          : m.problems[asset.status === "missing" ? "file_missing" : "storage_disconnected"],
      family: previewOf(asset)?.family ?? null,
      src: previewPath(asset),
      bytes: asset.bytes,
      info: `${m.kindOne[asset.kind]} · ${bytesText(asset.bytes)}`,
      open: asset.status === "ready" ? `${LIBRARY_PATH}/${asset.id}/open` : null,
    }),
  );

export const typeLabel = (asset: AssetView, m: LibraryMessages): string =>
  `<span class="lib-type">${escapeHtml((extension(asset.name) || m.kinds[asset.kind]).toUpperCase())}</span>`;

/**
 * The picture itself, or the type of the file when there is none to show. The
 * script adds the first frame of videos once they are on the screen.
 */
export function thumbnail(asset: AssetView, m: LibraryMessages): string {
  const family = previewOf(asset)?.family;
  const source = escapeHtml(previewPath(asset));
  const image =
    family === "image" && asset.bytes <= MAX_THUMBNAIL_BYTES
      ? `<img src="${source}" alt="" loading="lazy" decoding="async">`
      : "";
  const video = family === "video" ? ` data-video="${source}"` : "";
  const length = asset.duration_s === null ? "" : ` ${durationText(asset.duration_s * 1000)}`;
  const badge = video ? `<span class="lib-length">\u25b6${escapeHtml(length)}</span>` : "";
  return `<span class="lib-thumb k-${asset.kind}"${video}>${typeLabel(asset, m)}${image}${badge}</span>`;
}

function marks(asset: AssetView, m: LibraryMessages): string {
  const parts: string[] = [];
  if (asset.favorite) {
    parts.push(
      `<span class="lib-fav" role="img" aria-label="${escapeHtml(m.favorite)}">\u2665</span>`,
    );
  }
  if (asset.rating !== null) {
    parts.push(
      `<span role="img" aria-label="${escapeHtml(m.stars(asset.rating))}">\u2605${asset.rating}</span>`,
    );
  }
  if (asset.color) {
    parts.push(
      `<span class="lib-dot c-${asset.color}" role="img" aria-label="${escapeHtml(m.colors[asset.color])}"></span>`,
    );
  }
  if (asset.review) {
    parts.push(
      `<span class="lib-review r-${asset.review}">${escapeHtml(m.reviews[asset.review])}</span>`,
    );
  }
  if (asset.status !== "ready") {
    parts.push(
      `<span class="unknown">${escapeHtml(asset.status === "missing" ? m.missing : m.disconnected)}</span>`,
    );
  }
  return `<span class="lib-marks">${parts.join("")}</span>`;
}

/** One file; `problem` says why the last change of it did not work. */
export function itemHtml(
  asset: AssetView,
  query: LibraryQuery,
  m: LibraryMessages,
  problem?: string,
): string {
  const { id } = asset;
  const name = escapeHtml(asset.name);
  const made = asset.origin.model ?? asset.origin.command;
  const meta = [m.kindOne[asset.kind], bytesText(asset.bytes), made].filter(Boolean).join(" · ");
  const open = query.file === id;
  return `<li class="lib-item" data-id="${id}" data-file="${fileData(asset, m)}"><div class="lib-card">
<label class="lib-pick"><input type="checkbox" name="id" value="${id}" form="${BULK_FORM_ID}"${problem ? " checked" : ""}><span class="sr-only">${escapeHtml(m.select(asset.name))}</span></label>
<a class="lib-open" href="${escapeHtml(libraryHref(query, { file: id }))}"${open ? ' aria-current="true"' : ""}>${thumbnail(asset, m)}<span class="lib-name" title="${name}">${name}</span><span class="lib-meta">${escapeHtml(meta)}</span></a>
<time class="lib-time" datetime="${asset.created_at}">${timeText(Date.parse(asset.created_at))}</time>${marks(asset, m)}<span class="lib-error" role="alert">${escapeHtml(problem ?? "")}</span></div></li>`;
}

/** The items, in one group per day for the timeline and in a single group otherwise. */
export function itemGroups(
  assets: AssetView[],
  query: LibraryQuery,
  m: LibraryMessages,
  lang: Lang,
  problems: ReadonlyMap<string, string> = new Map(),
): string {
  const days = new Map<string, string[]>();
  for (const asset of assets) {
    const day = query.view === "timeline" ? asset.created_at.slice(0, 10) : "";
    const items = days.get(day) ?? [];
    items.push(itemHtml(asset, query, m, problems.get(asset.id)));
    days.set(day, items);
  }
  const format = new Intl.DateTimeFormat(lang, { dateStyle: "full", timeZone: "UTC" });
  return [...days]
    .map(([day, items]) => {
      const heading = day
        ? `<h3 class="lib-day" id="day-${day}">${escapeHtml(format.format(Date.parse(day)))}</h3>`
        : "";
      const label = day ? `aria-labelledby="day-${day}"` : `aria-label="${escapeHtml(m.files)}"`;
      return `<section class="lib-group" data-day="${day}">${heading}<ul class="lib-items" ${label}>${items.join("")}</ul></section>`;
    })
    .join("");
}
