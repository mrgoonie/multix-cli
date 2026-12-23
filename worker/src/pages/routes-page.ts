/**
 * Provider routes: a GET form for one request and the plan for it. Read-only;
 * it has no field for a prompt or an image, because neither changes the
 * comparison and a query string is no place for them. Reasons come from the
 * planner in English.
 */

import { PORTABLE_MODELS } from "../../../src/routing/route-models.js";
import {
  ROUTE_POLICIES,
  ROUTE_TASKS,
  type RouteCandidate,
  type RoutePlan,
} from "../../../src/routing/route-types.js";
import { escapeHtml } from "../http-responses.js";
import type { RoutesMessages } from "./i18n-routes.js";
import { messagesFor } from "./i18n.js";
import { count, money, percentText, timeText } from "./usage-format.js";
import { type UsagePageContext, dataTable, selectOptions, usageShell } from "./usage-shell.js";

export const ROUTE_FORM_FIELDS = [
  "task",
  "model",
  "duration_s",
  "resolution",
  "aspect_ratio",
  "audio",
  "policy",
  "providers",
  "max_cost_usd",
] as const;

/** Raw form values, so a rejected form comes back as typed. */
export type RouteFormValues = Partial<Record<(typeof ROUTE_FORM_FIELDS)[number], string>>;

export interface RoutesView {
  values: RouteFormValues;
  plan?: RoutePlan;
  fallback: boolean;
}

function form(v: RouteFormValues, t: RoutesMessages): string {
  const select = (
    name: string,
    label: string,
    options: ReadonlyArray<readonly [string, string]>,
    selected: string | undefined,
  ) =>
    `<label>${escapeHtml(label)}<select name="${name}">${selectOptions(options, selected)}</select></label>`;
  const input = (name: keyof RouteFormValues, label: string, hint = "", mode = "text") =>
    `<label>${escapeHtml(label)}<input type="text" name="${name}" value="${escapeHtml(v[name] ?? "")}" maxlength="64" inputmode="${mode}" placeholder="${escapeHtml(hint)}" spellcheck="false" autocapitalize="off"></label>`;
  return `<section class="card"><h2>${escapeHtml(t.form)}</h2><form method="get" action="/dashboard/routes"><div class="form-grid">
${select(
  "task",
  t.task,
  ROUTE_TASKS.map((k) => [k, t.tasks[k]] as const),
  v.task,
)}
${select(
  "model",
  t.model,
  PORTABLE_MODELS.map((m) => [m.id, m.name] as const),
  v.model,
)}
${input("duration_s", t.duration, "5", "numeric")}
${input("resolution", t.resolution, "1080p")}
${input("aspect_ratio", t.aspect, "16:9")}
${select(
  "audio",
  t.audio,
  [
    ["", t.audioDefault],
    ["on", t.on],
    ["off", t.off],
  ],
  v.audio,
)}
${select(
  "policy",
  t.policy,
  ["price", ...ROUTE_POLICIES.filter((p) => p !== "price")].map(
    (p) => [p, t.policies[p as keyof RoutesMessages["policies"]]] as const,
  ),
  v.policy,
)}
${input("providers", t.providers, "fal, wavespeed")}
${input("max_cost_usd", t.cap, "1.00", "decimal")}
</div><div class="row"><button class="btn small">${escapeHtml(t.compare)}</button><small class="muted">${escapeHtml(t.providersHint)}</small></div></form></section>`;
}

const reasons = (list: readonly string[]) =>
  list.map((r) => `<div lang="en">${escapeHtml(r)}</div>`).join("");

function row(c: RouteCandidate, plan: RoutePlan, t: RoutesMessages): string {
  const e = c.evidence;
  const price =
    c.price.usd === null
      ? `<span class="unknown">${escapeHtml(t.unknown)}</span>`
      : `${escapeHtml(money(c.price.usd))}${c.price.upper_bound === "proven" ? "" : ` <small class="muted">${escapeHtml(t.estimate)}</small>`}`;
  const success =
    e.operations === 0
      ? escapeHtml(t.noRuns)
      : `${percentText(e.success_rate === null ? null : Math.round(e.success_rate * 1000) / 10)} <small class="muted">${count(e.completed)}/${count(e.operations)}${e.sample === "low" ? ` · ${escapeHtml(t.fewRuns)}` : ""}</small>`;
  const first =
    plan.selected === c.offering ? ` <small class="muted">${escapeHtml(t.selected)}</small>` : "";
  return `<tr><td class="num">${c.rank ?? "–"}</td><td class="wrap"><span class="mono">${escapeHtml(c.offering)}</span>${first}</td><td class="wrap">${reasons(c.reasons)}</td><td class="num">${price}</td><td>${success}</td><td class="num">${e.p95_s === null ? "–" : `${count(e.p95_s)} s`}</td><td class="num">${e.cost_per_success_usd === null ? "–" : escapeHtml(money(e.cost_per_success_usd))}</td><td>${e.last_at ? escapeHtml(timeText(Date.parse(e.last_at), 0)) : "–"}</td></tr>`;
}

function planHtml(plan: RoutePlan, t: RoutesMessages): string {
  const c = t.columns;
  const table = plan.candidates.length
    ? dataTable(
        t.result,
        [
          { num: c.rank },
          c.route,
          c.why,
          { num: c.price },
          c.success,
          { num: c.p95 },
          { num: c.perSuccess },
          c.last,
        ],
        plan.candidates.map((x) => row(x, plan, t)).join(""),
      )
    : `<p class="muted">${escapeHtml(t.none)}</p>`;
  const excluded = plan.excluded.length
    ? `<section class="card"><h2>${escapeHtml(t.excluded)}</h2>${dataTable(
        t.excluded,
        [c.route, c.why],
        plan.excluded
          .map(
            (x) =>
              `<tr><td class="wrap"><span class="mono">${escapeHtml(x.offering)}</span></td><td class="wrap">${reasons(x.reasons)}</td></tr>`,
          )
          .join(""),
      )}</section>`
    : "";
  return `<section class="card"><h2>${escapeHtml(t.result)}</h2>${table}<p class="muted">${escapeHtml(t.footnote)}</p></section>${excluded}`;
}

export function routesPage(ctx: UsagePageContext, view: RoutesView): string {
  const t = messagesFor(ctx.prefs.lang).routes;
  return usageShell(
    ctx,
    "routes",
    { title: t.title, lede: t.lede },
    `${form(view.values, t)}${view.plan ? planHtml(view.plan, t) : ""}<p class="muted">${escapeHtml(view.fallback ? t.fallbackOn : t.fallbackOff)} ${escapeHtml(t.attempts)}</p>`,
  );
}
