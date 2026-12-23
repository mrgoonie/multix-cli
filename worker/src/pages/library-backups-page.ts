/** Backups of the library and restoring them. Links and forms only. */

import { escapeHtml } from "../http-responses.js";
import type { RestoreView } from "../library/backup-views.js";
import type { LibraryBackups } from "../library/library-backups.js";
import { copyBlock, copyField } from "./copy-button.js";
import type { BackupMessages } from "./i18n-backups-en.js";
import { type Lang, messagesFor } from "./i18n.js";
import { LIBRARY_PATH } from "./library-query.js";
import { bytesText, count, durationText, timeText } from "./usage-format.js";
import {
  type UsagePageContext,
  dataTable,
  hidden,
  selectOptions,
  usageShell,
} from "./usage-shell.js";

export const BACKUPS_PATH = `${LIBRARY_PATH}/backups`;
export const RECOVERY_KEY_PATH = `${BACKUPS_PATH}/key`;
export const RESTORE_PATH = `${BACKUPS_PATH}/restore`;

type Checked = Extract<Awaited<ReturnType<LibraryBackups["restore"]>>, { preview: true }>;

export interface BackupsView {
  list: Awaited<ReturnType<LibraryBackups["list"]>>;
  restores: RestoreView[];
  projects: { id: string; name: string }[];
  /** The backup chosen in the list, or entered in a form that has to be shown again. */
  chosen?: { id?: string; path?: string; place?: string };
  /** A new key, in the one answer that has it. */
  newKey?: string;
  /** What a check of a backup found. */
  checked?: Checked;
}

const e = escapeHtml;
const FILE_STATES = ["waiting", "ok", "size_only", "missing", "different", "disconnected"] as const;
const PLACES = ["", "connected", "keep"] as const;

function newKeyCard(key: string, t: BackupMessages, lang: Lang): string {
  return `<section class="card" id="recovery-key" aria-labelledby="recovery-key-h"><h2 id="recovery-key-h">${e(t.newKey)}</h2><p>${e(t.newKeyHelp)}</p>${copyField(key, t.newKey, "recovery-key-value", lang)}</section>`;
}

function keyForm(csrf: string, t: BackupMessages, replace: boolean): string {
  return `<form method="post" action="${RECOVERY_KEY_PATH}">${hidden("csrf", csrf)}${replace ? hidden("replace", "yes") : ""}<div class="form-grid"><label>${e(t.key)}<input type="password" name="recovery_key" required autocomplete="off" placeholder="mxrk_…"></label></div><button class="btn secondary small">${e(t.useKey)}</button></form>`;
}

function createCard({ list, projects }: BackupsView, csrf: string, t: BackupMessages, lang: Lang) {
  const { latest_age_seconds: seconds, recovery_key: key } = list;
  const state = seconds === null ? t.none : t.newest(t.age(seconds));
  const newKey = (label: string, replace: boolean, style: string) =>
    `<form method="post" action="${RECOVERY_KEY_PATH}">${hidden("csrf", csrf)}${replace ? hidden("replace", "yes") : ""}<button class="btn ${style}small">${e(label)}</button></form>`;
  if (!key.configured) {
    return `<section class="card"><p>${e(state)}</p><p>${e(t.noKey)}</p>${newKey(t.createKey, false, "")}<details><summary>${e(t.haveKey)}</summary>${keyForm(csrf, t, false)}</details></section>`;
  }
  const scopes = [["", t.everything] as const, ...projects.map((p) => [p.id, p.name] as const)];
  return `<section class="card"><p>${e(state)}</p>
<form method="post" action="${BACKUPS_PATH}">${hidden("csrf", csrf)}${hidden("intent", "create")}<div class="form-grid"><label>${e(t.scope)}<select name="project_id">${selectOptions(scopes, "")}</select></label></div><button class="btn small">${e(t.create)}</button></form>
<p class="muted">${e(t.filesHelp)}</p>${copyBlock("multix library backups download <id> --files", t.saveBoth, lang)}
<details><summary>${e(t.otherKey)}</summary><p class="muted">${e(t.otherKeyHelp)}</p>${keyForm(csrf, t, true)}${newKey(t.replaceNew, true, "secondary ")}</details></section>`;
}

function listCard({ list }: BackupsView, csrf: string, t: BackupMessages): string {
  if (list.backups.length === 0) return "";
  const rows = list.backups
    .map(({ id, created_at, bytes, complete }) => {
      const made = timeText(Date.parse(created_at));
      const badge = `<span class="badge${complete ? " ok" : " unknown"}">${e(complete ? t.complete : t.incomplete)}</span>`;
      const restore = complete
        ? `<a class="btn secondary small" href="${BACKUPS_PATH}?backup=${id}#restore" aria-label="${e(`${t.restoreThis}: ${made}`)}">${e(t.restoreThis)}</a>`
        : "";
      return `<tr><td>${e(made)}<br><small class="mono muted">${e(id)}</small></td><td class="num">${e(bytesText(bytes))}</td><td>${badge}</td><td><div class="row">${restore}<form method="post" action="${BACKUPS_PATH}">${hidden("csrf", csrf)}${hidden("intent", "delete")}${hidden("id", id)}<button class="btn danger small" aria-label="${e(`${t.remove}: ${made}`)}">${e(t.remove)}</button></form></div></td></tr>`;
    })
    .join("");
  return `<section class="card" id="backups"><h2>${e(t.list)}</h2>${dataTable(t.list, [t.made, { num: t.size }, t.state, t.actions], rows)}${list.truncated ? `<p class="muted">${e(t.more)}</p>` : ""}</section>`;
}

function checkedNote(checked: Checked, t: BackupMessages): string {
  const places = checked.storage.map(
    ({ bucket, files, action }) =>
      `<li><strong>${e(bucket)}</strong> (${count(files)}): ${e(t.checkedPlaces[action])}</li>`,
  );
  return `<div class="notice" role="status"><strong>${e(t.checked)}</strong><br>${e(t.checkedLine(count(checked.files), bytesText(checked.file_bytes), t.age(checked.age_seconds)))}<ul>${places.join("")}</ul></div>`;
}

function restoreCard(view: BackupsView, csrf: string, t: BackupMessages, lang: Lang): string {
  const { list, chosen = {}, checked } = view;
  const whole = list.backups.filter(({ complete }) => complete);
  const listed = whole.some(({ id }) => id === chosen.id);
  const options = whole.map(
    ({ id, created_at }) => [id, `${timeText(Date.parse(created_at))} (${id.slice(-6)})`] as const,
  );
  const places = PLACES.map((place) => [place, t.places[place]] as const);
  const other = listed ? "" : (chosen.id ?? "");
  return `<section class="card" id="restore"><h2>${e(t.restore)}</h2><p class="card-intro">${e(t.restoreHelp)}</p>${checked ? checkedNote(checked, t) : ""}
<form method="post" action="${RESTORE_PATH}#restore">${hidden("csrf", csrf)}<div class="form-grid">
${options.length ? `<label>${e(t.backup)}<select name="backup_id">${selectOptions(options, chosen.id)}</select></label>` : ""}
<label>${e(t.where)}<select name="place">${selectOptions(places, chosen.place)}</select></label>
<label>${e(t.key)}<input type="password" name="recovery_key" autocomplete="off" placeholder="${e(list.recovery_key.configured ? t.savedKey : "mxrk_…")}"></label>
</div><details${other || !options.length ? " open" : ""}><summary>${e(t.elsewhere)}</summary><div class="form-grid">
<label>${e(t.id)}<input type="text" name="other_id" value="${e(other)}" spellcheck="false" autocomplete="off"></label>
<label>${e(t.path)}<input type="text" name="path" value="${e(chosen.path ?? "")}" spellcheck="false" autocomplete="off"></label>
</div></details><div class="row"><button class="btn small" name="intent" value="restore">${e(t.start)}</button><button class="btn secondary small" name="intent" value="check">${e(t.check)}</button></div></form>
<p class="muted">${e(t.fromComputer)}</p>${copyBlock(RESTORE_COMMAND, t.fromComputer, lang)}</section>`;
}
const RESTORE_COMMAND =
  "multix library backups restore <folder> --map connected --recovery-key-file <file>";

function restoreItem(restore: RestoreView, csrf: string, t: BackupMessages, lang: Lang): string {
  const { id, state, files, report, snapshot, recovery_seconds: seconds, started_at } = restore;
  const rows = Object.values(report.tables);
  const sum = (of: "added" | "unchanged") => rows.reduce((n, row) => n + row[of], 0);
  const facts = [
    t.fromBackup(t.age(snapshot.age_seconds)),
    t.records(sum("added"), sum("unchanged")),
    ...(seconds === null ? [] : [t.took(durationText(seconds * 1000))]),
  ];
  const found = FILE_STATES.filter((name) => files[name] > 0).map(
    (name) =>
      `<li${["missing", "different"].includes(name) ? ' class="unknown"' : ""}>${count(files[name])} ${e(t.files[name])}</li>`,
  );
  const notes = [
    report.renamed.length && t.renamed(report.renamed.length),
    report.aliases_dropped.length && t.aliases(report.aliases_dropped.length),
    report.conflict_count && t.conflicts(report.conflict_count),
  ].filter(Boolean) as string[];
  const badge = `<span class="badge${state === "complete" ? " ok" : state === "partial" ? " unknown" : ""}">${e(t.states[state])}</span>`;
  const again =
    state === "partial" && files.missing + files.different > 0
      ? `<p class="muted">${e(t.sendMissing)}</p>${copyBlock(RESTORE_COMMAND, t.sendMissing, lang)}<form method="post" action="${RESTORE_PATH}">${hidden("csrf", csrf)}${hidden("intent", "look-again")}${hidden("id", id)}<button class="btn secondary small">${e(t.again)}</button></form>`
      : "";
  return `<div class="budget"><div class="row spread"><strong>${e(timeText(Date.parse(started_at)))}</strong>${badge}</div><p class="muted">${e(facts.join(" · "))}</p><ul>${found.join("")}${notes.map((note) => `<li>${e(note)}</li>`).join("")}</ul>${again}</div>`;
}

const STYLES = `
.backups .budget p,.backups .budget ul{margin:var(--mx-space-2) 0 0}
.backups .copy-wrap{margin-bottom:var(--mx-space-4)}
.backups details{margin:var(--mx-space-3) 0}
.backups details form,.backups form+.muted{margin-top:var(--mx-space-3)}
.backups td small{white-space:nowrap}
`;

export function libraryBackupsPage(ctx: UsagePageContext, view: BackupsView | null): string {
  const { lang } = ctx.prefs;
  const t = messagesFor(lang).backups;
  const before = `<p><a href="${LIBRARY_PATH}">\u2190 ${e(t.back)}</a></p>`;
  const items = view?.restores.map((restore) => restoreItem(restore, ctx.csrf, t, lang)) ?? [];
  return usageShell(
    ctx,
    "library",
    { title: t.title, lede: t.lede, before },
    view
      ? `<style>${STYLES}</style><div class="backups">${view.newKey ? newKeyCard(view.newKey, t, lang) : ""}
${createCard(view, ctx.csrf, t, lang)}
${listCard(view, ctx.csrf, t)}
${restoreCard(view, ctx.csrf, t, lang)}
<section class="card" id="restores"><h2>${e(t.restores)}</h2>${items.join("") || `<p class="muted">${e(t.noRestores)}</p>`}</section></div>`
      : "",
  );
}
