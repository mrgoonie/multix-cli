/**
 * Budgets: status of each budget, create/edit/delete forms and the
 * debug-capture switch. All writes are POST forms with the CSRF token.
 */

import { escapeHtml } from "../http-responses.js";
import {
  BUDGET_PERIODS,
  BUDGET_SCOPES,
  type Budget,
  type BudgetStatus,
} from "../usage/usage-types.js";
import type { UsageMessages } from "./i18n-usage-en.js";
import { messagesFor } from "./i18n.js";
import { count, isoDay, money, timeText } from "./usage-format.js";
import { budgetProgress } from "./usage-overview-page.js";
import { type UsagePageContext, hidden, selectOptions, usageShell } from "./usage-shell.js";

const DAY = 86_400_000;

export const BUDGET_FORM_FIELDS = [
  "name",
  "scope",
  "scope_value",
  "period",
  "window_start",
  "window_end",
  "limit_usd",
  "mode",
  "reserve_usd",
  "unknown_price",
  "thresholds",
] as const;

/** Raw form values (strings), so a rejected form comes back as typed. */
export type BudgetFormValues = Partial<Record<(typeof BUDGET_FORM_FIELDS)[number], string>>;

export interface BudgetsView {
  statuses: BudgetStatus[];
  /** Epoch ms until which stderr capture is on; 0 or past = off. */
  debugUntil: number;
  now: number;
  /** Values of a rejected form, shown again: of the new budget, or of the edited one. */
  draft?: { id?: string; values: BudgetFormValues };
}

function budgetFormValues(b: Budget): BudgetFormValues {
  return {
    name: b.name,
    scope: b.scope,
    scope_value: b.scopeValue ?? "",
    period: b.period,
    window_start: b.windowStart === null ? "" : isoDay(b.windowStart),
    window_end: b.windowEnd === null ? "" : isoDay(b.windowEnd - DAY),
    limit_usd: String(b.limitUsd),
    mode: b.mode,
    reserve_usd: b.reserveUsd === null ? "" : String(b.reserveUsd),
    // Only a blocking budget uses the choice; "auto" lets a switch to blocking start closed.
    unknown_price: b.mode === "block" ? b.unknownPrice : "auto",
    thresholds: b.thresholds.join(", "),
  };
}

function budgetFields(v: BudgetFormValues, t: UsageMessages): string {
  const m = t.budgets;
  const f = m.fields;
  const select = <K extends string>(
    name: keyof BudgetFormValues,
    label: string,
    keys: readonly K[],
    labels: Record<K, string>,
    fallback: K,
  ) =>
    `<label>${escapeHtml(label)}<select name="${name}">${selectOptions(
      keys.map((k) => [k, labels[k]] as const),
      v[name] || fallback,
    )}</select></label>`;
  const input = (name: keyof BudgetFormValues, label: string, type: string, extra = "") =>
    `<label>${escapeHtml(label)}<input type="${type}" name="${name}" value="${escapeHtml(v[name] ?? "")}" ${extra}></label>`;
  return `<div class="form-grid">
${input("name", f.name, "text", 'required maxlength="80"')}
${input("limit_usd", f.limit, "number", 'required min="0.01" max="1000000" step="0.01"')}
${select("period", f.period, BUDGET_PERIODS, m.periods, "month")}
${select("mode", f.mode, ["alert", "block"], m.modes, "alert")}
${select("scope", f.scope, BUDGET_SCOPES, m.scopes, "account")}
${input("scope_value", f.scopeValue, "text", `maxlength="128" placeholder="${escapeHtml(f.scopeHint)}" spellcheck="false" autocapitalize="off"`)}
${select("unknown_price", f.unknownPrice, ["auto", "block", "allow"], m.unknownPrices, "auto")}
${input("reserve_usd", f.reserve, "number", 'min="0" max="10000" step="any"')}
${input("window_start", f.windowStart, "date")}
${input("window_end", f.windowEnd, "date")}
${input("thresholds", f.thresholds, "text", 'maxlength="40" placeholder="50, 80, 100"')}
</div>`;
}

function budgetItem(s: BudgetStatus, view: BudgetsView, csrf: string, t: UsageMessages): string {
  const m = t.budgets;
  const { budget } = s;
  const edited = view.draft?.id === budget.id ? view.draft.values : undefined;
  const detail = m.detail({
    start: timeText(s.window.start),
    end: timeText(s.window.end),
    actual: money(s.actualUsd),
    estimated: money(s.estimatedUsd),
    crossed: s.crossed.length ? s.crossed.map((p) => `${p}%`).join(", ") : t.none,
    unknownPrice: m.unknownPrices[budget.unknownPrice],
    reserve: budget.reserveUsd === null ? null : money(budget.reserveUsd),
  });
  return `<div class="budget">${budgetProgress(s, t)}
<p class="muted"><small>${escapeHtml(detail)}</small></p>
<details${edited ? " open" : ""}><summary>${escapeHtml(m.edit)}</summary>
<form method="post" action="/dashboard/budgets">${hidden("csrf", csrf)}${hidden("id", budget.id)}${hidden("intent", "update")}${budgetFields(edited ?? budgetFormValues(budget), t)}<button class="btn small">${escapeHtml(m.save)}</button></form>
<form method="post" action="/dashboard/budgets" class="pager">${hidden("csrf", csrf)}${hidden("id", budget.id)}${hidden("intent", "delete")}<button class="btn danger small" aria-label="${escapeHtml(`${m.remove}: ${budget.name}`)}">${escapeHtml(m.remove)}</button></form>
</details></div>`;
}

function debugCaptureCard(view: BudgetsView, csrf: string, t: UsageMessages): string {
  const m = t.debug;
  const on = view.debugUntil > view.now;
  const state = on
    ? `<span class="badge ok">${escapeHtml(m.on)}</span> <small class="muted">${escapeHtml(m.until(timeText(view.debugUntil)))}</small>`
    : `<span class="badge">${escapeHtml(m.off)}</span>`;
  return `<section class="card"><div class="row spread"><h2>${escapeHtml(m.title)}</h2><span class="row">${state}</span></div>
<p class="card-intro">${escapeHtml(m.body)}</p>
<form method="post" action="/dashboard/debug-capture">${hidden("csrf", csrf)}${hidden("enabled", on ? "0" : "1")}<button class="btn ${on ? "danger" : "secondary"} small">${escapeHtml(on ? m.turnOff : m.turnOn)}</button></form></section>`;
}

export function budgetsPage(ctx: UsagePageContext, view: BudgetsView): string {
  const t = messagesFor(ctx.prefs.lang).usage;
  const m = t.budgets;
  const { csrf } = ctx;
  const list = view.statuses.length
    ? view.statuses.map((s) => budgetItem(s, view, csrf, t)).join("")
    : `<p class="muted">${escapeHtml(m.empty)}</p>`;
  const draft = view.draft && !view.draft.id ? view.draft.values : {};
  return usageShell(
    ctx,
    "budgets",
    { title: m.title },
    `<div class="notice warn"><p>${escapeHtml(m.caveat)}</p><small class="muted">${escapeHtml(m.caveatEstimate)}</small></div>
<section class="card"><h2>${escapeHtml(m.yours(count(view.statuses.length)))}</h2>
<p class="card-intro">${escapeHtml(m.yoursIntro)}</p>
${list}</section>
<section class="card"><h2>${escapeHtml(m.create)}</h2>
<p class="card-intro">${escapeHtml(m.createHint)}</p>
<form method="post" action="/dashboard/budgets">${hidden("csrf", csrf)}${hidden("intent", "create")}${budgetFields(draft, t)}
<button class="btn small">${escapeHtml(m.createButton)}</button></form></section>
${debugCaptureCard(view, csrf, t)}`,
  );
}
