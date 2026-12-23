/**
 * Activities: the account's hash-chained audit log, newest first, with a
 * kind filter, search, date range, "Older" pages and a chain check.
 */

import { escapeHtml } from "../http-responses.js";
import type { Activity } from "../usage/usage-types.js";
import { USAGE_EN, type UsageMessages } from "./i18n-usage-en.js";
import { messagesFor } from "./i18n.js";
import { pager } from "./usage-components.js";
import { count, isoDay, timeText } from "./usage-format.js";
import { type UsagePageContext, dataTable, selectOptions, usageShell } from "./usage-shell.js";

/** Kind prefixes offered in the filter (the log matches a prefix ending in `.`). */
export const ACTIVITY_KIND_PREFIXES = Object.keys(USAGE_EN.activities.kinds) as Array<
  keyof UsageMessages["activities"]["kinds"]
>;

export interface ActivitiesQueryView {
  kind: string;
  q: string;
  from?: number;
  to?: number;
}

export interface ActivitiesView {
  query: ActivitiesQueryView;
  items: Activity[];
  next: number | null;
  /** Set when this page shows a page after the first. */
  before?: number;
  verify?: { ok: boolean; checked: number; brokenAtSeq: number | null };
}

function queryParams(q: ActivitiesQueryView): URLSearchParams {
  const params = new URLSearchParams();
  if (q.kind) params.set("kind", q.kind);
  if (q.q) params.set("q", q.q);
  if (q.from !== undefined) params.set("from", isoDay(q.from));
  if (q.to !== undefined) params.set("to", isoDay(q.to - 1));
  return params;
}

function metaHtml(meta: Activity["meta"]): string {
  const entries = Object.entries(meta);
  if (entries.length === 0) return "–";
  return entries
    .map(([k, v]) => `<span class="mono">${escapeHtml(k)}=${escapeHtml(String(v))}</span>`)
    .join(" ");
}

function verifyResult(v: ActivitiesView["verify"], t: UsageMessages): string {
  if (!v) return "";
  const text = v.ok
    ? t.activities.intact(count(v.checked))
    : t.activities.broken(String(v.brokenAtSeq), count(v.checked));
  return `<p class="notice${v.ok ? "" : " warn"}" role="status">${escapeHtml(text)}</p>`;
}

export function activitiesPage(ctx: UsagePageContext, view: ActivitiesView): string {
  const t = messagesFor(ctx.prefs.lang).usage;
  const m = t.activities;
  const { query } = view;
  const path = "/dashboard/activities";
  const kinds = [
    ["", m.allKinds] as const,
    ...ACTIVITY_KIND_PREFIXES.map((k) => [k, m.kinds[k]] as const),
  ];
  const rows = view.items
    .map(
      (a) =>
        `<tr><td class="num">${a.seq}</td><td>${escapeHtml(timeText(a.ts))}</td><td class="mono">${escapeHtml(a.kind)}</td><td class="wrap"><small>${escapeHtml(a.actor)}</small></td><td class="wrap mono">${escapeHtml(a.target ?? "–")}</td><td class="wrap"><small>${metaHtml(a.meta)}</small></td></tr>`,
    )
    .join("");
  const c = m.columns;
  const table = rows
    ? dataTable(m.log, [{ num: "#" }, c.when, c.kind, c.actor, c.target, c.details], rows)
    : `<p class="muted">${escapeHtml(m.empty)}</p>`;
  const base = queryParams(query);
  const verifyParams = new URLSearchParams(base);
  verifyParams.set("verify", "1");
  const older = view.next === null ? null : { name: "before", value: String(view.next) };
  return usageShell(
    ctx,
    "activities",
    { title: m.title, lede: m.lede },
    `${verifyResult(view.verify, t)}
<section class="card"><form method="get" action="${path}" aria-label="${escapeHtml(t.filter.label)}"><div class="form-grid">
<label>${escapeHtml(m.kind)}<select name="kind">${selectOptions(kinds, query.kind)}</select></label>
<label>${escapeHtml(m.search)}<input type="search" name="q" value="${escapeHtml(query.q)}" maxlength="100" placeholder="${escapeHtml(m.searchHint)}"></label>
<label>${escapeHtml(m.from)}<input type="date" name="from" value="${query.from === undefined ? "" : isoDay(query.from)}"></label>
<label>${escapeHtml(m.to)}<input type="date" name="to" value="${query.to === undefined ? "" : isoDay(query.to - 1)}"></label>
</div><div class="row"><button class="btn small">${escapeHtml(t.apply)}</button><a class="btn secondary small" href="${path}">${escapeHtml(t.reset)}</a></div>
</form></section>
<section class="card"><div class="row spread"><h2>${escapeHtml(m.log)}</h2><a class="btn secondary small" href="${escapeHtml(`${path}?${verifyParams}`)}">${escapeHtml(m.verify)}</a></div>
${table}${pager(path, base, older, view.before !== undefined, t)}</section>`,
  );
}
