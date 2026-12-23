/** What the owner allows an AI model to do with the library, and its jobs. Links and forms only. */

import { escapeHtml } from "../http-responses.js";
import {
  AI_CONTENT,
  AI_ITEM_STATES,
  AI_LANGUAGES,
  AI_SKIPS,
  AI_WORKS,
} from "../library/ai-types.js";
import type { AiJobView, AiPreviewView, AiStatusView } from "../library/library-ai.js";
import { MEDIA_KINDS } from "../library/library-types.js";
import type { AiMessages } from "./i18n-ai-en.js";
import type { SearchMessages } from "./i18n-search-en.js";
import { type Lang, messagesFor } from "./i18n.js";
import { LIBRARY_PATH } from "./library-query.js";
import { count, money, timeText } from "./usage-format.js";
import { type UsagePageContext, hidden, selectOptions, usageShell } from "./usage-shell.js";

export const AI_PATH = `${LIBRARY_PATH}/ai`;
export const AI_PREVIEW_PATH = `${AI_PATH}/preview`;

/** The files a preview form asked for; every value is text of a form. */
export interface AiChoice {
  ids?: string;
  work?: string;
  kind?: string;
  project?: string;
  limit?: string;
  again?: string;
}
export const AI_CHOICES = ["work", "ids", "kind", "project", "limit", "again"] as const;

export interface AiPageView {
  status: AiStatusView;
  projects: { id: string; name: string }[];
  /** The one file that was chosen on its own page. */
  file?: { id: string; name: string };
  choice: AiChoice;
  preview?: AiPreviewView;
}

const e = escapeHtml;
const check = (name: string, value: string, label: string, on: boolean) =>
  `<label class="ai-check"><input type="checkbox" name="${name}" value="${e(value)}"${on ? " checked" : ""}> ${e(label)}</label>`;

function settingsCard(
  { status, projects }: AiPageView,
  csrf: string,
  t: AiMessages,
  s: SearchMessages,
): string {
  const { settings, month } = status;
  const models = status.models.map(({ provider, model, image }): [string, string] => [
    `${provider}/${model}`,
    image ? model : `${model} (${t.noImages})`,
  ]);
  const chosen = `${settings.provider}/${settings.model}`;
  if (!models.some(([value]) => value === chosen)) models.push([chosen, settings.model]);
  const spent =
    month.committed_usd === null
      ? t.monthUnknown
      : t.month(money(month.committed_usd), money(month.limit_usd));
  const key = status.key_saved
    ? ""
    : `<p class="unknown">${e(t.noKey)} <a href="/dashboard#provider-keys">${e(t.addKey)}</a></p>`;
  const excluded = projects.map(({ id, name }) =>
    check("exclude_projects", id, name, settings.exclude_projects.includes(id)),
  );
  return `<section class="card" id="settings"><h2>${e(t.settings)}</h2><p class="card-intro">${e(t.settingsHelp(status.sends_to))}</p>${key}
<form method="post" action="${AI_PATH}">${hidden("csrf", csrf)}${hidden("intent", "settings")}
${check("enabled", "true", t.enabled, settings.enabled)}
${check("semantic_search", "true", s.allow, settings.semantic_search)}<p class="muted small">${e(s.allowHelp)}</p>
<fieldset><legend>${e(t.content)}</legend>${AI_CONTENT.map((kind) => check("content", kind, t.contents[kind], settings.content.includes(kind))).join("")}</fieldset>
<div class="form-grid"><label>${e(t.model)}<select name="model">${selectOptions(models, chosen)}</select></label>
<label>${e(s.model)}<select name="embedding_model" aria-describedby="search-model-help">${selectOptions(
    status.search.models.map(({ model }) => [model, model] as const),
    settings.embedding_model,
  )}</select></label>
<label>${e(t.language)}<select name="language">${selectOptions(
    AI_LANGUAGES.map((lang) => [lang, t.languages[lang]] as const),
    settings.language,
  )}</select></label>
<label>${e(t.budget)}<input type="text" inputmode="decimal" name="monthly_budget_usd" value="${settings.monthly_budget_usd}" required></label>
<label>${e(t.batch)}<input type="number" name="batch_size" min="1" max="500" value="${settings.batch_size}" required></label></div>
<p class="muted small" id="search-model-help">${e(s.model)}: ${e(s.modelHelp)}</p>
${excluded.length ? `<fieldset><legend>${e(t.excluded)}</legend>${excluded.join("")}</fieldset>` : ""}
<button class="btn small">${e(t.save)}</button></form><p class="muted">${e(spent)}</p></section>`;
}

function chooseCard(view: AiPageView, csrf: string, t: AiMessages, lang: Lang): string {
  const { file, choice, projects, status } = view;
  const { library, search: s } = messagesFor(lang);
  const { kinds } = library;
  const work = `<div class="form-grid ai-work"><label>${e(s.what)}<select name="work">${selectOptions(
    AI_WORKS.map((name) => [name, s.works[name]] as const),
    choice.work,
  )}</select></label></div>`;
  const what = file
    ? `<p>${e(t.oneFile(file.name))} · <a href="${AI_PATH}">${e(t.allFiles)}</a></p>${hidden("ids", file.id)}`
    : `<div class="form-grid"><label>${e(t.kind)}<select name="kind">${selectOptions([["", t.anyKind], ...MEDIA_KINDS.map((kind) => [kind, kinds[kind]] as const)], choice.kind)}</select></label>
<label>${e(t.project)}<select name="project">${selectOptions([["", t.anyProject], ...projects.map(({ id, name }) => [id, name] as const)], choice.project)}</select></label>
<label>${e(t.limit)}<input type="number" name="limit" min="1" max="500" value="${e(choice.limit ?? String(status.settings.batch_size))}"></label></div>`;
  return `<section class="card" id="describe"><h2>${e(t.describe)}</h2><p class="card-intro">${e(t.describeHelp)}</p>
<form method="post" action="${AI_PREVIEW_PATH}#preview">${hidden("csrf", csrf)}${work}${what}${check("again", "true", t.again, choice.again === "true")}<button class="btn small">${e(t.preview)}</button></form>
${view.preview ? previewPart(view.preview, choice, csrf, t) : ""}</section>`;
}

function previewPart(p: AiPreviewView, choice: AiChoice, csrf: string, t: AiMessages): string {
  const { expected_usd: expected, highest_usd: highest, rate } = p.estimate;
  const lines = [
    t.sends(count(p.files), count(p.images), p.sends_to),
    ...(p.more ? [t.more] : []),
    ...(highest === null || p.files === 0
      ? []
      : [t.estimate(expected === null ? "?" : money(expected), `$${highest}`)]),
  ];
  const left = AI_SKIPS.flatMap((name) => {
    const n = p.skipped[name];
    return n ? [`<li>${e(t.skipped[name](count(n)))}</li>`] : [];
  });
  const source = rate
    ? `<p class="muted"><a href="${e(rate.source)}" target="_blank" rel="noopener">${e(t.rate(rate.checked))}</a></p>`
    : "";
  const sample = p.sample
    ? `<details><summary>${e(t.sample(p.sample.name))}</summary><pre class="ai-sample" tabindex="0">${e(p.sample.text)}</pre>${p.sample.image ? `<p class="muted">${e(t.withPicture)}</p>` : ""}</details>`
    : "";
  const fields = AI_CHOICES.map((name) => (choice[name] ? hidden(name, choice[name]) : ""));
  const start = p.can_start
    ? `<form method="post" action="${AI_PATH}">${hidden("csrf", csrf)}${hidden("intent", "start")}${fields.join("")}<div class="form-grid"><label>${e(t.maxUsd)}<input type="text" inputmode="decimal" name="max_usd" value="${highest}" required></label></div><button class="btn small">${e(t.start)}</button></form>`
    : `<ul>${p.blocked_by.map((why) => `<li class="unknown">${e(t.blocked[why])}</li>`).join("")}</ul>`;
  return `<div class="notice" id="preview" role="status"><strong>${e(t.previewTitle)}</strong>${lines.map((line) => `<p>${e(line)}</p>`).join("")}${left.length ? `<ul>${left.join("")}</ul>` : ""}${source}${sample}${start}</div>`;
}

/** Which buttons a job has. */
function actionsOf({ state, reason, counts }: AiJobView) {
  if (state === "running") return ["pause", "cancel"] as const;
  if (state === "paused") return ["resume", "cancel"] as const;
  const rest = counts.failed + counts.uncertain + (reason === "you" ? counts.canceled : 0);
  return rest > 0 ? (["retry"] as const) : [];
}

function jobItem(job: AiJobView, csrf: string, t: AiMessages, s: SearchMessages): string {
  const badge = { running: "", paused: " unknown", done: " ok", canceled: "" }[job.state];
  const started = timeText(Date.parse(job.created_at));
  const facts = [s.works[job.work], job.model, t.upTo(money(job.max_usd))];
  const found = AI_ITEM_STATES.filter((name) => job.counts[name] > 0).map(
    (name) =>
      `<li${name === "failed" || name === "uncertain" ? ' class="unknown"' : ""}>${e(t.items[name](count(job.counts[name])))}</li>`,
  );
  const why = job.reason && job.state !== "done" ? t.reasons[job.reason] : "";
  const buttons = actionsOf(job).map(
    (action) =>
      `<button class="btn ${action === "cancel" ? "danger" : "secondary"} small" name="action" value="${action}" aria-label="${e(`${t.actions[action]}: ${started}`)}">${e(t.actions[action])}</button>`,
  );
  return `<div class="budget"><div class="row spread"><strong>${e(started)}</strong><span class="badge${badge}">${e(t.states[job.state])}</span></div><p class="muted">${e(facts.join(" · "))}</p>${why ? `<p>${e(why)}</p>` : ""}<ul>${found.join("")}</ul>${buttons.length ? `<form method="post" action="${AI_PATH}">${hidden("csrf", csrf)}${hidden("intent", "control")}${hidden("id", job.id)}<div class="row">${buttons.join("")}</div></form>` : ""}</div>`;
}

const STYLES = `
.ai fieldset{margin:var(--mx-space-3) 0;padding:0;border:0;min-width:0}
.ai legend{padding:0;font-size:var(--mx-text-sm);color:var(--mx-text-muted)}
.ai .ai-check{display:flex;gap:var(--mx-space-2);align-items:center;min-height:32px}
.ai .budget p,.ai .budget ul,.ai .notice p,.ai .notice ul,.ai .notice form,.ai .notice details{margin:var(--mx-space-2) 0 0}
.ai form+.muted,.ai .budget form{margin-top:var(--mx-space-3)}
.ai .notice{margin:var(--mx-space-4) 0 0}
.ai .ai-work{grid-template-columns:minmax(0,360px)}
.ai-sample{white-space:pre-wrap;overflow-wrap:anywhere;margin:var(--mx-space-2) 0 0;max-height:320px;overflow:auto}
`;

export function libraryAiPage(ctx: UsagePageContext, view: AiPageView | null): string {
  const { csrf, prefs } = ctx;
  const { ai: t, search: s } = messagesFor(prefs.lang);
  const before = `<p><a href="${LIBRARY_PATH}">\u2190 ${e(t.back)}</a></p>`;
  const jobs = view?.status.jobs.map((job) => jobItem(job, csrf, t, s)) ?? [];
  return usageShell(
    ctx,
    "library",
    { title: t.title, lede: t.lede, before },
    view
      ? `<style>${STYLES}</style><div class="ai">${settingsCard(view, csrf, t, s)}
${chooseCard(view, csrf, t, prefs.lang)}
<section class="card" id="jobs"><h2>${e(t.jobs)}</h2><p class="muted">${e(jobs.length ? t.reload : t.noJobs)}</p>${jobs.join("")}</section>
<section class="card" id="clear"><h2>${e(t.clear)}</h2><p>${e(t.clearHelp)}</p><form method="post" action="${AI_PATH}">${hidden("csrf", csrf)}${hidden("intent", "clear")}<button class="btn danger small">${e(t.clearButton)}</button></form></section></div>`
      : "",
  );
}
