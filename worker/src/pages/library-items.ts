/**
 * The files of the library page. All four views share this markup and differ
 * in CSS; only the timeline splits it into days. The same markup is sent alone
 * when the page's script asks for more files or for files it just changed.
 */

import { escapeHtml } from "../http-responses.js";
import type { AssetView } from "../library/library-views.js";
import type { LibraryMessages } from "./i18n-library-en.js";
import type { Lang } from "./i18n.js";
import { type LibraryQuery, libraryHref, previewPath, previewType } from "./library-query.js";
import { bytesText, timeText } from "./usage-format.js";

export const BULK_FORM_ID = "lib-edit";

const extension = (name: string): string => /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1] ?? "";

/** The picture itself, or its type when there is none to show. */
export function thumbnail(asset: AssetView, m: LibraryMessages): string {
  const label = extension(asset.name) || m.kinds[asset.kind];
  const type = `<span class="lib-type">${escapeHtml(label.toUpperCase())}</span>`;
  const image = previewType(asset)
    ? `<img src="${escapeHtml(previewPath(asset))}" alt="" loading="lazy" decoding="async">`
    : "";
  return `<span class="lib-thumb k-${asset.kind}">${type}${image}</span>`;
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
  return `<li class="lib-item" data-id="${id}"><div class="lib-card">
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
