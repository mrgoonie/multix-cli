/**
 * The prompt library tab: the list with its filters, one entry and the delete
 * confirmation. Links and forms only; the only script is the copy buttons'.
 * Every stored string is untrusted and goes through escapeHtml(); only https
 * links become anchors.
 */

import type { RenderedPrompt } from "../../../src/prompts/render.js";
import type { PromptEntry, PromptRecipe } from "../../../src/prompts/types.js";
import { PROMPT_KINDS, PROMPT_MODALITIES } from "../../../src/prompts/types.js";
import { escapeHtml } from "../http-responses.js";
import { parseAssetId } from "../library/library-views.js";
import { copyBlock } from "./copy-button.js";
import type { PromptMessages } from "./i18n-prompts-en.js";
import { messagesFor } from "./i18n.js";
import { LIBRARY_PATH } from "./library-query.js";
import { timeText } from "./usage-format.js";
import { type UsagePageContext, hidden, selectOptions, usageShell } from "./usage-shell.js";

export const PROMPTS_PATH = "/dashboard/prompts";
export const promptHref = (id: string): string => `${PROMPTS_PATH}/${encodeURIComponent(id)}`;

/** The filters of the list's URL, in the order of the form. `limit` is not one. */
export const PROMPT_PAGE_FILTERS = [
  "q",
  "kind",
  "modality",
  "style",
  "use_case",
  "technique",
  "mood",
  "model",
  "tag",
  "platform",
] as const;
export type PromptPageFilter = Partial<
  Record<(typeof PROMPT_PAGE_FILTERS)[number] | "offset", string>
>;

export interface PromptListView {
  filter: PromptPageFilter;
  /** Null when the search could not be run. */
  found: { prompts: PromptEntry[]; total: number; next_offset: number | null } | null;
  pageSize: number;
}

export interface PromptEntryView {
  entry: PromptEntry;
  /** What the fill form was sent with, and what came of it. */
  values?: { target?: string; vars: Record<string, string> };
  rendered?: RenderedPrompt;
}

const e = escapeHtml;
const STYLES = `
.pl{min-width:0}
.pl-form{display:grid;gap:var(--mx-space-3)}
.pl-form .form-grid{margin:0}
.pl-actions{display:flex;flex-wrap:wrap;gap:var(--mx-space-3);align-items:center}
.pl-actions .btn,.pl .btn{min-height:40px}
.pl-list{list-style:none;margin:0 0 var(--mx-space-4);padding:0;display:grid;gap:var(--mx-space-3)}
.pl-list>li{margin:0;min-width:0}
.pl-list h3{margin:0 0 var(--mx-space-2)}
.pl-list p{margin:0 0 var(--mx-space-2)}
.pl-chips{display:flex;flex-wrap:wrap;gap:var(--mx-space-2);list-style:none;margin:0;padding:0}
.pl-chips a,.pl-chips span{display:inline-flex;align-items:center;min-height:32px;padding:2px 12px;border:1px solid var(--mx-line-strong);border-radius:var(--mx-radius-pill);font-size:var(--mx-text-xs);color:var(--mx-text-muted);text-decoration:none;white-space:normal}
.pl-chips a:hover{color:var(--mx-text);border-color:var(--mx-text-muted)}
.pl-text{white-space:pre-wrap}
.pl h3{margin:var(--mx-space-4) 0 var(--mx-space-2)}
.pl h2+h3{margin-top:0}
.pl .copy-wrap>pre{max-height:24rem;overflow:auto}
.pl-check{display:flex;gap:var(--mx-space-2);align-items:center;min-height:40px}
.pl-check input{width:18px;height:18px;margin:0;accent-color:var(--mx-text)}
.pl details>summary{min-height:40px;line-height:40px}
`;

const messages = (ctx: UsagePageContext): PromptMessages => messagesFor(ctx.prefs.lang).prompts;

export function listHref(filter: PromptPageFilter): string {
  const params = new URLSearchParams();
  for (const name of [...PROMPT_PAGE_FILTERS, "offset"] as const) {
    const value = filter[name];
    if (value) params.set(name, value);
  }
  const query = params.toString();
  return query ? `${PROMPTS_PATH}?${query}` : PROMPTS_PATH;
}

const httpsLink = (value: string): boolean => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

/** An https address as a link, anything else as plain text. */
const linkOrText = (value: string): string =>
  httpsLink(value)
    ? `<a href="${e(value)}" rel="noopener noreferrer nofollow" target="_blank">${e(value)}</a>`
    : e(value);

const facts = (rows: (readonly [string, string | undefined])[]): string => {
  const list = rows
    .filter((row): row is readonly [string, string] => Boolean(row[1]))
    .map(([label, html]) => `<dt>${e(label)}</dt><dd>${html}</dd>`);
  return list.length ? `<dl class="facts">${list.join("")}</dl>` : "";
};

/** Kind, modality and every facet and tag, each a link to the list filtered by it. */
function chips(recipe: PromptRecipe, t: PromptMessages): string {
  const one = (filter: PromptPageFilter, label: string) =>
    `<li><a href="${e(listHref(filter))}">${e(label)}</a></li>`;
  const { facets } = recipe;
  const items = [
    one({ modality: recipe.modality }, t.modalities[recipe.modality]),
    one({ kind: recipe.kind }, t.kinds[recipe.kind]),
    ...(
      [
        ["style", facets.styles],
        ["use_case", facets.use_cases],
        ["technique", facets.techniques],
        ["mood", facets.moods],
        ["tag", recipe.tags],
      ] as const
    ).flatMap(([name, values]) =>
      values.map((value) => one({ [name]: value }, `${t.filters[name]}: ${value}`)),
    ),
  ];
  return `<ul class="pl-chips" aria-label="${e(t.labels)}">${items.join("")}</ul>`;
}

/** Suggestions for the free-text filters, from the entries on this page. */
function suggestions(entries: PromptEntry[]): string {
  const of = (name: string, pick: (recipe: PromptRecipe) => (string | undefined)[]) => {
    const values = [...new Set(entries.flatMap(({ recipe }) => pick(recipe)))].filter(Boolean);
    return `<datalist id="pl-${name}">${values.map((v) => `<option value="${e(v as string)}"></option>`).join("")}</datalist>`;
  };
  return [
    of("style", (r) => r.facets.styles),
    of("use_case", (r) => r.facets.use_cases),
    of("technique", (r) => r.facets.techniques),
    of("mood", (r) => r.facets.moods),
    of("model", (r) => r.models),
    of("tag", (r) => r.tags),
    of("platform", (r) => [r.source.platform?.toLowerCase()]),
  ].join("");
}

function filterForm(view: PromptListView, t: PromptMessages): string {
  const { filter } = view;
  const select = (
    name: "kind" | "modality",
    label: string,
    any: string,
    values: readonly string[],
    names: Record<string, string>,
  ) =>
    `<label>${e(label)}<select name="${name}">${selectOptions([["", any], ...values.map((v) => [v, names[v] as string] as const)], filter[name])}</select></label>`;
  const extra = ["style", "use_case", "technique", "mood", "model", "tag", "platform"] as const;
  const open = extra.some((name) => filter[name]) ? " open" : "";
  const inputs = extra
    .map(
      (name) =>
        `<label>${e(t.filters[name])}<input type="text" name="${name}" value="${e(filter[name] ?? "")}" maxlength="${name === "model" ? 120 : 80}" list="pl-${name}" autocomplete="off" autocapitalize="off"></label>`,
    )
    .join("");
  const clear = PROMPT_PAGE_FILTERS.some((name) => filter[name])
    ? `<a href="${PROMPTS_PATH}">${e(t.clear)}</a>`
    : "";
  return `<section class="card"><form method="get" action="${PROMPTS_PATH}" class="pl-form" role="search">
<div class="form-grid"><label>${e(t.searchLabel)}<input type="search" name="q" value="${e(filter.q ?? "")}" maxlength="200"></label>
${select("modality", t.modality, t.anyModality, PROMPT_MODALITIES, t.modalities)}
${select("kind", t.kind, t.anyKind, PROMPT_KINDS, t.kinds)}</div>
<details${open}><summary>${e(t.more)}</summary><div class="form-grid">${inputs}</div></details>
<div class="pl-actions"><button class="btn">${e(t.go)}</button>${clear}</div></form>${suggestions(view.found?.prompts ?? [])}</section>`;
}

function listResults(view: PromptListView, t: PromptMessages): string {
  const { found, filter, pageSize } = view;
  if (!found) return "";
  const filtered = PROMPT_PAGE_FILTERS.some((name) => filter[name]);
  if (found.total === 0) {
    const [title, help] = filtered ? [t.noMatchTitle, t.noMatchHelp] : [t.emptyTitle, t.emptyHelp];
    return `<section class="card"><h2>${e(title)}</h2><p class="muted">${e(help)}</p></section>`;
  }
  const items = found.prompts.map(({ id, recipe, updated_at }) => {
    const summary = recipe.summary ? `<p class="muted">${e(recipe.summary)}</p>` : "";
    return `<li class="card"><h3><a href="${promptHref(id)}">${e(recipe.title)}</a></h3>${summary}${chips(recipe, t)}<p class="muted small">${e(t.updated)} ${timeText(Date.parse(updated_at))}</p></li>`;
  });
  const offset = Number(filter.offset) || 0;
  const turn = (to: number, label: string, rel: string) =>
    `<a class="btn secondary small" rel="${rel}" href="${e(listHref({ ...filter, offset: to ? String(to) : undefined }))}">${e(label)}</a>`;
  const pager = [
    offset > 0 && items.length === 0 ? turn(0, t.first, "first") : "",
    offset > 0 && items.length > 0 ? turn(Math.max(0, offset - pageSize), t.previous, "prev") : "",
    found.next_offset === null ? "" : turn(found.next_offset, t.next, "next"),
  ].join("");
  const list = items.length
    ? `<ul class="pl-list">${items.join("\n")}</ul>`
    : `<p class="muted">${e(t.noPage)}</p>`;
  return `<section aria-labelledby="pl-results"><h2 id="pl-results">${e(t.results)} <span class="muted small">${e(t.total(found.total))}</span></h2>${list}${pager ? `<nav class="pager" aria-label="${e(t.pages)}">${pager}</nav>` : ""}</section>`;
}

const shell = (
  ctx: UsagePageContext,
  heading: { title: string; lede?: string; back?: boolean },
  body: string,
): string => {
  const t = messages(ctx);
  const before = heading.back ? `<p><a href="${PROMPTS_PATH}">← ${e(t.back)}</a></p>` : undefined;
  return usageShell(
    ctx,
    "prompts",
    { title: heading.title, lede: heading.lede, before },
    `<style>${STYLES}</style><div class="pl">${body}</div>`,
  );
};

export function promptListPage(ctx: UsagePageContext, view: PromptListView): string {
  const t = messages(ctx);
  return shell(
    ctx,
    { title: t.title, lede: t.lede },
    `${filterForm(view, t)}${listResults(view, t)}`,
  );
}

/** Only the reason, when there is nothing else to show. */
export function promptProblemPage(ctx: UsagePageContext, back: boolean): string {
  return shell(ctx, { title: messages(ctx).title, back }, "");
}

const card = (id: string, title: string, body: string): string =>
  `<section class="card" aria-labelledby="${id}"><h2 id="${id}">${e(title)}</h2>${body}</section>`;

const targetName = (target: string, t: PromptMessages) =>
  target === "generic" ? t.generic : target;

function promptBlocks(recipe: PromptRecipe, t: PromptMessages, ctx: UsagePageContext): string {
  const { lang } = ctx.prefs;
  return recipe.prompts
    .map(({ target, prompt, negative, params }) => {
      const name = targetName(target, t);
      const without = negative
        ? `<p class="muted small">${e(t.negative)}</p>${copyBlock(negative, t.negativeFor(name), lang)}`
        : "";
      const given = params
        ? `<p class="muted small">${e(t.params)}</p>${facts(Object.entries(params).map(([k, v]) => [k, e(v)] as const))}`
        : "";
      return `<h3>${e(name)}</h3>${copyBlock(prompt, t.promptFor(name), lang)}${without}${given}`;
    })
    .join("");
}

function fillForm(view: PromptEntryView, t: PromptMessages, ctx: UsagePageContext): string {
  const { id, recipe } = view.entry;
  if (recipe.variables.length === 0) return "";
  const { values, rendered } = view;
  const fields = recipe.variables
    .map(({ name, description, default: fallback }) => {
      const label = description ? `${name}: ${description}` : name;
      return `<label>${e(label)}<input type="text" name="var_${e(name)}" value="${e(values?.vars[name] ?? "")}" placeholder="${e(fallback)}" maxlength="4000" autocomplete="off"></label>`;
    })
    .join("");
  const targets =
    recipe.prompts.length > 1
      ? `<label>${e(t.target)}<select name="target">${selectOptions(
          recipe.prompts.map(({ target }) => [target, targetName(target, t)] as const),
          values?.target ?? "generic",
        )}</select></label>`
      : "";
  let result = "";
  if (rendered) {
    const missing = rendered.missing.length
      ? `<p class="unknown">${e(t.missing(rendered.missing.join(", ")))}</p>`
      : "";
    const negative = rendered.negative
      ? `<p class="muted small">${e(t.negative)}</p>${copyBlock(rendered.negative, t.renderedNegative, ctx.prefs.lang)}`
      : "";
    result = `<div id="filled" role="status"><h3>${e(t.rendered)} · ${e(targetName(rendered.target, t))}</h3>${missing}${copyBlock(rendered.prompt, t.rendered, ctx.prefs.lang)}${negative}</div>`;
  }
  return card(
    "pl-fill",
    t.fill,
    `<p class="muted small">${e(t.fillHelp)}</p><form method="post" action="${promptHref(id)}#filled" class="pl-form">${hidden("csrf", ctx.csrf)}${hidden("intent", "render")}<div class="form-grid">${targets}${fields}</div><div class="pl-actions"><button class="btn">${e(t.render)}</button></div></form>${result}`,
  );
}

function examples(list: string[], t: PromptMessages): string {
  if (list.length === 0) return "";
  let files = 0;
  const items = list.map((example) => {
    const asset = example.startsWith("multix:") ? parseAssetId(example) : null;
    return asset
      ? `<li><a href="${LIBRARY_PATH}?file=${encodeURIComponent(asset)}">${e(t.libraryFile(++files))}</a></li>`
      : `<li>${linkOrText(example)}</li>`;
  });
  return card("pl-examples", t.examples, `<ul>${items.join("")}</ul>`);
}

export function promptEntryPage(ctx: UsagePageContext, view: PromptEntryView): string {
  const t = messages(ctx);
  const { entry } = view;
  const { id, recipe } = entry;
  const { source, style, generation } = recipe;

  const about = `<section class="card">${chips(recipe, t)}<div style="margin-top:var(--mx-space-4)">${facts(
    [
      [t.models, recipe.models.map(e).join(", ")],
      [t.language, e(recipe.language)],
      [t.updated, timeText(Date.parse(entry.updated_at))],
      [t.madeWith, generation ? e(generation.model) : undefined],
    ],
  )}</div></section>`;

  const styleRows = facts(
    (Object.keys(t.styleFields) as (keyof typeof t.styleFields)[]).map((name) => {
      const value = style[name];
      return [t.styleFields[name], value && e(Array.isArray(value) ? value.join(", ") : value)];
    }),
  );
  const published = recipe.source_prompt
    ? card(
        "pl-published",
        t.sourcePrompt,
        `<p class="muted small">${e(t.sourcePromptHelp)}</p>${copyBlock(recipe.source_prompt, t.sourcePrompt, ctx.prefs.lang)}`,
      )
    : "";
  const from = card(
    "pl-source",
    t.source,
    facts([
      [t.sourceType, e(t.sourceTypes[source.type])],
      [t.author, source.author && e(source.author)],
      [t.platform, source.platform && e(source.platform)],
      [t.sourceTitle, source.title && e(source.title)],
      [t.sourceLink, source.url && linkOrText(source.url)],
      [t.fetched, e(source.fetched_at)],
    ]),
  );
  const change = `<section class="card"><details><summary>${e(t.edit)}</summary><form method="post" action="${promptHref(id)}" class="pl-form">${hidden("csrf", ctx.csrf)}${hidden("intent", "edit")}<div class="form-grid wide"><label>${e(t.titleField)}<input type="text" name="title" value="${e(recipe.title)}" maxlength="160" required></label><label>${e(t.tagsField)}<input type="text" name="tags" value="${e(recipe.tags.join(", "))}" maxlength="1200" autocomplete="off"></label></div><div class="pl-actions"><button class="btn">${e(t.save)}</button></div></form></details>
<p><a href="${promptHref(id)}?confirm=delete">${e(t.delete)}</a></p></section>`;

  return shell(
    ctx,
    { title: recipe.title, lede: recipe.summary || undefined, back: true },
    `${about}${card("pl-prompts", t.prompts, promptBlocks(recipe, t, ctx))}${fillForm(view, t, ctx)}${styleRows ? card("pl-style", t.style, styleRows) : ""}${published}${examples(entry.examples, t)}${from}${change}`,
  );
}

export function promptDeletePage(ctx: UsagePageContext, entry: PromptEntry): string {
  const t = messages(ctx);
  const { id, recipe } = entry;
  return shell(
    ctx,
    { title: t.confirmTitle, back: true },
    `<section class="card"><p>${e(t.confirmHelp(recipe.title))}</p><form method="post" action="${promptHref(id)}" class="pl-form">${hidden("csrf", ctx.csrf)}${hidden("intent", "delete")}<label class="pl-check"><input type="checkbox" name="confirm" value="true" required> ${e(t.confirm)}</label><div class="pl-actions"><button class="btn danger">${e(t.deleteNow)}</button><a class="btn secondary" href="${promptHref(id)}">${e(t.cancel)}</a></div></form></section>`,
  );
}
