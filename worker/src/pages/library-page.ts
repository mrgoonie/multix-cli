/**
 * Media library tab: folders, files in four views, filters, a detail pane and
 * a bar to change several files. Everything is links and forms, so it works
 * without script; client/library.ts adds the keyboard, selection and updates
 * without a reload.
 */

import { escapeHtml } from "../http-responses.js";
import { ASSET_SOURCES, KNOWLEDGE, MAX_RATING, MEDIA_KINDS } from "../library/library-types.js";
import type { AssetView } from "../library/library-views.js";
import { MAX_DIRECT_UPLOAD_BYTES } from "../library/upload-input.js";
import { VIEWER_FRAME_PATH, clientAssetUrl } from "./client-assets.js";
import type { LibraryMessages } from "./i18n-library-en.js";
import { messagesFor } from "./i18n.js";
import {
  type DetailContext,
  collectionOptions,
  colorOptions,
  detailHtml,
  projectOptions,
  ratingOptions,
  reviewOptions,
} from "./library-detail.js";
import { folderOptions, folderTree } from "./library-folders.js";
import {
  type LibraryPlaces,
  collectionList,
  projectList,
  projectOf,
  smartPanel,
} from "./library-groups.js";
import { BULK_FORM_ID, itemGroups } from "./library-items.js";
import {
  LIBRARY_PATH,
  LIBRARY_VIEWS,
  type LibraryQuery,
  libraryHref,
  queryText,
} from "./library-query.js";
import { LIBRARY_STYLES } from "./library-styles.js";
import { TRASH_PATH } from "./library-trash.js";
import type { Preferences } from "./preferences.js";
import { bytesText, count } from "./usage-format.js";
import { type UsagePageContext, hidden, selectOptions, usageShell } from "./usage-shell.js";
import { VIEWER_STYLES } from "./viewer-styles.js";

export interface LibraryPageView {
  query: LibraryQuery;
  assets: AssetView[];
  next: string | null;
  places: LibraryPlaces;
  /** Tags in use, most used first. */
  tags: string[];
  /** The file whose details are open. */
  detail: AssetView | null;
  /** Why files of the last change were not changed, by id. */
  problems: ReadonlyMap<string, string>;
  storageConfigured: boolean;
  /** The bucket has a public address; null without a bucket. */
  originalsPublic: boolean | null;
  pendingJobs: number;
}

const FIELDS_SHOWN_FIRST = ["q", "kind", "folder_id", "project", "collection_id", "view"];

function filterForm(view: LibraryPageView, m: LibraryMessages, apply: string, reset: string) {
  const { filter } = view.query;
  const { places } = view;
  const any = ["", m.any] as const;
  const label = (text: string, control: string) => `<label>${escapeHtml(text)}${control}</label>`;
  const select = (name: string, options: (readonly [string, string])[], value?: string) =>
    `<select name="${name}">${selectOptions([any, ...options], value)}</select>`;
  const input = (type: string, name: keyof typeof filter, extra = "") =>
    `<input type="${type}" name="${name}" value="${escapeHtml(filter[name] ?? "")}"${extra}>`;
  const knowledge = KNOWLEDGE.map((state) => [state, m.knowledge[state]] as const);
  const ratings = ratingOptions(m).slice(0, MAX_RATING);
  const more = Object.keys(filter).some((name) => !FIELDS_SHOWN_FIRST.includes(name));
  return `<form method="get" action="${LIBRARY_PATH}" aria-label="${escapeHtml(m.filters)}" class="lib-filters">
${view.query.view === "grid" ? "" : hidden("view", view.query.view)}${view.query.editing ? hidden("editing", view.query.editing) : ""}
<div class="lib-search">${label(m.search, input("search", "q", ` maxlength="200" placeholder="${escapeHtml(m.searchHelp)}"`))}
${label(
  m.kind,
  select(
    "kind",
    MEDIA_KINDS.map((k) => [k, m.kinds[k]] as const),
    filter.kind,
  ),
)}
<button class="btn small">${escapeHtml(apply)}</button><a class="btn secondary small" href="${escapeHtml(libraryHref({ filter: {}, view: view.query.view }))}">${escapeHtml(reset)}</a></div>
<details${more ? " open" : ""}><summary>${escapeHtml(m.moreFilters)}</summary><div class="form-grid">
${label(m.folder, select("folder_id", [["none", m.noFolder], ...folderOptions(places.folders)], filter.folder_id))}
${label(m.project, select("project", [["none", m.noProject], ...projectOptions(places)], projectOf(places.projects, filter.project)?.id ?? filter.project))}
${
  view.query.editing || places.collections.length === 0
    ? ""
    : label(
        m.collection,
        select(
          "collection_id",
          places.collections.map(({ id, name }) => [id, name] as const),
          filter.collection_id,
        ),
      )
}
${label(
  m.source,
  select(
    "source",
    ASSET_SOURCES.map((s) => [s, m.sources[s]] as const),
    filter.source,
  ),
)}
${label(m.favorites, select("favorite", [["true", m.favorites]], filter.favorite))}
${label(m.minRating, select("min_rating", ratings, filter.min_rating))}
${label(m.color, select("color", colorOptions(m), filter.color))}
${label(m.review, select("review", [["none", m.notReviewed], ...reviewOptions(m)], filter.review))}
${label(m.tags, input("text", "tags", ' maxlength="400" list="lib-tags"'))}
${label(m.model, input("text", "model", ' maxlength="128"'))}
${label(m.provider, input("text", "provider", ' maxlength="128"'))}
${label(m.costKnown, select("cost", knowledge, filter.cost))}
${label(m.minCost, input("number", "min_cost_usd", ' min="0" step="any" inputmode="decimal"'))}
${label(m.maxCost, input("number", "max_cost_usd", ' min="0" step="any" inputmode="decimal"'))}
${label(m.use, select("used", knowledge, filter.used))}
${label(m.from, input("date", "from"))}
${label(m.to, input("date", "to"))}
</div></details></form>`;
}

/** The form every item's checkbox belongs to. With script it appears once something is selected. */
function bulkBar(view: LibraryPageView, m: LibraryMessages, csrf: string, toTrash: string): string {
  const { places, query } = view;
  const open = places.collections.find(({ id }) => id === query.filter.collection_id);
  const toAdd = collectionOptions(places);
  const keep = ["", m.keep] as const;
  const none = ["none", m.none] as const;
  const label = (text: string, control: string) => `<label>${escapeHtml(text)}${control}</label>`;
  const select = (name: string, options: (readonly [string, string])[]) =>
    `<select name="${name}">${selectOptions([keep, none, ...options], undefined)}</select>`;
  const quick = (value: string, text: string) =>
    `<button class="btn secondary small" name="quick" value="${value}">${escapeHtml(text)}</button>`;
  return `<form method="post" action="${LIBRARY_PATH}/edit" id="${BULK_FORM_ID}" class="lib-bulk" data-edit aria-label="${escapeHtml(m.editSelected)}">
${hidden("csrf", csrf)}${hidden("back", queryText(view.query))}
<div class="row"><strong data-selected-count>${escapeHtml(m.editSelected)}</strong>
<button type="button" class="btn secondary small js-only" data-select-all>${escapeHtml(m.selectAll)}</button>
<button type="button" class="btn secondary small js-only" data-clear>${escapeHtml(m.clearSelection)}</button>
<button type="button" class="btn secondary small js-only" data-compare hidden>${escapeHtml(m.viewer.compare)}</button>
${quick("favorite:true", m.addFavorite)}${quick("favorite:false", m.removeFavorite)}${quick("review:approved", m.approve)}${quick("review:rejected", m.reject)}${open?.kind === "manual" ? quick(`remove_from_collections:${open.id}`, m.takeOut) : ""}<button class="btn secondary small" formaction="${TRASH_PATH}" name="intent" value="trash">${escapeHtml(toTrash)}</button></div>
<details><summary>${escapeHtml(m.editMore)}</summary><div class="form-grid">
${label(m.rating, select("rating", ratingOptions(m)))}
${label(m.color, select("color", colorOptions(m)))}
${label(m.review, select("review", reviewOptions(m)))}
${label(m.folder, select("folder_id", folderOptions(places.folders)))}
${label(m.project, select("project_id", projectOptions(places)))}
${toAdd.length > 0 ? label(m.addToCollection, `<select name="add_to_collections">${selectOptions([keep, ...toAdd], undefined)}</select>`) : ""}
${label(m.addTags, '<input type="text" name="add_tags" maxlength="400" list="lib-tags">')}
${label(m.removeTags, '<input type="text" name="remove_tags" maxlength="400" list="lib-tags">')}
</div><button class="btn small">${escapeHtml(m.apply)}</button></details></form>`;
}

function uploadCard(view: LibraryPageView, m: LibraryMessages, csrf: string, settings: string) {
  const add = view.storageConfigured
    ? `<form method="post" action="${LIBRARY_PATH}/upload" enctype="multipart/form-data">${hidden("csrf", csrf)}<div class="form-grid"><label>${escapeHtml(m.choose)}<input type="file" name="file" required></label></div><div class="row"><button class="btn small">${escapeHtml(m.upload)}</button><small class="muted">${escapeHtml(m.addHelp(bytesText(MAX_DIRECT_UPLOAD_BYTES)))}</small></div></form>`
    : `<p>${escapeHtml(m.noStorage)} <a href="/dashboard#storage">${escapeHtml(settings)}</a></p>`;
  return `<section class="card"><h2>${escapeHtml(m.add)}</h2>${add}</section>`;
}

/** Items and the link to the next page; what the script fetches to show more. */
export function itemsPart(
  view: Pick<LibraryPageView, "query" | "assets" | "next" | "problems">,
  prefs: Preferences,
) {
  const m = messagesFor(prefs.lang).library;
  const { query, next } = view;
  return {
    html: itemGroups(view.assets, query, m, prefs.lang, view.problems),
    count: view.assets.length,
    next: next && libraryHref(query, { cursor: next, file: undefined }),
  };
}

export function libraryPage(ctx: UsagePageContext, view: LibraryPageView): string {
  const { usage: t, library: m, trash } = messagesFor(ctx.prefs.lang);
  const { query } = view;
  const part = itemsPart(view, ctx.prefs);
  const filtered = Object.keys(query.filter).length > 0 || query.cursor !== undefined;
  const views = LIBRARY_VIEWS.map(
    (name) =>
      `<a href="${escapeHtml(libraryHref(query, { view: name, cursor: undefined }))}"${name === query.view ? ' aria-current="true"' : ""}>${escapeHtml(m.views[name])}</a>`,
  ).join("");
  const detailContext: DetailContext = {
    query,
    places: view.places,
    csrf: ctx.csrf,
    m,
    lang: ctx.prefs.lang,
  };
  const newest = query.cursor
    ? `<a class="btn secondary small" href="${escapeHtml(libraryHref(query, { cursor: undefined }))}">${escapeHtml(t.newest)}</a>`
    : "";
  const more = part.next
    ? `<a class="btn secondary small" rel="next" data-more href="${escapeHtml(part.next)}">${escapeHtml(m.loadMore)}</a>`
    : "";
  const places = {
    query,
    ...view.places,
    csrf: ctx.csrf,
    m,
    lang: ctx.prefs.lang,
    originalsPublic: view.originalsPublic,
  };
  const smart = view.places.collections.some(
    ({ id, kind }) => id === query.filter.collection_id && kind === "smart",
  );
  const viewer = {
    script: clientAssetUrl("viewer.js"),
    frame: `${VIEWER_FRAME_PATH}?theme=${ctx.prefs.theme}&lang=${ctx.prefs.lang}`,
    texts: m.viewer,
  };
  return usageShell(
    ctx,
    "library",
    { title: m.title, lede: m.lede },
    `<style>${LIBRARY_STYLES}${VIEWER_STYLES}</style>
<div class="lib${view.detail ? " has-detail" : ""}" data-library${smart ? " data-smart" : ""} data-view="${query.view}" data-text="${escapeHtml(JSON.stringify(m.script))}" data-viewer="${escapeHtml(JSON.stringify(viewer))}">
<div class="lib-side"><button type="button" class="btn secondary small lib-folders-btn" popovertarget="lib-tree">${escapeHtml(m.places)}</button><nav id="lib-tree" popover aria-label="${escapeHtml(m.places)}">${folderTree(places)}${projectList(places)}${collectionList(places)}</nav></div>
<div class="lib-main">
${filterForm(view, m, t.apply, t.reset)}
${smartPanel(places)}
${view.pendingJobs ? `<p class="muted">${escapeHtml(m.pending(count(view.pendingJobs)))}</p>` : ""}
<div class="row spread lib-tools"><h2>${escapeHtml(m.files)}</h2><div class="row"><a class="btn secondary small" href="${LIBRARY_PATH}/costs">${escapeHtml(messagesFor(ctx.prefs.lang).costs.link)}</a><a class="btn secondary small" href="${LIBRARY_PATH}/backups">${escapeHtml(messagesFor(ctx.prefs.lang).backups.link)}</a><a class="btn secondary small" href="${LIBRARY_PATH}/search">${escapeHtml(messagesFor(ctx.prefs.lang).search.link)}</a><a class="btn secondary small" href="${LIBRARY_PATH}/ai">${escapeHtml(messagesFor(ctx.prefs.lang).ai.link)}</a><div class="seg" role="group" aria-label="${escapeHtml(m.view)}">${views}</div></div></div>
<div data-items>${part.html}</div>
${view.assets.length ? "" : `<p class="muted lib-empty">${escapeHtml(filtered ? m.noMatch : m.empty)}</p>`}
<div class="pager">${newest}${more}</div>
${view.assets.length ? bulkBar(view, m, ctx.csrf, trash.move) : ""}
<details class="lib-keys js-only"><summary>${escapeHtml(m.shortcuts)}</summary><dl class="facts">${m.shortcutList.map(([key, what]) => `<dt><kbd>${escapeHtml(key)}</kbd></dt><dd>${escapeHtml(what)}</dd>`).join("")}</dl></details>
</div>
<aside class="lib-detail card" data-detail aria-label="${escapeHtml(m.details)}"${view.detail ? "" : " hidden"}>${view.detail ? detailHtml(view.detail, detailContext, view.problems.get(view.detail.id)) : ""}</aside>
</div>
<p class="lib-status" role="status" data-status></p>
<datalist id="lib-tags">${view.tags.map((tag) => `<option value="${escapeHtml(tag)}">`).join("")}</datalist>
${uploadCard(view, m, ctx.csrf, t.nav.settings)}
<template data-copy></template>
<script type="module" src="${clientAssetUrl("library.js")}"></script>`,
  );
}
