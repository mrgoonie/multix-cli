/** The detail pane of the library page: one file, its labels and where it came from. */

import { ALIAS_MAX_CHARS } from "../../../src/media-library/media-reference.js";
import { escapeHtml } from "../http-responses.js";
import { COLORS, MAX_RATING, REVIEW_STATES } from "../library/library-types.js";
import type { AssetView } from "../library/library-views.js";
import { MAX_DESCRIPTION_CHARS } from "../library/organise-input.js";
import { previewOf } from "../library/preview-types.js";
import { copyField } from "./copy-button.js";
import { againHref, historyHref } from "./history-pages.js";
import type { AiMessages } from "./i18n-ai-en.js";
import type { LibraryMessages } from "./i18n-library-en.js";
import { type Lang, messagesFor } from "./i18n.js";
import { AI_PATH } from "./library-ai-page.js";
import { folderOptions } from "./library-folders.js";
import type { LibraryPlaces } from "./library-groups.js";
import { fileData, thumbnail } from "./library-items.js";
import {
  LIBRARY_PATH,
  type LibraryQuery,
  libraryHref,
  previewPath,
  queryText,
} from "./library-query.js";
import { similarHref } from "./library-search-page.js";
import { shareForm } from "./library-shares.js";
import { TRASH_PATH } from "./library-trash.js";
import { RUN_PATH } from "./run-pages.js";
import { bytesText, durationText, money, timeText } from "./usage-format.js";
import { hidden, selectOptions } from "./usage-shell.js";

export type Option = readonly [value: string, label: string];

export const ratingOptions = (m: LibraryMessages): Option[] =>
  Array.from({ length: MAX_RATING }, (_, i) => [String(i + 1), m.stars(i + 1)] as const);
export const colorOptions = (m: LibraryMessages): Option[] =>
  COLORS.map((color) => [color, m.colors[color]] as const);
export const reviewOptions = (m: LibraryMessages): Option[] =>
  REVIEW_STATES.map((state) => [state, m.reviews[state]] as const);

export const projectOptions = ({ projects }: LibraryPlaces): Option[] =>
  projects.map(({ id, name }) => [id, name] as const);
/** Collections files can be put in by hand, without those in `except`. */
export const collectionOptions = (
  { collections }: LibraryPlaces,
  except: string[] = [],
): Option[] =>
  collections
    .filter(({ id, kind }) => kind === "manual" && !except.includes(id))
    .map(({ id, name }) => [id, name] as const);

export interface DetailContext {
  query: LibraryQuery;
  places: LibraryPlaces;
  csrf: string;
  m: LibraryMessages;
  lang: Lang;
}

function facts(asset: AssetView, m: LibraryMessages): string {
  const f = m.facts;
  const { origin } = asset;
  const usd = origin.run_cost_usd;
  const cost =
    usd === null ? m.costUnknown : m.runCost(money(usd), origin.run_cost_estimated === true);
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
    [f.cost, cost],
    [
      f.lastUsed,
      asset.last_used_at ? `${timeText(Date.parse(asset.last_used_at))} UTC` : m.useUnknown,
    ],
  ];
  return `<dl class="facts">${rows
    .filter(([, value]) => value)
    .map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value as string)}</dd>`)
    .join("")}</dl>`;
}

/** The file in the pane: video and audio with the browser's own controls, which need no script. */
function preview(asset: AssetView, m: LibraryMessages, lang: Lang): string {
  const { run, history: t, search } = messagesFor(lang);
  const family = previewOf(asset)?.family;
  const source = escapeHtml(previewPath(asset));
  const name = escapeHtml(asset.name);
  const shown =
    family === "video"
      ? `<video controls playsinline preload="metadata" src="${source}#t=0.001" aria-label="${name}"></video>`
      : family === "audio"
        ? `<audio controls preload="metadata" src="${source}" aria-label="${name}"></audio>`
        : thumbnail(asset, m);
  const view = family
    ? `<button type="button" class="btn small js-only" data-full>${escapeHtml(m.viewer.view)}</button>`
    : "";
  const none =
    family || asset.status !== "ready"
      ? ""
      : `<p class="muted">${escapeHtml(m.viewer.unsupported)}</p>`;
  const use =
    asset.status === "ready"
      ? `<a class="btn secondary small" href="${RUN_PATH}?file=${asset.id}">${escapeHtml(run.useFile)}</a>`
      : "";
  const history = `<a class="btn secondary small" href="${historyHref(asset.id)}">${escapeHtml(t.link)}</a><a class="btn secondary small" href="${similarHref(asset.id)}">${escapeHtml(search.similarLink)}</a>${asset.origin.run_id ? `<a class="btn secondary small" href="${escapeHtml(againHref(asset.id, asset.version))}">${escapeHtml(t.again)}</a>` : ""}`;
  const open =
    asset.status === "ready"
      ? `<a class="btn${family ? " secondary" : ""} small" href="${LIBRARY_PATH}/${asset.id}/open" target="_blank" rel="noopener">${escapeHtml(m.open)}</a>`
      : "";
  return `<div class="lib-large" data-file="${fileData(asset, m)}">${shown}</div>${none}<div class="row lib-actions">${view}${open}${use}${history}</div>`;
}

/** What the file shows, whoever wrote it. */
function descriptionField({ id, description, version }: AssetView, t: AiMessages): string {
  const e = escapeHtml;
  const help =
    description?.source === "ai" ? t.byModel(description.model ?? "AI") : t.descriptionHelp;
  const older =
    description?.source === "ai" && description.version !== version ? ` ${t.olderVersion}` : "";
  return `<label>${e(t.description)}<textarea name="description" rows="3" maxlength="${MAX_DESCRIPTION_CHARS}" aria-describedby="lib-description-help">${e(description?.text ?? "")}</textarea></label>
<small id="lib-description-help" class="muted">${e(help + older)} <a href="${AI_PATH}?file=${id}#describe">${e(t.describeFile)}</a></small>`;
}

const aiTags = (tags: string[], t: AiMessages): string =>
  tags.length === 0 ? "" : `<p class="muted small">${escapeHtml(t.aiTags(tags.join(", ")))}</p>`;

export function detailHtml(asset: AssetView, ctx: DetailContext, problem?: string): string {
  const { query, places, m, csrf, lang } = ctx;
  const { trash, ai } = messagesFor(lang);
  const back = libraryHref(query, { file: undefined });
  const ready = asset.status === "ready";
  const none = ["none", m.none] as const;
  const field = (label: string, control: string) => `<label>${escapeHtml(label)}${control}</label>`;
  const choose = (name: string, options: Option[], value: string) =>
    `<select name="${name}">${selectOptions([none, ...options], value)}</select>`;
  const memberships = places.collections
    .filter(({ id }) => asset.collection_ids.includes(id))
    .map(
      ({ id, name }) =>
        `<label class="lib-check"><input type="checkbox" name="remove_from_collections" value="${id}"> ${escapeHtml(m.takeOutOf(name))}</label>`,
    )
    .join("");
  return `<div class="lib-detail-head"><h2 id="lib-detail-title" tabindex="-1">${escapeHtml(asset.name)}</h2><a class="btn secondary small" data-close href="${escapeHtml(back)}">${escapeHtml(m.close)}</a></div>
${preview(asset, m, lang)}
${ready ? "" : `<p class="unknown">${escapeHtml(asset.status === "missing" ? m.missing : m.disconnected)}</p>`}
<form method="post" action="${LIBRARY_PATH}/edit" class="lib-fields" data-edit>
${hidden("csrf", csrf)}${hidden("back", queryText(query))}${hidden("id", asset.id)}
${field(m.columns.name, `<input type="text" name="name" value="${escapeHtml(asset.name)}" maxlength="200" required>`)}
${descriptionField(asset, ai)}
<div class="lib-two">${field(m.rating, choose("rating", ratingOptions(m), String(asset.rating ?? "none")))}
${field(m.color, choose("color", colorOptions(m), asset.color ?? "none"))}
${field(m.review, choose("review", reviewOptions(m), asset.review ?? "none"))}
${field(m.folder, choose("folder_id", folderOptions(places.folders), asset.folder_id ?? "none"))}
${field(m.project, choose("project_id", projectOptions(places), asset.project_id ?? "none"))}
${places.collections.length > 0 ? field(m.addToCollection, `<select name="add_to_collections">${selectOptions([["", m.keep], ...collectionOptions(places, asset.collection_ids)], "")}</select>`) : ""}</div>
${memberships}
${field(m.tags, `<input type="text" name="tags" value="${escapeHtml(asset.tags.join(", "))}" maxlength="1200" list="lib-tags" aria-describedby="lib-tags-help">`)}
<small id="lib-tags-help" class="muted">${escapeHtml(m.tagsHelp)}</small>
${aiTags(asset.ai_tags, ai)}
${field(m.alias, `<input type="text" name="alias" value="${escapeHtml(asset.alias ?? "")}" maxlength="${ALIAS_MAX_CHARS}" autocomplete="off" spellcheck="false" aria-describedby="lib-alias-help">`)}
<small id="lib-alias-help" class="muted">${escapeHtml(m.aliasHelp)}</small>
${hidden("favorite", "false")}<label class="lib-check"><input type="checkbox" name="favorite" value="true"${asset.favorite ? " checked" : ""}> ${escapeHtml(m.favorite)}</label>
<p class="lib-error" role="alert">${escapeHtml(problem ?? "")}</p>
<button class="btn small">${escapeHtml(m.save)}</button></form>
${ready ? shareForm({ file: asset, title: asset.name }, { query, csrf, lang, originalsPublic: asset.public }) : ""}
${facts(asset, m)}
<p class="muted">${escapeHtml(m.refHelp)}</p>${copyField(asset.ref, m.ref, undefined, lang)}${asset.alias_ref ? copyField(asset.alias_ref, m.aliasRef, undefined, lang) : ""}
<form method="post" action="${TRASH_PATH}" class="lib-fields">${hidden("csrf", csrf)}${hidden("back", queryText(query))}${hidden("id", asset.id)}${hidden("intent", "trash")}<p class="muted small">${escapeHtml(trash.moveHelp)}</p><button class="btn secondary small">${escapeHtml(trash.move)}</button></form>`;
}
