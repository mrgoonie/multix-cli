/**
 * The trash of the media library: what is in it, and the page to look at
 * before files are deleted for good. Forms only, no script.
 */

import { escapeHtml } from "../http-responses.js";
import type { PurgeView, ReferencesView, TrashList } from "../library/library-trash.js";
import type { TrashMessages } from "./i18n-trash-en.js";
import { messagesFor } from "./i18n.js";
import { LIBRARY_PATH } from "./library-query.js";
import { SHARES_PATH } from "./library-shares.js";
import { LIBRARY_STYLES } from "./library-styles.js";
import { bytesText, timeText } from "./usage-format.js";
import { type UsagePageContext, hidden, usageShell } from "./usage-shell.js";

export const TRASH_PATH = `${LIBRARY_PATH}/trash`;
export const CLEANUP_PATH = `${LIBRARY_PATH}/cleanup`;
/** As many as can be deleted for good at once. */
export const TRASH_PAGE = 20;

const e = escapeHtml;
export const dayText = (time: string): string => timeText(Date.parse(time)).slice(0, 10);

/** Rows of files with a checkbox, on the trash and cleanup pages. */
export const TRASH_STYLES = `${LIBRARY_STYLES}
.trash-list{list-style:none;margin:0 0 var(--mx-space-4);padding:0;display:grid;gap:var(--mx-space-2)}
.trash-list>li{display:flex;gap:var(--mx-space-3);align-items:center;margin:0;padding:var(--mx-space-3) var(--mx-space-4)}
.trash-list>li>div{min-width:0;flex:1 1 0}
.trash-list p{margin:0;overflow-wrap:anywhere}.trash-list p+p,.trash-list ul{margin-top:var(--mx-space-1)}
.trash-list .title{display:flex;flex-wrap:wrap;gap:var(--mx-space-2);align-items:center}
.trash-list ul{list-style:none;padding:0;margin-bottom:0;font-size:var(--mx-text-sm)}
.trash-pick{flex:none;display:grid;place-items:center;width:32px;height:44px;margin:0 0 0 calc(-1*var(--mx-space-2));cursor:pointer}
.trash-page input[type=checkbox]{flex:none;width:18px;height:18px;margin:0;accent-color:var(--mx-text)}
.trash-list .lib-thumb{flex:none;width:52px}.trash-list .lib-type{font-size:10px}
.trash-list .btn{flex:none;min-height:40px}
.trash-confirm{display:grid;gap:var(--mx-space-4);justify-items:start}.trash-confirm p{margin:0}
.trash-actions{display:flex;flex-wrap:wrap;gap:var(--mx-space-3);align-items:center}
.trash-page .btn{min-height:40px}
.trash-page h3{font-size:var(--mx-text-sm);font-weight:500;margin:var(--mx-space-4) 0 var(--mx-space-2)}
`;

const backLink = (href: string, label: string) =>
  `<p><a href="${e(href)}">\u2190 ${e(label)}</a></p>`;

type TrashEntry = TrashList["files"][number];

function entry(file: TrashEntry, t: TrashMessages, now: number): string {
  const { asset } = file;
  const kept =
    Date.parse(file.kept_until) > now ? t.keptUntil(dayText(file.kept_until)) : t.keptOver;
  const facts = [
    bytesText(file.bytes),
    file.versions > 1 ? t.versions(file.versions) : "",
    t.since(dayText(file.trashed_at)),
    kept,
    file.reason === "cleanup" ? t.byCleanup : "",
  ];
  const unfinished = file.purge_failed
    ? `<p class="unknown small">${e(t.unfinished)}. ${e(t.unfinishedHelp)}</p>`
    : "";
  return `<li class="card"><label class="trash-pick"><input type="checkbox" name="id" value="${asset.id}" aria-label="${e(t.select(asset.name))}"></label>
<div><p><strong>${e(asset.name)}</strong></p><p class="muted small">${facts.filter(Boolean).map(e).join(" · ")}</p>${unfinished}</div>
<button class="btn secondary small" name="restore" value="${asset.id}" aria-label="${e(t.restoreName(asset.name))}">${e(t.restore)}</button></li>`;
}

export function trashPage(
  ctx: UsagePageContext,
  { files, next_cursor, total }: TrashList,
  { now, first }: { now: number; first: boolean },
): string {
  const t = messagesFor(ctx.prefs.lang).trash;
  const newest = first
    ? ""
    : `<a class="btn secondary small" href="${TRASH_PATH}">${e(t.newest)}</a>`;
  const older = next_cursor
    ? `<a class="btn secondary small" rel="next" href="${TRASH_PATH}?cursor=${encodeURIComponent(next_cursor)}">${e(t.older)}</a>`
    : "";
  const list = `<p>${e(t.total(total.files, bytesText(total.bytes)))}</p>
<form method="post" action="${TRASH_PATH}">${hidden("csrf", ctx.csrf)}
<ul class="trash-list">${files.map((file) => entry(file, t, now)).join("\n")}</ul>
<div class="trash-actions"><button class="btn small" name="intent" value="restore">${e(t.restoreSelected)}</button><button class="btn danger small" name="intent" value="purge-preview">${e(t.purge)}</button></div></form>
<div class="pager">${newest}${older}</div>`;
  return usageShell(
    ctx,
    "library",
    { title: t.title, lede: t.lede, before: backLink(LIBRARY_PATH, t.toLibrary) },
    `<style>${TRASH_STYLES}</style><div class="trash-page">${files.length > 0 ? list : `<p class="muted">${e(t.empty)}</p>${newest}`}
<p><a href="${CLEANUP_PATH}">${e(t.cleanupLink)}</a></p></div>`,
  );
}

function references(r: ReferencesView | null, t: TrashMessages): string {
  if (!r) return "";
  const parts = [
    r.collections.length > 0 ? t.inCollections(r.collections.length) : "",
    r.used_by_runs > 0 ? t.usedByRuns(r.used_by_runs) : "",
  ].filter(Boolean);
  // Links and work under way are named as reasons why it cannot go.
  const free = parts.length === 0 && r.public_links.length === 0 && !r.in_use;
  return free ? t.noReferences : parts.join(" · ");
}

/** What goes, what else has to do with it and what is in the way; the button only when nothing is. */
export function purgePage(ctx: UsagePageContext, view: PurgeView, skipWait: boolean): string {
  const t = messagesFor(ctx.prefs.lang).trash;
  const rows = view.results.map(({ id, file, references: refs, blockers }) => {
    const facts = file
      ? [
          bytesText(file.bytes),
          file.versions > 1 ? t.versions(file.versions) : "",
          references(refs, t),
        ]
      : [];
    const why = blockers.map(({ code }) => {
      const link =
        code === "shared"
          ? ` <a href="${SHARES_PATH}">${e(messagesFor(ctx.prefs.lang).share.manage)}</a>`
          : "";
      return `<li class="unknown">${e(t.blockers[code])}${link}</li>`;
    });
    return `<li class="card"><div><p><strong>${e(file?.asset.name ?? id)}</strong></p><p class="muted small">${facts.filter(Boolean).map(e).join(" · ")}</p>${why.length > 0 ? `<ul>${why.join("")}</ul>` : ""}</div></li>`;
  });
  const ids = view.results.map(({ id }) => hidden("id", id)).join("");
  const form = (intent: string, skip: boolean, body: string) =>
    `<form method="post" action="${TRASH_PATH}" class="trash-confirm">${hidden("csrf", ctx.csrf)}${ids}${hidden("intent", intent)}${skip ? hidden("skip_wait", "true") : ""}${body}</form>`;
  const cancel = `<a class="btn secondary small" href="${TRASH_PATH}">${e(t.cancel)}</a>`;
  const actions = (button: string) => `<div class="trash-actions">${button}${cancel}</div>`;
  /** Only the rules are in the way, and they may be passed over. */
  const early = view.results.every(({ blockers }) =>
    blockers.every(({ code }) => code === "trash_window"),
  );
  const next = view.plan
    ? form(
        "purge",
        skipWait,
        `${hidden("plan", view.plan)}<p><strong>${e(t.purgeTotal(view.results.length, bytesText(view.bytes)))}</strong></p><p class="muted small">${e(t.purgeBackups)}</p>
<label class="lib-check"><input type="checkbox" name="confirm" value="true" required> ${e(t.confirm)}</label>
${actions(`<button class="btn danger small">${e(t.purgeNow(view.results.length))}</button>`)}`,
      )
    : early
      ? form(
          "purge-preview",
          true,
          `<p>${e(t.purgeBlocked)}</p>${actions(`<button class="btn danger small">${e(t.purgeAnyway)}</button>`)}`,
        )
      : `<p>${e(t.purgeBlocked)}</p>${actions("")}`;
  return usageShell(
    ctx,
    "library",
    { title: t.purgeTitle, lede: t.purgeLede, before: backLink(TRASH_PATH, t.toTrash) },
    `<style>${TRASH_STYLES}</style><div class="trash-page"><ul class="trash-list">${rows.join("\n")}</ul>${next}</div>`,
  );
}
