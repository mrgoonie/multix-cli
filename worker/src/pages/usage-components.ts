/**
 * Building blocks shared by the Overview, Usage & costs and Traces tabs:
 * KPI tiles, the GET filter form, breakdown tables and the event table.
 */

import { escapeHtml } from "../http-responses.js";
import { filterParams } from "../usage/usage-queries.js";
import {
  USAGE_SOURCES,
  USAGE_STATUSES,
  type UsageBreakdownRow,
  type UsageEvent,
  type UsageFilter,
  type UsageKpis,
  type UsageSource,
  type UsageStatus,
  type UsageSummary,
} from "../usage/usage-types.js";
import type { UsageMessages } from "./i18n-usage-en.js";
import type { CostBar } from "./svg-charts.js";
import {
  count,
  durationText,
  estHtml,
  eventCostHtml,
  isoDay,
  knownWithUnknown,
  money,
  percentText,
  statusHtml,
  timeText,
  zoneLabel,
} from "./usage-format.js";
import { dataTable, selectOptions } from "./usage-shell.js";

export const RANGE_PRESETS = ["24h", "7d", "30d", "90d"] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];
export type Range = RangePreset | "custom";

/** The filtered view a page shows; every link on it keeps this state. */
export interface FilterView {
  filter: UsageFilter;
  range: Range;
  /** Minutes east of UTC for days, buckets and shown times. */
  tz: number;
}

/** UTC offsets offered in the filter: whole hours and the fractional ones in use. */
const ZONES: number[] = [
  ...Array.from({ length: 27 }, (_, i) => (i - 12) * 60),
  -570,
  -210,
  210,
  270,
  330,
  345,
  390,
  525,
  570,
  630,
  765,
].sort((a, b) => a - b);

/** Query parameters of a view; a preset range stays relative instead of freezing its dates. */
export function viewParams({ filter, range, tz }: FilterView): URLSearchParams {
  const params = filterParams(filter);
  if (range !== "custom") {
    params.delete("from");
    params.delete("to");
    params.set("range", range);
  }
  if (tz !== 0) params.set("tz", String(tz));
  return params;
}

function tile(label: string, value: string, sub = ""): string {
  return `<div class="stat"><dt>${escapeHtml(label)}</dt><dd>${value}</dd>${
    sub ? `<dd class="sub">${sub}</dd>` : ""
  }</div>`;
}

/** KPI tiles; values are the ledger's own numbers (usage-queries.ts). */
export function kpiTiles(k: UsageKpis, t: UsageMessages): string {
  const m = t.kpi;
  const split = `${escapeHtml(m.knownSplit(money(k.actualUsd)))} · ${escapeHtml(money(k.estimatedUsd))}${estHtml(t)}${
    k.adjustmentsUsd !== 0 ? ` · ${escapeHtml(t.adjusted(money(k.adjustmentsUsd)))}` : ""
  }`;
  const credits = k.credits.length
    ? k.credits
        .map((c) => `${escapeHtml(count(c.credits))} <small>${escapeHtml(c.provider)}</small>`)
        .join("<br>")
    : "–";
  const unknown =
    k.unknownCostRuns > 0 ? `<span class="unknown">${count(k.unknownCostRuns)}</span>` : "0";
  return `<dl class="stats">
${tile(m.known, escapeHtml(money(k.knownUsd)), split)}
${tile(m.unknown, unknown, escapeHtml(m.unknownSub))}
${tile(m.uncertain, count(k.uncertainRuns), escapeHtml(m.uncertainSub))}
${tile(m.jobs, count(k.jobs), escapeHtml(m.jobsSub(count(k.succeeded), count(k.failed), count(k.rejected))))}
${tile(m.success, percentText(k.successRate), escapeHtml(m.successSub))}
${tile(m.duration, escapeHtml(durationText(k.p50Ms)), escapeHtml(`p95 ${durationText(k.p95Ms)}`))}
${tile(m.retries, count(k.retries), escapeHtml(m.retriesSub))}
${tile(m.apiErrors, count(k.httpErrors), escapeHtml(m.apiErrorsSub(count(k.httpRequests))))}
${tile(m.perOutput, k.costPerOutputUsd === null ? "–" : escapeHtml(money(k.costPerOutputUsd)), escapeHtml(m.perOutputSub))}
${tile(m.credits, credits, escapeHtml(m.creditsSub))}
</dl>`;
}

/** Series buckets as chart bars; `knownUsd` already includes estimates and adjustments. */
export function seriesBars(summary: UsageSummary, t: UsageMessages): CostBar[] {
  return summary.series.map((b) => ({
    label: summary.bucket === "hour" ? b.key.slice(11, 16) : b.key.slice(5, 10),
    title: summary.bucket === "week" ? t.chart.weekOf(b.key) : b.key.replace("T", " "),
    actualUsd: Math.max(0, Math.round((b.knownUsd - b.estimatedUsd) * 1e6) / 1e6),
    estimatedUsd: b.estimatedUsd,
    unknownCostRuns: b.unknownCostRuns,
    jobs: b.jobs,
  }));
}

export type Dimension = keyof UsageSummary["breakdown"];

function dimensionLabel(dimension: Dimension, key: string, t: UsageMessages): string {
  if (key === "(none)") return "–";
  if (dimension === "status") return t.statuses[key as UsageStatus] ?? key;
  if (dimension === "source") return t.sources[key as UsageSource] ?? key;
  return key;
}

/** One breakdown as a card; with `link`, each row narrows that view to its value. */
export function breakdownCard(
  title: string,
  dimension: Dimension,
  rows: UsageBreakdownRow[],
  t: UsageMessages,
  link?: { path: string; view: FilterView },
): string {
  const m = t.breakdown;
  if (rows.length === 0) {
    return `<section class="card"><h2>${escapeHtml(title)}</h2><p class="muted">${escapeHtml(m.empty)}</p></section>`;
  }
  const body = rows
    .map((r) => {
      let key = escapeHtml(dimensionLabel(dimension, r.key, t));
      if (link && r.key !== "(none)") {
        const params = viewParams(link.view);
        params.set(dimension, r.key);
        key = `<a href="${escapeHtml(`${link.path}?${params}`)}">${key}</a>`;
      }
      const perOutput = r.costPerOutputUsd === null ? "–" : escapeHtml(money(r.costPerOutputUsd));
      return `<tr><td class="wrap">${key}</td><td class="num">${knownWithUnknown(r.knownUsd, r.unknownCostRuns, t)}</td><td class="num">${count(r.jobs)}</td><td class="num">${count(r.succeeded)}</td><td class="num">${perOutput}</td><td class="num">${escapeHtml(durationText(r.avgMs))}</td></tr>`;
    })
    .join("");
  const table = dataTable(
    title,
    [
      m.columns[dimension],
      { num: m.known },
      { num: m.jobs },
      { num: m.ok },
      { num: m.perOutput },
      { num: m.avg },
    ],
    body,
  );
  return `<section class="card"><h2>${escapeHtml(title)}</h2>${table}</section>`;
}

function textInput(name: string, label: string, value: string | undefined, hint = ""): string {
  return `<label>${escapeHtml(label)}<input type="text" name="${name}" value="${escapeHtml(value ?? "")}" maxlength="128" placeholder="${escapeHtml(hint)}" spellcheck="false" autocapitalize="off"></label>`;
}

/** GET filter form; `range` is a preset or `custom` (then from/to apply). */
export function filterForm(path: string, view: FilterView, t: UsageMessages): string {
  const { filter, range, tz } = view;
  const f = t.filter;
  const zones = (ZONES.includes(tz) ? ZONES : [...ZONES, tz].sort((a, b) => a - b)).map(
    (z) => [String(z), zoneLabel(z)] as const,
  );
  const select = (
    name: string,
    label: string,
    options: ReadonlyArray<readonly [string, string]>,
    selected: string | undefined,
  ) =>
    `<label>${escapeHtml(label)}<select name="${name}">${selectOptions(options, selected)}</select></label>`;
  return `<section class="card"><form method="get" action="${escapeHtml(path)}" aria-label="${escapeHtml(f.label)}"><div class="form-grid">
${select(
  "range",
  f.range,
  [...RANGE_PRESETS, "custom" as const].map((r) => [r, f.ranges[r]]),
  range,
)}
<label>${escapeHtml(f.from)}<input type="date" name="from" value="${isoDay(filter.from, tz)}"></label>
<label>${escapeHtml(f.to)}<input type="date" name="to" value="${isoDay(filter.to - 1, tz)}"></label>
${select("tz", f.timezone, zones, String(tz))}
${textInput("provider", f.provider, filter.provider, "gemini")}
${textInput("model", f.model, filter.model)}
${textInput("task", f.task, filter.task, "image")}
${textInput("scene", f.scene, filter.scene)}
${textInput("command", f.command, filter.command, "gemini image")}
${select("source", f.source, [["", f.any], ...USAGE_SOURCES.map((s) => [s, t.sources[s]] as const)], filter.source)}
${select("status", f.status, [["", f.any], ...USAGE_STATUSES.map((s) => [s, t.statuses[s]] as const)], filter.status)}
${textInput("client", f.client, filter.client)}
${textInput("project", f.project, filter.project)}
<label>${escapeHtml(f.search)}<input type="search" name="q" value="${escapeHtml(filter.q ?? "")}" maxlength="100" placeholder="${escapeHtml(f.searchHint)}"></label>
</div><div class="row"><button class="btn small">${escapeHtml(t.apply)}</button><a class="btn secondary small" href="${escapeHtml(path)}">${escapeHtml(t.reset)}</a><small class="muted">${escapeHtml(f.hint)}</small></div></form></section>`;
}

export function eventTable(
  events: UsageEvent[],
  tz: number,
  t: UsageMessages,
  label: string,
): string {
  const m = t.events;
  if (events.length === 0) return `<p class="muted">${escapeHtml(m.empty)}</p>`;
  const zone = tz === 0 ? "" : `?tz=${tz}`;
  const rows = events
    .map((e) => {
      const model = e.modelResolved ?? e.modelRequested ?? "–";
      const where = [e.clientId, e.project].filter(Boolean).join(" · ") || "–";
      const uncertain =
        e.chargeState === "uncertain"
          ? ` <small class="unknown" title="${escapeHtml(t.uncertainHelp)}">${escapeHtml(t.uncertain)}</small>`
          : "";
      return `<tr><td><a href="/dashboard/traces/${encodeURIComponent(e.id)}${zone}">${escapeHtml(timeText(e.startedAt, tz))}</a></td><td class="wrap">${escapeHtml(e.command)}</td><td>${statusHtml(e.status, t)}${uncertain}</td><td class="num">${eventCostHtml(e, t)}</td><td class="num">${escapeHtml(durationText(e.durationMs))}</td><td class="wrap">${escapeHtml(model)}</td><td>${escapeHtml(t.sources[e.source] ?? e.source)}</td><td class="wrap">${escapeHtml(where)}</td></tr>`;
    })
    .join("");
  return dataTable(
    label,
    [
      m.started(zoneLabel(tz)),
      m.command,
      m.status,
      { num: m.cost },
      { num: m.duration },
      m.model,
      m.source,
      m.where,
    ],
    rows,
  );
}

/** "Newest" and "Older" links; `older` is the query that continues the list. */
export function pager(
  path: string,
  params: URLSearchParams,
  older: { name: string; value: string } | null,
  paged: boolean,
  t: UsageMessages,
): string {
  const link = (query: URLSearchParams, label: string, rel = "") =>
    `<a class="btn secondary small" href="${escapeHtml(query.size ? `${path}?${query}` : path)}"${rel}>${escapeHtml(label)}</a>`;
  const links: string[] = [];
  if (paged) links.push(link(params, t.newest));
  if (older) {
    const next = new URLSearchParams(params);
    next.set(older.name, older.value);
    links.push(link(next, t.older, ' rel="next"'));
  }
  return links.length ? `<div class="pager">${links.join("")}</div>` : "";
}
