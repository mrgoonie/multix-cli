/** The cleanup page of the media library: drafts, copies, missing files and the rules behind them. */

import { escapeHtml } from "../http-responses.js";
import type { ProjectView } from "../library/library-organiser.js";
import type { CleanupView, LibraryTrash, PolicyView } from "../library/library-trash.js";
import type { AssetView } from "../library/library-views.js";
import { DEFAULT_SCOPE, KEPT_REASONS, MAX_POLICY_DAYS } from "../library/trash-types.js";
import type { LibraryMessages } from "./i18n-library-en.js";
import type { TrashMessages } from "./i18n-trash-en.js";
import { messagesFor } from "./i18n.js";
import { thumbnail } from "./library-items.js";
import { LIBRARY_PATH } from "./library-query.js";
import { CLEANUP_PATH, TRASH_PATH, TRASH_STYLES, dayText } from "./library-trash.js";
import { bytesText, timeText } from "./usage-format.js";
import { type UsagePageContext, hidden, selectOptions, usageShell } from "./usage-shell.js";

const e = escapeHtml;

const STYLES = `${TRASH_STYLES}
.trash-page>section>p{margin:0 0 var(--mx-space-4)}
.trash-fields{display:flex;flex-wrap:wrap;gap:var(--mx-space-3);align-items:end;margin:0 0 var(--mx-space-3)}
.trash-fields label{display:grid;gap:var(--mx-space-1);flex:1 1 180px;max-width:300px;min-width:0;font-size:var(--mx-text-sm);color:var(--mx-text-muted)}
.trash-fields :is(input,select){width:100%;min-width:0;min-height:40px;background:var(--mx-bg-deep);color:var(--mx-text);border:1px solid var(--mx-line-strong);border-radius:var(--mx-radius-md);padding:var(--mx-space-2) var(--mx-space-3);font:inherit;font-size:var(--mx-text-sm)}
.trash-rule{border-top:1px solid var(--mx-line);padding-top:var(--mx-space-1)}.trash-rule form{margin:0 0 var(--mx-space-4)}
@media (max-width:640px){.trash-fields :is(input,select){font-size:var(--mx-text-md)}.trash-fields label{max-width:none;flex-basis:100%}}
`;

export interface CleanupPageView {
  policies: PolicyView[];
  projects: ProjectView[];
  duplicates: Awaited<ReturnType<LibraryTrash["duplicates"]>>;
  /** Page of the duplicates, from 1. */
  page: number;
  check: Awaited<ReturnType<LibraryTrash["check"]>>;
  /** What a look for drafts found, and where it looked. */
  found?: { result: CleanupView; project: string };
}

interface Texts {
  t: TrashMessages;
  m: LibraryMessages;
  csrf: string;
}

const card = (id: string, title: string, help: string, body: string) =>
  `<section class="card" aria-labelledby="${id}"><h2 id="${id}">${e(title)}</h2><p class="muted">${e(help)}</p>${body}</section>`;

/** A file with its picture and a link to its details; with a checkbox to pick it. */
function row(asset: AssetView, note: string, { t, m }: Texts, pick: boolean): string {
  const box = pick
    ? `<label class="trash-pick"><input type="checkbox" name="id" value="${asset.id}" aria-label="${e(t.select(asset.name))}"></label>`
    : "";
  return `<li class="card">${box}${thumbnail(asset, m)}<div><p><a href="${LIBRARY_PATH}?file=${asset.id}">${e(asset.name)}</a></p><p class="muted small">${e(note)}</p></div></li>`;
}

function drafts({ policies, projects, found }: CleanupPageView, texts: Texts): string {
  const { t, csrf } = texts;
  if (policies.every(({ draft_days }) => draft_days === null)) {
    return card("drafts", t.drafts, t.draftsHelp, `<p>${e(t.draftsOff)}</p>`);
  }
  const places: [string, string][] = [
    ["", t.everything],
    [DEFAULT_SCOPE, t.defaultScope],
    ...projects.map(({ id, name }): [string, string] => [id, name]),
  ];
  const look = `<form method="post" action="${CLEANUP_PATH}" class="trash-fields">${hidden("csrf", csrf)}${hidden("intent", "preview")}<label>${e(t.lookFor)}<select name="project">${selectOptions(places, found?.project ?? "")}</select></label><button class="btn small">${e(t.look)}</button></form>`;
  return card(
    "drafts",
    t.drafts,
    t.draftsHelp,
    look + (found ? foundDrafts(found.result, found.project, texts) : ""),
  );
}

function foundDrafts(result: CleanupView, project: string, texts: Texts): string {
  const { t, csrf } = texts;
  const { files, bytes, kept, plan } = result;
  const staying = KEPT_REASONS.filter((reason) => kept[reason] > 0).map((reason) =>
    t.keptReasons[reason](kept[reason]),
  );
  const move = plan
    ? `<form method="post" action="${CLEANUP_PATH}">${hidden("csrf", csrf)}${hidden("intent", "run")}${hidden("project", project)}${hidden("plan", plan)}<button class="btn small">${e(t.moveAll(files.length))}</button></form>`
    : "";
  return `<h3>${e(files.length > 0 ? t.found(files.length, bytesText(bytes)) : t.foundNone)}</h3>
<ul class="trash-list">${files.map((f) => row(f.asset, `${t.reasons[f.reason]} · ${bytesText(f.bytes)} · ${dayText(f.asset.created_at)}`, texts, false)).join("\n")}</ul>
${staying.length > 0 ? `<p class="muted">${e(t.kept)} ${e(staying.join(", "))}.</p>` : ""}${result.more ? `<p>${e(t.foundMore)}</p>` : ""}${move}`;
}

function duplicates({ duplicates: d, page }: CleanupPageView, texts: Texts): string {
  const { t, csrf } = texts;
  const groups = d.groups.map(
    (group) =>
      `<h3>${e(t.copies(group.copies, bytesText(group.bytes), bytesText(group.extra_bytes)))}</h3><ul class="trash-list">${group.files.map((file) => row(file, dayText(file.created_at), texts, true)).join("\n")}</ul>`,
  );
  const link = (to: number, label: string) =>
    `<a class="btn secondary small" href="${CLEANUP_PATH}?page=${to}#duplicates">${e(label)}</a>`;
  const body =
    groups.length > 0
      ? `<form method="post" action="${TRASH_PATH}">${hidden("csrf", csrf)}${hidden("from", "cleanup")}${groups.join("\n")}<button class="btn small" name="intent" value="trash">${e(t.moveSelected)}</button></form>
<div class="pager">${page > 1 ? link(1, t.firstDuplicates) : ""}${d.next_page ? link(d.next_page, t.moreDuplicates) : ""}</div>`
      : `<p>${e(t.duplicatesNone)}</p>`;
  const unchecked =
    d.unchecked > 0 ? `<p class="muted small">${e(t.unchecked(d.unchecked))}</p>` : "";
  return card("duplicates", t.duplicates, t.duplicatesHelp, body + unchecked);
}

function missing({ check: { check, missing: lost } }: CleanupPageView, texts: Texts): string {
  const { t, csrf } = texts;
  const running = check?.state === "running";
  const state = !check
    ? t.neverChecked
    : running
      ? t.checking
      : check.state === "done"
        ? t.checked(`${timeText(Date.parse(check.updated_at))} UTC`)
        : t.checkFailed;
  const list =
    lost.total > 0
      ? `<p>${e(t.missingCount(lost.total))}</p><ul class="trash-list">${lost.files.map((file) => row(file, `${bytesText(file.bytes)} · ${dayText(file.created_at)}`, texts, false)).join("\n")}</ul>`
      : `<p>${e(t.missingNone)}</p>`;
  const start = running
    ? ""
    : `<form method="post" action="${CLEANUP_PATH}">${hidden("csrf", csrf)}${hidden("intent", "check")}<button class="btn secondary small">${e(t.check)}</button></form>`;
  return card(
    "missing",
    t.missing,
    t.missingHelp,
    `${list}<div class="trash-actions">${start}<span class="muted small">${e(state)}</span></div>`,
  );
}

function rules({ policies, projects }: CleanupPageView, { t, csrf }: Texts): string {
  const fields = (policy: PolicyView | undefined) =>
    `<label>${e(t.trashDays)}<input type="number" name="trash_days" min="1" max="${MAX_POLICY_DAYS}" inputmode="numeric" value="${policy?.trash_days ?? ""}"${policy ? " required" : ""}></label>
<label>${e(t.draftDays)}<input type="number" name="draft_days" min="1" max="${MAX_POLICY_DAYS}" inputmode="numeric" value="${policy?.draft_days ?? ""}" placeholder="${e(t.draftNever)}"></label>`;
  const form = (intent: string, body: string) =>
    `<form method="post" action="${CLEANUP_PATH}" class="trash-fields">${hidden("csrf", csrf)}${hidden("intent", intent)}${body}</form>`;
  const save = `<button class="btn small">${e(t.save)}</button>`;
  const set = policies.map((policy) => {
    const all = policy.scope === DEFAULT_SCOPE;
    const scope = hidden("scope", policy.scope);
    const reset = policy.inherited
      ? ""
      : form(
          "reset",
          `${scope}<button class="btn secondary small">${e(all ? t.resetDefault : t.reset)}</button>`,
        );
    return `<div class="trash-rule"><h3>${e(all ? t.rulesDefault : t.rulesFor(policy.project ?? policy.scope))}</h3>${form("rule", `${scope}${fields(policy)}${save}`)}${reset}</div>`;
  });
  const without = projects.filter(({ id }) => policies.every(({ scope }) => scope !== id));
  const [fallback] = policies;
  const add =
    without.length > 0
      ? `<div class="trash-rule"><h3>${e(t.addRules)}</h3>${form(
          "rule",
          `<label>${e(t.project)}<select name="scope">${selectOptions(
            without.map(({ id, name }): [string, string] => [id, name]),
            undefined,
          )}</select></label>${fields(fallback)}${save}`,
        )}</div>`
      : "";
  return card("rules", t.rules, t.rulesHelp, set.join("\n") + add);
}

export function cleanupPage(ctx: UsagePageContext, view: CleanupPageView): string {
  const { trash: t, library: m } = messagesFor(ctx.prefs.lang);
  const texts = { t, m, csrf: ctx.csrf };
  return usageShell(
    ctx,
    "library",
    {
      title: t.cleanupTitle,
      lede: t.cleanupLede,
      before: `<p><a href="${LIBRARY_PATH}">\u2190 ${e(t.toLibrary)}</a></p>`,
    },
    `<style>${STYLES}</style><div class="trash-page">${drafts(view, texts)}${duplicates(view, texts)}${missing(view, texts)}${rules(view, texts)}
<p><a href="${TRASH_PATH}">${e(t.title)}</a></p></div>`,
  );
}
