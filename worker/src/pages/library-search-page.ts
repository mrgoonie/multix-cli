/** Finding files by meaning, and files like another one. Links and forms only. */

import { escapeHtml } from "../http-responses.js";
import { MAX_SEARCH_CHARS } from "../library/embedding.js";
import type { AiStatusView } from "../library/library-ai.js";
import type { SearchView, SimilarView } from "../library/library-search.js";
import { MEDIA_KINDS } from "../library/library-types.js";
import type { AssetView } from "../library/library-views.js";
import type { SearchMessages } from "./i18n-search-en.js";
import { messagesFor } from "./i18n.js";
import { AI_PATH } from "./library-ai-page.js";
import { thumbnail } from "./library-items.js";
import { LIBRARY_PATH } from "./library-query.js";
import { LIBRARY_STYLES } from "./library-styles.js";
import { bytesText, count, timeText } from "./usage-format.js";
import { type UsagePageContext, hidden, selectOptions, usageShell } from "./usage-shell.js";

export const SEARCH_PATH = `${LIBRARY_PATH}/search`;
export const similarHref = (id: string): string => `${SEARCH_PATH}?file=${encodeURIComponent(id)}`;

/** What the form asked for; every value is text. */
export interface SearchChoice {
  q?: string;
  kind?: string;
  project?: string;
}
export const SEARCH_CHOICES = ["q", "kind", "project"] as const;

export interface SearchPageView {
  status: AiStatusView;
  projects: { id: string; name: string }[];
  choice: SearchChoice;
  answer?: SearchView;
}

const e = escapeHtml;
const STYLES = `${LIBRARY_STYLES}
.found{list-style:none;margin:var(--mx-space-3) 0 0;padding:0;display:grid;gap:var(--mx-space-2)}
.found>li{display:flex;gap:var(--mx-space-3);align-items:center;margin:0;min-width:0}
.found .lib-thumb{flex:none;width:52px}.found .lib-type{font-size:10px}
.found>li>div{min-width:0;flex:1 1 0}.found p{margin:0;overflow-wrap:anywhere}
.find-form{display:grid;gap:var(--mx-space-3);justify-items:start}.find-form>.form-grid{width:100%;margin:0}.form-grid.wide{grid-template-columns:minmax(0,1fr)}
.find-form .btn{min-height:40px}.find p{margin:var(--mx-space-2) 0 0}
`;

function fileList(files: { asset: AssetView; note?: string }[], ctx: UsagePageContext): string {
  const m = messagesFor(ctx.prefs.lang).library;
  const items = files.map(({ asset, note }) => {
    const day = timeText(Date.parse(asset.created_at)).slice(0, 10);
    const facts = [m.kindOne[asset.kind], bytesText(asset.bytes), day, note].filter(Boolean);
    return `<li>${thumbnail(asset, m)}<div><p><a href="${LIBRARY_PATH}?file=${asset.id}"><strong>${e(asset.name)}</strong></a></p><p class="muted small">${facts.map((fact) => e(fact as string)).join(" · ")}</p></div></li>`;
  });
  return `<ul class="found">${items.join("\n")}</ul>`;
}

const page = (ctx: UsagePageContext, title: string, lede: string, body: string): string => {
  const t = messagesFor(ctx.prefs.lang).search;
  const before = `<p><a href="${LIBRARY_PATH}">\u2190 ${e(t.back)}</a></p>`;
  return usageShell(
    ctx,
    "library",
    { title, lede, before },
    `<style>${STYLES}</style><div class="find">${body}</div>`,
  );
};

function results(answer: SearchView, ctx: UsagePageContext, t: SearchMessages): string {
  const { fallback, results: found, by } = answer;
  const why = fallback ? `<p class="unknown">${e(t.fallback[fallback.reason])}</p>` : "";
  const list = found.length
    ? `<p class="muted">${e(t.resultsHelp)}</p>${fileList(
        found.map(({ asset, words }) => ({
          asset,
          note: by === "words" ? undefined : words ? t.allWords : t.close,
        })),
        ctx,
      )}`
    : `<p>${e(t.none)}</p>`;
  return `<section class="card" id="results" aria-labelledby="results-title"><h2 id="results-title">${e(t.results)}</h2>${why}${list}</section>`;
}

export function searchPage(ctx: UsagePageContext, view: SearchPageView | null): string {
  const { search: t, library, ai } = messagesFor(ctx.prefs.lang);
  if (!view) return page(ctx, t.title, t.lede, "");
  const { choice, projects, answer } = view;
  const { enabled, sends_to, prepared, files } = view.status.search;
  const state = enabled
    ? `<p class="muted">${e(t.sendsTo(sends_to))}</p><p class="muted">${e(t.coverage(count(prepared), count(files)))}${prepared < files ? ` <a href="${AI_PATH}?work=embed#describe">${e(t.prepare)}</a>` : ""}</p>`
    : `<p><strong>${e(t.offTitle)}.</strong> ${e(t.offHelp)} <a href="${AI_PATH}#settings">${e(t.turnOn)}</a></p>`;
  return page(
    ctx,
    t.title,
    t.lede,
    `<section class="card"><form method="post" action="${SEARCH_PATH}#results" class="find-form" role="search">${hidden("csrf", ctx.csrf)}
<div class="form-grid wide"><label>${e(t.query)}<input type="text" name="q" enterkeyhint="search" value="${e(choice.q ?? "")}" maxlength="${MAX_SEARCH_CHARS}" placeholder="${e(t.example)}" required></label></div>
<div class="form-grid"><label>${e(ai.kind)}<select name="kind">${selectOptions([["", ai.anyKind], ...MEDIA_KINDS.map((kind) => [kind, library.kinds[kind]] as const)], choice.kind)}</select></label>
<label>${e(ai.project)}<select name="project">${selectOptions([["", ai.anyProject], ...projects.map(({ id, name }) => [id, name] as const)], choice.project)}</select></label></div>
<button class="btn">${e(t.go)}</button></form>${state}</section>
${answer ? results(answer, ctx, t) : ""}`,
  );
}

/** Copies are certain and similar files a guess, so they never share a list. */
export function similarPage(ctx: UsagePageContext, name: string, view: SimilarView): string {
  const t = messagesFor(ctx.prefs.lang).search;
  const copies = view.copies.length
    ? `<section class="card"><h2>${e(t.copies)}</h2><p class="muted">${e(t.copiesHelp)}</p>${fileList(
        view.copies.map((asset) => ({ asset })),
        ctx,
      )}</section>`
    : "";
  const fix =
    view.problem === "off"
      ? `<a href="${AI_PATH}#settings">${e(t.turnOn)}</a>`
      : `<a href="${AI_PATH}?file=${view.id}&amp;work=embed#describe">${e(t.prepare)}</a>`;
  const similar = view.problem
    ? `<p>${e(t.problems[view.problem])} ${fix}</p>`
    : view.similar.length
      ? `<p class="muted">${e(t.similarHelp)}</p>${fileList(view.similar, ctx)}`
      : `<p>${e(t.noSimilar)}</p>`;
  return page(
    ctx,
    t.similarTitle(name),
    t.similarLede,
    `${copies}<section class="card"><h2>${e(t.similar)}</h2>${similar}</section>`,
  );
}
