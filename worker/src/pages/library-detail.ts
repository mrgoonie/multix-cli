/** The detail pane of the library page: one file, its labels and where it came from. */

import { escapeHtml } from "../http-responses.js";
import type { FolderView } from "../library/library-organiser.js";
import { COLORS, MAX_RATING, REVIEW_STATES } from "../library/library-types.js";
import type { AssetView } from "../library/library-views.js";
import { copyField } from "./copy-button.js";
import type { LibraryMessages } from "./i18n-library-en.js";
import type { Lang } from "./i18n.js";
import { thumbnail } from "./library-items.js";
import { LIBRARY_PATH, type LibraryQuery, libraryHref, queryText } from "./library-query.js";
import { bytesText, durationText, timeText } from "./usage-format.js";
import { hidden, selectOptions } from "./usage-shell.js";

type Option = readonly [value: string, label: string];

export const ratingOptions = (m: LibraryMessages): Option[] =>
  Array.from({ length: MAX_RATING }, (_, i) => [String(i + 1), m.stars(i + 1)] as const);
export const colorOptions = (m: LibraryMessages): Option[] =>
  COLORS.map((color) => [color, m.colors[color]] as const);
export const reviewOptions = (m: LibraryMessages): Option[] =>
  REVIEW_STATES.map((state) => [state, m.reviews[state]] as const);

/** Folders in tree order, each named with its parents: `Campaigns / Summer`. */
export function folderOptions(folders: FolderView[]): Option[] {
  const walk = (parent: string | null, before: string): Option[] =>
    folders
      .filter((folder) => folder.parent_id === parent)
      .flatMap((folder) => {
        const path = `${before}${folder.name}`;
        return [[folder.id, path] as const, ...walk(folder.id, `${path} / `)];
      });
  return walk(null, "");
}

export interface DetailContext {
  query: LibraryQuery;
  folders: FolderView[];
  csrf: string;
  m: LibraryMessages;
  lang: Lang;
}

function facts(asset: AssetView, m: LibraryMessages): string {
  const f = m.facts;
  const { origin } = asset;
  const rows: [string, string | null][] = [
    [f.kind, [m.kindOne[asset.kind], asset.mime].filter(Boolean).join(" · ")],
    [f.size, bytesText(asset.bytes)],
    [f.duration, asset.duration_s === null ? null : durationText(asset.duration_s * 1000)],
    [f.created, `${timeText(Date.parse(asset.created_at))} UTC`],
    [f.source, m.sources[asset.source]],
    [f.originalName, asset.original_name],
    [f.command, origin.command],
    [f.provider, origin.provider],
    [f.model, origin.model],
    [f.project, origin.project],
    [f.job, origin.job_id],
  ];
  return `<dl class="facts">${rows
    .filter(([, value]) => value)
    .map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value as string)}</dd>`)
    .join("")}</dl>`;
}

export function detailHtml(asset: AssetView, ctx: DetailContext, problem?: string): string {
  const { query, m, csrf, lang } = ctx;
  const back = libraryHref(query, { file: undefined });
  const ready = asset.status === "ready";
  const none = ["none", m.none] as const;
  const field = (label: string, control: string) => `<label>${escapeHtml(label)}${control}</label>`;
  const choose = (name: string, options: Option[], value: string) =>
    `<select name="${name}">${selectOptions([none, ...options], value)}</select>`;
  return `<div class="lib-detail-head"><h2 id="lib-detail-title" tabindex="-1">${escapeHtml(asset.name)}</h2><a class="btn secondary small" data-close href="${escapeHtml(back)}">${escapeHtml(m.close)}</a></div>
<div class="lib-large">${thumbnail(asset, m)}</div>
${ready ? "" : `<p class="unknown">${escapeHtml(asset.status === "missing" ? m.missing : m.disconnected)}</p>`}
${ready ? `<p><a class="btn small" href="${LIBRARY_PATH}/${asset.id}/open" target="_blank" rel="noopener">${escapeHtml(m.open)}</a></p>` : ""}
<form method="post" action="${LIBRARY_PATH}/edit" class="lib-fields" data-edit>
${hidden("csrf", csrf)}${hidden("back", queryText(query))}${hidden("id", asset.id)}
${field(m.columns.name, `<input type="text" name="name" value="${escapeHtml(asset.name)}" maxlength="200" required>`)}
<div class="lib-two">${field(m.rating, choose("rating", ratingOptions(m), String(asset.rating ?? "none")))}
${field(m.color, choose("color", colorOptions(m), asset.color ?? "none"))}
${field(m.review, choose("review", reviewOptions(m), asset.review ?? "none"))}
${field(m.folder, choose("folder_id", folderOptions(ctx.folders), asset.folder_id ?? "none"))}</div>
${field(m.tags, `<input type="text" name="tags" value="${escapeHtml(asset.tags.join(", "))}" maxlength="1200" list="lib-tags" aria-describedby="lib-tags-help">`)}
<small id="lib-tags-help" class="muted">${escapeHtml(m.tagsHelp)}</small>
${hidden("favorite", "false")}<label class="lib-check"><input type="checkbox" name="favorite" value="true"${asset.favorite ? " checked" : ""}> ${escapeHtml(m.favorite)}</label>
<p class="lib-error" role="alert">${escapeHtml(problem ?? "")}</p>
<button class="btn small">${escapeHtml(m.save)}</button></form>
${facts(asset, m)}
<p class="muted">${escapeHtml(m.refHelp)}</p>${copyField(asset.ref, m.ref, undefined, lang)}`;
}
