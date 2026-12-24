/** What the files of the library cost and take up, with alerts and unused files. Links and forms only. */

import { escapeHtml } from "../http-responses.js";
import type { CostView } from "../library/cost-allocation.js";
import { MAX_COST_DAYS } from "../library/cost-input.js";
import type { CostReport, FileCosts } from "../library/cost-report.js";
import {
  ALERT_METRICS,
  type AlertMetric,
  COST_GROUPS,
  type CostGroup,
  UNUSED_DOUBTS,
} from "../library/cost-types.js";
import type { AlertViews, UnusedReport } from "../library/cost-watch.js";
import type { MediaKind } from "../library/library-types.js";
import type { StorageRate } from "../library/storage-cost.js";
import { historyHref } from "./history-pages.js";
import type { CostMessages } from "./i18n-costs-en.js";
import { type Messages, messagesFor } from "./i18n.js";
import { LIBRARY_PATH } from "./library-query.js";
import { count, money } from "./usage-format.js";
import {
  type UsagePageContext,
  dataTable,
  hidden,
  selectOptions,
  usageShell,
} from "./usage-shell.js";

export const COSTS_PATH = `${LIBRARY_PATH}/costs`;
export const ALERTS_PATH = `${COSTS_PATH}/alerts`;
export const RATE_PATH = `${COSTS_PATH}/rate`;
/** Alerts about space are entered and shown in GB. */
export const inGigabytes = (metric: string): boolean => metric.endsWith("_bytes");

export interface CostsView {
  report: CostReport;
  alerts: AlertViews;
  unused: UnusedReport;
  projects: { id: string; name: string }[];
  /** Price of the connected bucket. */
  rate: StorageRate | null;
}

const e = escapeHtml;
const day = (time: string) => time.slice(0, 10);
/** Space as providers bill it, 1 GB being 10^9 bytes, so it can be compared with prices and limits. */
function size(bytes: number | null): string {
  if (bytes === null) return "–";
  for (const [unit, value] of [
    ["GB", 1e9],
    ["MB", 1e6],
    ["kB", 1e3],
  ] as const) {
    if (bytes >= value) return `${(bytes / value).toFixed(value === 1e9 ? 2 : 1)} ${unit}`;
  }
  return `${bytes} B`;
}
const monthText = (usd: number, t: CostMessages) =>
  usd > 0 && usd < 0.01 ? t.spaceCheap : t.spaceMonth(money(usd));

/** A sum that says when it is an estimate, incomplete or not known at all. */
export function costHtml(cost: CostView, t: CostMessages): string {
  const missing = cost.unknown_runs + cost.pending_runs;
  if (cost.known_usd === null) return `<span class="unknown">${e(t.notKnown)}</span>`;
  if (cost.status === "none" && cost.known_usd === 0) return "–";
  const known = money(cost.known_usd);
  return `${e(cost.estimated_usd > 0 ? t.about(known) : known)}${missing ? ` <small class="unknown">${e(t.plus(count(missing)))}</small>` : ""}`;
}

function tiles({ totals }: CostReport, t: CostMessages): string {
  const { storage } = totals;
  const tile = (label: string, value: string, sub: string) =>
    `<div class="stat"><dt>${e(label)}</dt><dd>${value}</dd><dd class="sub">${e(sub)}</dd></div>`;
  const split =
    totals.runs === 0
      ? t.spentNothing
      : totals.estimated_usd > 0
        ? t.estimated(money(totals.estimated_usd))
        : t.billed;
  return `<dl class="stats">${tile(t.spent, costHtml(totals, t), split)}${tile(
    t.unknownRuns,
    totals.unknown_runs ? `<span class="unknown">${count(totals.unknown_runs)}</span>` : "0",
    t.unknownRunsSub,
  )}${tile(
    t.space,
    e(size(storage.bytes)),
    storage.monthly_usd === null ? t.spaceUnknown : monthText(storage.monthly_usd, t),
  )}</dl>`;
}

function rowsTable(report: CostReport, m: Messages): string {
  const t = m.costs;
  const { by, rows, rest, without_file: loose } = report;
  const label = ({ key, name }: (typeof rows)[number]): string => {
    if (key === null) return `<span class="muted">${e(t.none)}</span>`;
    if (by === "asset") return `<a href="${historyHref(key)}">${e(name ?? key)}</a>`;
    if (by === "media_type") return e(m.library.kinds[key as MediaKind]);
    return e(name ?? key);
  };
  const line = (name: string, cost: CostView, bytes: number | null) =>
    `<tr><td class="wrap">${name}</td><td class="num">${costHtml(cost, t)}</td><td class="num">${count(cost.runs)}</td><td class="num">${size(bytes)}</td></tr>`;
  // Provider and model rows hold every run already, with or without a file.
  const apart =
    by === "asset" || by === "media_type" ? (["not_in_library", "no_output"] as const) : [];
  const body = [
    ...rows.map((row) => line(label(row), row, row.storage.bytes)),
    ...(rest ? [line(e(t.rest(count(rest.groups))), rest, null)] : []),
    ...apart
      .filter((gap) => loose[gap].runs > 0)
      .map((gap) => line(`<span class="muted">${e(t.gaps[gap])}</span>`, loose[gap], null)),
  ];
  if (body.length === 0) return `<p class="muted">${e(t.empty)}</p>`;
  return dataTable(
    t.groups[by],
    [t.groups[by], { num: t.cost }, { num: t.runs }, { num: t.space }],
    body.join(""),
  );
}

function reportCard(report: CostReport, m: Messages): string {
  const t = m.costs;
  const { coverage, period, by, work, prices } = report;
  const options = COST_GROUPS.map((group) => [group, t.groups[group]] as const);
  // The end is the first moment after the last day.
  const last = day(new Date(Date.parse(period.to) - 1).toISOString());
  const works = work
    .map((row) => `<dt>${e(t.work[row.work])}</dt><dd>${costHtml(row, t)}</dd>`)
    .join("");
  const priceRows = prices
    .map(({ kind, source, version, date, runs }) => {
      const from = [
        source && (t.priceSources[source] ?? source),
        version,
        date && t.priceDate(date),
      ];
      return `<li>${e(t.priceKinds[kind])}: ${e(from.filter(Boolean).join(", "))} <span class="muted">(${count(runs)})</span></li>`;
    })
    .join("");
  return `<form method="get" action="${COSTS_PATH}" class="card"><div class="form-grid">
<label>${e(t.from)}<input type="date" name="from" value="${day(period.from)}"></label>
<label>${e(t.to)}<input type="date" name="to" value="${last}"></label>
<label>${e(t.by)}<select name="by">${selectOptions(options, by)}</select></label>
</div><button class="btn small">${e(t.apply)}</button></form>
${tiles(report, t)}
${coverage.truncated ? `<p class="notice warn">${e(t.cutOff)}</p>` : coverage.history === "partial" ? `<p class="notice warn">${e(t.partial(count(coverage.files_without_receipt)))}</p>` : ""}
<section class="card"><h2>${e(t.groups[by])}</h2>${rowsTable(report, m)}
${coverage.files_without_run ? `<p class="muted">${e(t.uploads(count(coverage.files_without_run)))}</p>` : ""}
<p class="muted">${e(t.spaceHelp)}</p>
${works ? `<h3>${e(t.workTitle)}</h3><dl class="facts">${works}</dl>` : ""}
${priceRows ? `<details><summary>${e(t.prices)}</summary><ul>${priceRows}</ul></details>` : ""}</section>`;
}

function amountOf(metric: AlertMetric, value: number): string {
  if (metric === "unknown_runs") return count(value);
  return inGigabytes(metric) ? size(value) : money(value);
}

function alertsCard({ alerts, projects }: CostsView, csrf: string, t: CostMessages): string {
  const names = new Map(projects.map(({ id, name }) => [id, name]));
  const items = alerts.map(({ id, name, metric, value, threshold, days, state, project_id }) => {
    const badge = `<span class="badge${state === "ok" ? " ok" : state === "crossed" ? " unknown" : ""}">${e(t.alertStates[state])}</span>`;
    const shown = value === null ? t.notKnown : amountOf(metric, value);
    const facts = [
      t.metrics[metric].replace(/ \(.*\)$/, ""),
      t.alertLine(shown, amountOf(metric, threshold)),
      metric.startsWith("storage") ? null : t.alertDays(days),
      project_id && (names.get(project_id) ?? project_id),
    ];
    return `<div class="budget"><div class="row spread"><strong>${e(name)}</strong><span class="row">${badge}<form method="post" action="${ALERTS_PATH}">${hidden("csrf", csrf)}${hidden("intent", "delete")}${hidden("id", id)}<button class="btn danger small" aria-label="${e(`${t.remove}: ${name}`)}">${e(t.remove)}</button></form></span></div><p class="muted">${e(facts.filter(Boolean).join(" · "))}</p></div>`;
  });
  const metrics = ALERT_METRICS.map((metric) => [metric, t.metrics[metric]] as const);
  const options = [["", t.allProjects] as const, ...projects.map((p) => [p.id, p.name] as const)];
  return `<section class="card" id="alerts"><h2>${e(t.alerts)}</h2><p class="card-intro">${e(t.alertsHelp)} <a href="/dashboard/budgets">${e(t.budgets)}</a></p>
${items.join("") || `<p class="muted">${e(t.noAlerts)}</p>`}
<details><summary>${e(t.newAlert)}</summary><form method="post" action="${ALERTS_PATH}">${hidden("csrf", csrf)}${hidden("intent", "create")}<div class="form-grid">
<label>${e(t.name)}<input type="text" name="name" required maxlength="80"></label>
<label>${e(t.metric)}<select name="metric">${selectOptions(metrics, "spend_usd")}</select></label>
<label>${e(t.threshold)}<input type="number" name="threshold" required min="0.000001" step="any" inputmode="decimal"></label>
<label>${e(t.days)}<input type="number" name="days" value="30" min="1" max="${MAX_COST_DAYS}" required></label>
<label>${e(t.project)}<select name="project_id">${selectOptions(options, "")}</select></label>
</div><button class="btn small">${e(t.create)}</button></form></details></section>`;
}

function unusedCard({ unused }: CostsView, t: CostMessages): string {
  const { files, unused: sum, not_known: doubts, days, watched_since: since } = unused;
  const price = sum.monthly_usd === null ? "" : `, ${monthText(sum.monthly_usd, t)}`;
  const list = files
    .map(({ id, name, bytes, evidence }) => {
      const used = evidence.last_used_at
        ? t.lastUsed(day(evidence.last_used_at))
        : t.neverUsed(day(evidence.no_use_since));
      return `<li><a href="${LIBRARY_PATH}?file=${id}">${e(name)}</a> <span class="muted">${e(`${size(bytes)} · ${used}`)}</span></li>`;
    })
    .join("");
  const unsure = UNUSED_DOUBTS.filter((doubt) => doubts[doubt] > 0)
    .map((doubt) => `<p class="muted">${e(t.doubts[doubt](count(doubts[doubt]), day(since)))}</p>`)
    .join("");
  return `<section class="card" id="unused"><h2>${e(t.unused(days))}</h2><p class="card-intro">${e(t.unusedHelp)}</p>
${sum.files ? `<p>${e(`${t.unusedSum(count(sum.files), size(sum.bytes))}${price}`)}</p><ul class="cost-files">${list}</ul>` : `<p>${e(t.noUnused)}</p>`}${unsure}</section>`;
}

function rateCard({ rate }: CostsView, csrf: string, t: CostMessages): string {
  if (!rate) return "";
  const now = t.rateNow[rate.source](money(rate.usd_per_gb_month ?? 0), rate.checked ?? "");
  const own = rate.source === "set" ? String(rate.usd_per_gb_month) : "";
  return `<section class="card"><h2>${e(t.rate)}</h2><p class="card-intro">${e(t.rateHelp(rate.bucket))}</p><p>${e(now)}${rate.source_url ? ` <a href="${e(rate.source_url)}" target="_blank" rel="noopener noreferrer">${e(new URL(rate.source_url).hostname)}</a>` : ""}</p>
<form method="post" action="${RATE_PATH}">${hidden("csrf", csrf)}<div class="form-grid"><label>${e(t.rateLabel)}<input type="number" name="usd_per_gb_month" value="${e(own)}" min="0" max="100" step="any" inputmode="decimal"></label></div><button class="btn secondary small">${e(t.save)}</button></form></section>`;
}

const STYLES = `
.cost-files{list-style:none;margin:0 0 var(--mx-space-3);padding:0;display:grid;gap:var(--mx-space-2)}
.cost-files a{overflow-wrap:anywhere}
.costs .scroll{margin-bottom:var(--mx-space-4)}
.costs h3{margin:var(--mx-space-5) 0 var(--mx-space-2)}
.costs .budget p{margin:var(--mx-space-1) 0 0}
`;

export function libraryCostsPage(ctx: UsagePageContext, view: CostsView | null): string {
  const m = messagesFor(ctx.prefs.lang);
  const t = m.costs;
  const before = `<p><a href="${LIBRARY_PATH}">\u2190 ${e(t.back)}</a></p>`;
  return usageShell(
    ctx,
    "library",
    { title: t.title, lede: t.lede, before },
    view
      ? `<style>${STYLES}</style><div class="costs">${reportCard(view.report, m)}
${alertsCard(view, ctx.csrf, t)}
${unusedCard(view, t)}
${rateCard(view, ctx.csrf, t)}</div>`
      : "",
  );
}

/** The costs of one file, for the page about how it was made. */
export function fileCostHtml(costs: FileCosts, t: CostMessages): string {
  if (!costs.run && costs.enrichment.runs === 0) return "";
  const row = (label: string, cost: CostView) =>
    `<dt>${e(label)}</dt><dd>${costHtml(cost, t)}</dd>`;
  return `<h2>${e(t.fileCost)}</h2><dl class="facts">${costs.run ? row(t.fileTotal, costs.total) : ""}${
    costs.run && costs.sources.files
      ? `${row(t.fileOwn(costs.run.files), costs.own)}${row(t.fileSources(costs.sources.files), costs.sources)}`
      : ""
  }${costs.enrichment.runs ? row(t.fileEnrichment, costs.enrichment) : ""}</dl>${
    costs.sources.files ? `<p class="muted">${e(t.fileShared)}</p>` : ""
  }${costs.runs_without_receipt ? `<p class="unknown">${e(t.fileLost(costs.runs_without_receipt))}</p>` : ""}`;
}
