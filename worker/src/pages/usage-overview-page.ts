/**
 * Usage overview: the last 30 days at a glance (KPIs, daily cost, top models
 * and providers, budgets, provider balances) and whether runs are recorded.
 */

import { escapeHtml } from "../http-responses.js";
import type {
  BalanceView,
  BudgetStatus,
  IngestionStatus,
  UsageSummary,
} from "../usage/usage-types.js";
import type { UsageMessages } from "./i18n-usage-en.js";
import { messagesFor } from "./i18n.js";
import { costBarChart, progressBar } from "./svg-charts.js";
import { breakdownCard, kpiTiles, seriesBars } from "./usage-components.js";
import { count, durationText, isoDay, money, timeText } from "./usage-format.js";
import { type UsagePageContext, dataTable, hidden, usageShell } from "./usage-shell.js";

export interface OverviewView {
  summary: UsageSummary;
  budgets: BudgetStatus[];
  balances: BalanceView[];
  ingestion: IngestionStatus;
}

/** One budget's progress: committed against the limit, held, forecast, unknown runs. */
export function budgetProgress(s: BudgetStatus, t: UsageMessages): string {
  const m = t.budgets;
  const { budget } = s;
  const scope = `${m.scopes[budget.scope]}${budget.scopeValue ? `: ${budget.scopeValue}` : ""}`;
  const facts = [
    m.of(money(s.committedUsd), money(budget.limitUsd), String(s.percent)),
    s.heldUsd > 0 ? m.held(money(s.heldUsd)) : "",
    s.forecastUsd === null
      ? ""
      : m.forecast(money(s.forecastUsd), isoDay(Math.max(s.window.start, s.window.end - 1))),
  ]
    .filter(Boolean)
    .map(escapeHtml);
  if (s.unknownRuns > 0) {
    facts.push(`<span class="unknown">${escapeHtml(m.unknownRuns(count(s.unknownRuns)))}</span>`);
  }
  return `<div class="row spread"><strong>${escapeHtml(budget.name)}</strong><span class="row"><span class="badge">${escapeHtml(m.modes[budget.mode])}</span><span class="badge">${escapeHtml(m.periods[budget.period])}</span></span></div>
<small class="muted">${escapeHtml(scope)}</small>
${progressBar(s.percent, m.progress(budget.name, String(s.percent)))}
<small>${facts.join(" · ")}</small>`;
}

function balancesCard(view: OverviewView, csrf: string, t: UsageMessages): string {
  const m = t.overview;
  const c = m.balanceColumns;
  const rows = view.balances
    .map((b) => {
      const unit = b.unit ?? (b.kind === "cash" ? "USD" : "");
      const text = (n: number | null) =>
        n === null ? "–" : unit === "USD" ? money(n) : `${count(n)}${unit ? ` ${unit}` : ""}`;
      const amount = (n: number | null) => `<td class="num">${escapeHtml(text(n))}</td>`;
      const r = b.reconciliation;
      const compared = r
        ? [
            r.recorded === null
              ? m.balanceSpentOnly(text(r.spent))
              : m.balanceCompared(text(r.spent), text(r.recorded)),
            ...(r.unknownRuns > 0 ? [t.budgets.unknownRuns(count(r.unknownRuns))] : []),
          ].join(" · ")
        : "";
      const unattributed = `<td class="num">${escapeHtml(text(r?.unattributed ?? null))}${
        compared ? `<br><small class="muted">${escapeHtml(compared)}</small>` : ""
      }</td>`;
      const failedAt =
        b.observedAt !== null && b.observedAt !== b.checkedAt
          ? ` ${escapeHtml(m.balanceCheckedAt(timeText(b.checkedAt)))}`
          : "";
      return `<tr><td>${escapeHtml(b.provider)}</td><td><span class="badge${b.status === "ok" ? " ok" : ""}">${escapeHtml(m.balanceStatus[b.status])}</span></td>${amount(b.remaining)}${amount(b.used)}${amount(b.limit)}<td>${escapeHtml(b.observedAt === null ? "–" : timeText(b.observedAt))}</td>${unattributed}<td class="wrap"><small class="muted"><span lang="en">${escapeHtml(b.detail ?? "")}</span>${failedAt}</small></td></tr>`;
    })
    .join("");
  const table = rows
    ? dataTable(
        m.balances,
        [
          c.provider,
          c.status,
          { num: c.remaining },
          { num: c.used },
          { num: c.limit },
          c.asOf,
          { num: c.unattributed },
          c.detail,
        ],
        rows,
      )
    : `<p class="muted">${escapeHtml(m.noBalances)}</p>`;
  return `<section class="card"><div class="row spread"><h2>${escapeHtml(m.balances)}</h2>
<form method="post" action="/dashboard/balances/refresh">${hidden("csrf", csrf)}<button class="btn secondary small">${escapeHtml(m.refresh)}</button></form></div>
<p class="card-intro">${escapeHtml(m.balancesIntro)}</p>
${table}</section>`;
}

function recordingCard(i: IngestionStatus, t: UsageMessages): string {
  const m = t.overview;
  const fact = (label: string, value: string) =>
    `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`;
  const warning = i.overdue > 0 ? `<p class="notice warn">${escapeHtml(m.overdueHelp)}</p>` : "";
  return `<section class="card"><h2>${escapeHtml(m.recording)}</h2><p class="card-intro">${escapeHtml(m.recordingIntro)}</p>${warning}
<dl class="facts">${fact(m.running, count(i.running))}${fact(m.overdue, count(i.overdue))}${fact(
    m.lastRecorded,
    i.lastRecordedAt === null ? m.never : timeText(i.lastRecordedAt),
  )}${fact(m.maxLag, durationText(i.maxLagMs))}</dl></section>`;
}

export function usageOverviewPage(ctx: UsagePageContext, view: OverviewView): string {
  const t = messagesFor(ctx.prefs.lang).usage;
  const m = t.overview;
  const { summary } = view;
  const budgets = view.budgets.length
    ? view.budgets.map((s) => `<div class="budget">${budgetProgress(s, t)}</div>`).join("")
    : `<p class="muted">${escapeHtml(m.noBudgets)}</p>`;
  const empty = summary.kpis.jobs === 0 ? `<p class="notice">${escapeHtml(m.empty)}</p>` : "";
  return usageShell(
    ctx,
    "overview",
    { title: m.title, lede: m.lede },
    `${empty}${kpiTiles(summary.kpis, t)}
<section class="card"><div class="row spread"><h2>${escapeHtml(m.dailyCost)}</h2><a class="btn secondary small" href="/dashboard/usage">${escapeHtml(m.openUsage)}</a></div>${costBarChart(seriesBars(summary, t), m.dailyCostChart, t)}</section>
<div class="grid2">
${breakdownCard(m.topModels, "model", summary.breakdown.model.slice(0, 5), t)}
${breakdownCard(m.topProviders, "provider", summary.breakdown.provider.slice(0, 5), t)}
</div>
<section class="card"><div class="row spread"><h2>${escapeHtml(m.budgets)}</h2><a class="btn secondary small" href="/dashboard/budgets">${escapeHtml(m.manageBudgets)}</a></div>${budgets}</section>
${balancesCard(view, ctx.csrf, t)}
${recordingCard(view.ingestion, t)}`,
  );
}
