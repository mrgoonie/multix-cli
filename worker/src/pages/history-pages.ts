/** How a file was made and used, its versions, and two files side by side. Links and forms only. */

import { escapeHtml } from "../http-responses.js";
import type { FileCosts } from "../library/cost-report.js";
import type { LibraryLineage } from "../library/library-lineage.js";
import type { AssetView } from "../library/library-views.js";
import type { RunView } from "../library/lineage-views.js";
import { MAX_THUMBNAIL_BYTES, previewOf } from "../library/preview-types.js";
import type { HistoryMessages } from "./i18n-history-en.js";
import { type Messages, messagesFor } from "./i18n.js";
import { fileCostHtml } from "./library-costs-page.js";
import { typeLabel } from "./library-items.js";
import { LIBRARY_PATH, previewPath } from "./library-query.js";
import { LIBRARY_STYLES } from "./library-styles.js";
import { RUN_STYLES } from "./run-styles.js";
import { money, timeText } from "./usage-format.js";
import { type UsagePageContext, hidden, usageShell } from "./usage-shell.js";

export const COMPARE_PATH = `${LIBRARY_PATH}/compare`;
export const VERSION_PATH = `${LIBRARY_PATH}/version`;

export const historyHref = (id: string, version?: number): string =>
  `${LIBRARY_PATH}/${id}/history${version ? `?version=${version}` : ""}`;
/** The form that makes a version again (run-dashboard-routes.ts). */
export const againHref = (id: string, version: number): string =>
  `${LIBRARY_PATH}/run?again=${encodeURIComponent(`${id}@${version}`)}`;
const compareHref = (a: string, b: string) => `${COMPARE_PATH}?${new URLSearchParams({ a, b })}`;

const STYLES = `
.hist-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,190px),1fr));gap:var(--mx-space-3);list-style:none;margin:0;padding:0}
.hist-grid>li,.hist-side{display:grid;gap:var(--mx-space-2);align-content:start;min-width:0}
.hist-grid p,.hist-side p{margin:0}
.hist-grid a:not(.btn),.hist-run a{overflow-wrap:anywhere}
.hist-run{margin:0 0 var(--mx-space-4)}
.hist-run h3{margin:0;overflow-wrap:anywhere}
.hist-run blockquote{margin:var(--mx-space-2) 0;padding-left:var(--mx-space-3);border-left:2px solid var(--mx-line-strong);white-space:pre-wrap;overflow-wrap:anywhere}
.hist-run ul{margin:var(--mx-space-1) 0 var(--mx-space-3);padding-left:var(--mx-space-5)}
.hist-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--mx-space-4);margin-bottom:var(--mx-space-5)}
.hist-page h2{margin-top:var(--mx-space-6)}
.hist-media{display:grid;place-items:center;width:100%;aspect-ratio:1;border-radius:var(--mx-radius-sm);background:var(--mx-surface);overflow:hidden}
.hist-media img,.hist-media video{width:100%;height:100%;object-fit:contain}
.hist-media audio{width:100%}
.hist-compare{display:grid;gap:var(--mx-space-2);max-width:460px}
.hist-compare input{width:100%;min-height:40px;background:var(--mx-bg-deep);color:var(--mx-text);border:1px solid var(--mx-line-strong);border-radius:var(--mx-radius-md);padding:var(--mx-space-2) var(--mx-space-3);font:inherit;font-size:var(--mx-text-md)}
.hist-table{overflow-x:auto}
`;

const e = escapeHtml;
const when = (time: string | null) => (time ? `${timeText(Date.parse(time))} UTC` : "");
const row = (label: string, value: string | null | undefined) =>
  value ? `<dt>${e(label)}</dt><dd>${e(value)}</dd>` : "";
const plain = (value: unknown): string =>
  typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);
const costOf = (usd: number | null, estimated: boolean | null, t: HistoryMessages) =>
  usd === null ? t.costUnknown : t.cost(money(usd), estimated === true);

type FileOfRun = RunView["inputs"][number]["file"];
const fileLink = (file: NonNullable<FileOfRun>, t: HistoryMessages) =>
  `<a href="${historyHref(file.asset_id, file.version)}">${e(file.name)}</a>${file.current ? "" : ` <span class="muted">(${e(t.version(file.version))})</span>`}`;

/** The file itself where the browser can show it; `controls` to play it here. */
function media(asset: AssetView, m: Messages, controls: boolean): string {
  const family = previewOf(asset)?.family;
  const source = e(previewPath(asset));
  const name = e(asset.name);
  const shown =
    family === "image" && (controls || asset.bytes <= MAX_THUMBNAIL_BYTES)
      ? `<img src="${source}" alt="${name}" loading="lazy" decoding="async">`
      : family === "video"
        ? `<video src="${source}#t=0.001" preload="metadata" playsinline${controls ? " controls" : " muted"} aria-label="${name}"></video>`
        : family === "audio" && controls
          ? `<audio src="${source}" preload="metadata" controls aria-label="${name}"></audio>`
          : typeLabel(asset, m.library);
  return `<div class="hist-media">${shown}</div>`;
}

/** One run: what it was asked for, used and made. Nothing unknown is filled in. */
function runCard(run: RunView, t: HistoryMessages): string {
  const special = new Set(["prompt", "text", "negative-prompt"]);
  const settings = Object.entries({ ...run.applied, ...run.options }).filter(
    ([name]) => !special.has(name),
  );
  const text = (label: string, value: unknown) =>
    value === null
      ? ""
      : `<p class="muted">${e(label)}</p><blockquote>${e(plain(value))}</blockquote>`;
  const args = (run.args ?? []).map((arg) => `<blockquote>${e(arg)}</blockquote>`).join("");
  const files = (label: string, items: string[]) =>
    items.length ? `<p class="muted">${e(label)}</p><ul>${items.join("")}</ul>` : "";
  const state = run.reused_from
    ? t.reused
    : run.status && run.status !== "succeeded"
      ? t.status.failed
      : "";
  const details = `<dl class="facts">${settings.map(([name, value]) => row(name, plain(value))).join("")}${row(t.redacted, run.redacted.join(", "))}${row(t.receipts, run.receipt_ids.join(", "))}${row(t.runId, run.id)}</dl>`;
  return `<section class="card hist-run"><h3>${e(run.command ?? "")}</h3>
<p class="muted">${[run.model, when(run.created_at), costOf(run.cost_usd, run.cost_estimated, t)]
    .filter(Boolean)
    .map((part) => e(part as string))
    .join(" · ")}</p>
${state ? `<p>${e(state)}</p>` : ""}${run.rerun_of ? `<p>${e(t.repeats)}</p>` : ""}
${run.parameters_known ? `${args}${text(t.prompt, run.prompt)}${text(t.negativePrompt, run.negative_prompt)}` : `<p class="unknown">${e(t.notRecorded)}</p>`}
${files(
  t.inputs,
  run.inputs.map(
    ({ input, file, source, url }) =>
      `<li>${file ? fileLink(file, t) : `${e(url ?? source?.name ?? "")} <span class="muted">${url ? "" : e(t.gone)}</span>`} <span class="muted">${e(input)}</span></li>`,
  ),
)}
${files(
  t.outputs,
  run.outputs.map(({ name, file }) => `<li>${file ? fileLink(file, t) : e(name)}</li>`),
)}
<details><summary>${e(t.settings)}</summary>${details}</details></section>`;
}

const shell = (ctx: UsagePageContext, title: string, back: string, body: string) =>
  usageShell(
    ctx,
    "library",
    { title, before: back },
    `<style>${LIBRARY_STYLES}${RUN_STYLES}${STYLES}</style><div class="hist-page">${body}</div>`,
  );
const backTo = (id: string, m: Messages) =>
  `<p><a href="${LIBRARY_PATH}?file=${id}">\u2190 ${e(m.run.backToFile)}</a></p>`;

export interface HistoryView {
  graph: Awaited<ReturnType<LibraryLineage["graph"]>>;
  versions: Awaited<ReturnType<LibraryLineage["versions"]>>;
  /** Null when the usage records cannot be read. */
  cost: FileCosts | null;
}

export function historyPage(ctx: UsagePageContext, { graph, versions, cost }: HistoryView): string {
  const m = messagesFor(ctx.prefs.lang);
  const t = m.history;
  const { file, runs } = graph;
  const now = versions.current_version;
  const version = (asset: AssetView) => {
    const current = asset.version === now;
    const pin = `multix://media/${asset.id}`;
    const actions = current
      ? `<p><strong>${e(t.current)}</strong></p>`
      : `<a href="${e(compareHref(`${pin}@${asset.version}`, `${pin}@${now}`))}">${e(t.compareCurrent)}</a>
<form method="post" action="${VERSION_PATH}">${hidden("csrf", ctx.csrf)}${hidden("id", asset.id)}${hidden("version", String(asset.version))}<button class="btn secondary small">${e(t.makeCurrent)}</button></form>`;
    return `<li${asset.version === file.version ? ' aria-current="true"' : ""}>${media(asset, m, false)}
<a href="${historyHref(asset.id, asset.version)}">${e(t.version(asset.version))}</a>
<p class="muted">${e([asset.origin.model, when(asset.created_at)].filter(Boolean).join(" · "))}</p>${actions}</li>`;
  };
  const made = runs.filter((run) => run.distance < 0).reverse();
  const used = runs.filter((run) => run.distance > 0);
  const again = file.origin.run_id
    ? `<a class="btn small" href="${e(againHref(file.id, file.version))}">${e(t.again)}</a>`
    : "";
  return shell(
    ctx,
    t.title(file.name),
    backTo(file.id, m),
    `<div class="row">${again}<a class="btn secondary small" href="${LIBRARY_PATH}/${file.id}/open?version=${file.version}" target="_blank" rel="noopener">${e(t.open)}</a></div>
<h2>${e(t.versions)}</h2><p class="muted">${e(t.versionsHelp)}</p><ul class="hist-grid">${versions.versions.map(version).join("")}</ul>
<h2>${e(t.made)}</h2>${made.length ? `<p class="muted">${e(t.madeHelp)}</p>${made.map((run) => runCard(run, t)).join("\n")}` : `<p>${e(t.uploaded)}</p>`}
${cost ? fileCostHtml(cost, m.costs) : ""}
<h2>${e(t.usedIn)}</h2>${used.length ? used.map((run) => runCard(run, t)).join("\n") : `<p class="muted">${e(t.notUsed)}</p>`}
${graph.truncated ? `<p class="muted">${e(t.more)}</p>` : ""}
<h2>${e(t.compareTitle)}</h2><form method="get" action="${COMPARE_PATH}" class="hist-compare">${hidden("a", `multix://media/${file.id}@${file.version}`)}<label for="hist-b">${e(t.compareWith)}</label><input type="text" id="hist-b" name="b" maxlength="512" required autocomplete="off" spellcheck="false" aria-describedby="hist-b-help"><small id="hist-b-help" class="muted">${e(t.compareHelp)}</small><div><button class="btn secondary small">${e(t.compareGo)}</button></div></form>`,
  );
}

export function comparePage(
  ctx: UsagePageContext,
  view: Awaited<ReturnType<LibraryLineage["compare"]>>,
): string {
  const m = messagesFor(ctx.prefs.lang);
  const t = m.history;
  const side = ({ asset }: typeof view.a) =>
    `<div class="hist-side">${media(asset, m, true)}<a href="${historyHref(asset.id, asset.version)}">${e(asset.name)}</a><p class="muted">${e(t.version(asset.version))}</p></div>`;
  const cell = (value: unknown) => {
    const shown =
      value && typeof value === "object" && "name" in value ? String(value.name) : plain(value);
    return `<td class="wrap">${e(value === null ? t.notKnown : shown)}</td>`;
  };
  const rows = view.differences
    .map(({ field, a, b }) => {
      const label = field.replace(/^(?:options|inputs\.\d+)\./, "");
      return `<tr><th scope="row">${e(label)}</th>${cell(a)}${cell(b)}</tr>`;
    })
    .join("");
  const names = [view.a, view.b].map(({ asset }) => `${asset.name} (${asset.version})`);
  return shell(
    ctx,
    t.compareTitle,
    backTo(view.a.asset.id, m),
    `<div class="hist-pair">${side(view.a)}${side(view.b)}</div>
${view.same_content ? `<p class="notice">${e(t.sameContent)}</p>` : ""}
<h2>${e(t.difference)}</h2>${rows ? `<div class="hist-table"><table class="data"><thead><tr><td></td>${names.map((name) => `<th scope="col">${e(name)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>` : `<p>${e(t.noDifference)}</p>`}`,
  );
}
