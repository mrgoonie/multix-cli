/**
 * Usage & costs (filters, KPIs, time series, breakdowns, runs, exports,
 * deletion) and the Traces list (the same filters over the runs).
 */

import { escapeHtml } from "../http-responses.js";
import type { UsageEvent, UsageSummary } from "../usage/usage-types.js";
import { messagesFor } from "./i18n.js";
import { costBarChart } from "./svg-charts.js";
import {
  type Dimension,
  type FilterView,
  breakdownCard,
  eventTable,
  filterForm,
  kpiTiles,
  pager,
  seriesBars,
  viewParams,
} from "./usage-components.js";
import { type UsagePageContext, hidden, usageShell } from "./usage-shell.js";

export interface EventPage {
  items: UsageEvent[];
  next: string | null;
  cursor: string | null;
}

const DIMENSIONS: Dimension[] = [
  "provider",
  "model",
  "task",
  "scene",
  "command",
  "client",
  "project",
  "source",
  "status",
];

export function usagePage(
  ctx: UsagePageContext,
  view: FilterView & { summary: UsageSummary; events: EventPage },
): string {
  const t = messagesFor(ctx.prefs.lang).usage;
  const { summary, events } = view;
  const path = "/dashboard/usage";
  const exportLink = (format: "csv" | "json", label: string) => {
    const params = viewParams(view);
    params.set("format", format);
    return `<a class="btn secondary small" href="${escapeHtml(`${path}/export?${params}`)}" download>${escapeHtml(label)}</a>`;
  };
  const chartTitle = t.usage.bucket[summary.bucket];
  const older = events.next ? { name: "cursor", value: events.next } : null;
  return usageShell(
    ctx,
    "usage",
    { title: t.usage.title },
    `${filterForm(path, view, t)}
${kpiTiles(summary.kpis, t)}
<section class="card"><h2>${escapeHtml(chartTitle)}</h2>${costBarChart(seriesBars(summary, t), chartTitle, t)}</section>
<div class="grid2">
${DIMENSIONS.map((d) => breakdownCard(t.breakdown.titles[d], d, summary.breakdown[d], t, { path, view })).join("\n")}
</div>
<section class="card"><div class="row spread"><h2>${escapeHtml(t.usage.runs)}</h2>
<div class="row">${exportLink("csv", t.usage.exportCsv)}${exportLink("json", t.usage.exportJson)}</div></div>
<p class="card-intro">${escapeHtml(t.usage.runsIntro)}</p>
${eventTable(events.items, view.tz, t, t.usage.runs)}
${pager(path, viewParams(view), older, events.cursor !== null, t)}
</section>
<section class="card"><details><summary>${escapeHtml(t.usage.deleteTitle)}</summary>
<p class="card-intro">${escapeHtml(t.usage.deleteBody)}</p>
<form method="post" action="/dashboard/usage/delete">${hidden("csrf", ctx.csrf)}
<p><label><input type="checkbox" name="confirm" value="1" required> ${escapeHtml(t.usage.deleteConfirm)}</label></p>
<button class="btn danger small">${escapeHtml(t.usage.deleteButton)}</button></form></details></section>`,
  );
}

export function tracesPage(
  ctx: UsagePageContext,
  view: FilterView & { events: EventPage },
): string {
  const t = messagesFor(ctx.prefs.lang).usage;
  const { events } = view;
  const path = "/dashboard/traces";
  const older = events.next ? { name: "cursor", value: events.next } : null;
  return usageShell(
    ctx,
    "traces",
    { title: t.traces.title, lede: t.traces.lede },
    `${filterForm(path, view, t)}
<section class="card">${eventTable(events.items, view.tz, t, t.traces.title)}${pager(path, viewParams(view), older, events.cursor !== null, t)}</section>`,
  );
}
