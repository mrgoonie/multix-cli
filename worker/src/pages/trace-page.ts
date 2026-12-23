/**
 * One run's trace: timeline, every recorded fact, adjustments (with a form
 * to add one) and, when captured, the redacted stderr tail behind a POST
 * (reading it is logged).
 */

import { escapeHtml } from "../http-responses.js";
import type { EventDetail } from "../usage/usage-service.js";
import type { UsageEvent, UsageSpan } from "../usage/usage-types.js";
import type { UsageMessages } from "./i18n-usage-en.js";
import { messagesFor } from "./i18n.js";
import { spanWaterfall } from "./svg-charts.js";
import {
  bytesText,
  count,
  durationText,
  estHtml,
  eventCostHtml,
  money,
  statusHtml,
  timeText,
  zoneLabel,
} from "./usage-format.js";
import {
  type UsagePageContext,
  dataTable,
  hidden,
  selectOptions,
  usageShell,
} from "./usage-shell.js";

const DAY = 86_400_000;

export interface TraceView {
  detail: EventDetail;
  /** Minutes east of UTC for the shown times. */
  tz: number;
  /** Set on the response to "Show debug log" only. */
  debugLog?: string | null;
}

const text = (v: string | number | null | undefined) =>
  v === null || v === undefined || v === "" ? "–" : escapeHtml(String(v));
const mono = (v: string | null) => (v ? `<span class="mono">${escapeHtml(v)}</span>` : "–");

/** `<dl>` rows; values are trusted markup. */
function facts(rows: Array<[label: string, valueHtml: string]>): string {
  return `<dl class="facts">${rows.map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${value}</dd>`).join("")}</dl>`;
}

function spansOf(e: UsageEvent): UsageSpan[] {
  if (e.spans.length > 0) return e.spans;
  if (e.finishedAt !== null) return [{ name: "run", start: e.startedAt, end: e.finishedAt }];
  return [];
}

function runFacts(e: UsageEvent, tz: number, t: UsageMessages): string {
  const f = t.trace.facts;
  const model =
    e.modelResolved && e.modelRequested && e.modelResolved !== e.modelRequested
      ? `${escapeHtml(e.modelRequested)} → ${escapeHtml(e.modelResolved)}`
      : text(e.modelResolved ?? e.modelRequested);
  const error =
    e.errorCode || e.errorReason
      ? `${text(e.errorCode)}${e.errorReason ? ` <small class="muted" lang="en">${escapeHtml(e.errorReason)}</small>` : ""}`
      : "–";
  return facts([
    [f.status, statusHtml(e.status, t)],
    [f.error, error],
    [f.command, mono(e.command)],
    [f.task, text(e.task)],
    [f.scene, text(e.scene)],
    [f.provider, text(e.provider)],
    [f.model, model],
    [f.source, text(t.sources[e.source] ?? e.source)],
    [f.client, text(e.clientId)],
    [f.project, text(e.project)],
    [f.started, text(timeText(e.startedAt, tz))],
    [f.running, text(timeText(e.runningAt, tz))],
    [f.finished, text(timeText(e.finishedAt, tz))],
    [f.duration, text(durationText(e.durationMs))],
    [f.attempt, text(e.attempt)],
    [f.outputs, `${count(e.outputCount)} · ${escapeHtml(bytesText(e.outputBytes))}`],
    [f.eventId, mono(e.id)],
    [f.traceId, mono(e.traceId)],
    [f.operationId, mono(e.operationId)],
    [f.jobId, mono(e.jobId)],
    [f.historyId, mono(e.historyId)],
    [f.providerIds, mono(e.providerIds.join(", "))],
  ]);
}

function costFacts(e: UsageEvent, t: UsageMessages): string {
  const m = t.trace;
  const f = m.facts;
  const rate = [e.rateSource, e.rateVersion, e.rateEffective ? m.rateFrom(e.rateEffective) : null]
    .filter(Boolean)
    .join(" · ");
  return facts([
    [
      f.charge,
      `${text(m.charge[e.chargeState])}${e.chargeState === "uncertain" ? ` <small class="unknown">${escapeHtml(t.uncertainHelp)}</small>` : ""}`,
    ],
    [f.reported, e.actualCostUsd === null ? "–" : text(money(e.actualCostUsd))],
    [
      f.estimated,
      e.estimatedCostUsd === null ? "–" : `${text(money(e.estimatedCostUsd))}${estHtml(t)}`,
    ],
    [
      f.quote,
      e.quote
        ? text(m.quote(money(e.quote.expectedUsd), money(e.quote.highUsd), e.quote.proven))
        : "–",
    ],
    [f.adjustments, e.adjustmentUsd === 0 ? "–" : text(money(e.adjustmentUsd))],
    [f.provenance, text(m.provenance[e.provenance])],
    [f.rate, text(rate)],
  ]);
}

function usageFacts(e: UsageEvent, t: UsageMessages): string {
  const m = t.trace;
  const f = m.facts;
  const tokens =
    e.tokensTotal === null && e.tokensInput === null && e.tokensOutput === null
      ? null
      : [
          m.tokens(count(e.tokensInput), count(e.tokensOutput)),
          e.tokensThinking === null ? "" : m.tokensThinking(count(e.tokensThinking)),
          e.tokensTotal === null ? "" : m.tokensTotal(count(e.tokensTotal)),
        ]
          .filter(Boolean)
          .join(" · ");
  const credits =
    e.credits === null ? null : `${count(e.credits)}${e.creditsUnit ? ` ${e.creditsUnit}` : ""}`;
  const http =
    e.httpRequests === null
      ? null
      : m.http(count(e.httpRequests), count(e.httpErrors), durationText(e.httpMs));
  const metrics = Object.entries(e.metrics)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
  return facts([
    [f.tokens, text(tokens)],
    [f.characters, count(e.characters)],
    [f.audioSeconds, count(e.audioSeconds)],
    [f.credits, text(credits)],
    [f.http, text(http)],
    [f.metrics, text(metrics)],
  ]);
}

function outputsTable(e: UsageEvent, t: UsageMessages): string {
  const m = t.trace;
  if (e.outputs.length === 0) return `<p class="muted">${escapeHtml(m.noOutputs)}</p>`;
  const rows = e.outputs
    .map(
      (o) =>
        `<tr><td class="wrap">${escapeHtml(o.name)}</td><td>${text(o.mime)}</td><td class="num">${escapeHtml(bytesText(o.bytes))}</td><td class="num">${o.durationS === undefined ? "–" : escapeHtml(`${o.durationS} s`)}</td><td>${o.stored === undefined ? "–" : escapeHtml(o.stored ? m.yes : m.no)}</td><td class="mono wrap">${text(o.sha256)}</td></tr>`,
    )
    .join("");
  const c = m.outputColumns;
  return dataTable(
    m.outputs,
    [c.name, c.mime, { num: c.size }, { num: c.length }, c.stored, c.hash],
    rows,
  );
}

function adjustmentsCard(view: TraceView, csrf: string, t: UsageMessages): string {
  const m = t.trace;
  const { event, adjustments } = view.detail;
  const rows = adjustments
    .map(
      (a) =>
        `<tr><td>${escapeHtml(timeText(a.createdAt, view.tz))}</td><td>${escapeHtml(m.kinds[a.kind] ?? a.kind)}</td><td class="num">${escapeHtml(money(a.amountUsd))}</td><td class="wrap">${escapeHtml(a.reason)}</td><td class="wrap"><small class="muted">${escapeHtml(a.actor)}</small></td></tr>`,
    )
    .join("");
  const c = m.adjustmentColumns;
  const list = rows
    ? dataTable(m.adjustments, [c.when, c.kind, { num: c.amount }, c.reason, c.by], rows)
    : `<p class="muted">${escapeHtml(m.noAdjustments)}</p>`;
  const kinds = Object.entries(m.kindOptions);
  return `<section class="card"><h2>${escapeHtml(m.adjustments)}</h2>${list}
<form method="post" action="/dashboard/traces/${encodeURIComponent(event.id)}/adjustments">${hidden("csrf", csrf)}
<div class="form-grid">
<label>${escapeHtml(c.kind)}<select name="kind">${selectOptions(kinds, "refund")}</select></label>
<label>${escapeHtml(m.amount)}<input type="number" name="amount_usd" step="any" required></label>
<label>${escapeHtml(m.reason)}<input type="text" name="reason" required maxlength="200" placeholder="${escapeHtml(m.reasonHint)}"></label>
</div><button class="btn small">${escapeHtml(m.addAdjustment)}</button></form></section>`;
}

function debugCard(view: TraceView, csrf: string, t: UsageMessages): string {
  const m = t.trace;
  const { event, hasDebugLog } = view.detail;
  const card = (intro: string, body: string) =>
    `<section class="card"><h2>${escapeHtml(m.debugTitle)}</h2><p class="card-intro">${escapeHtml(intro)}</p>${body}</section>`;
  if (view.debugLog === null) return card(m.debugGone, "");
  if (view.debugLog !== undefined) {
    return card(m.debugShown, `<pre>${escapeHtml(view.debugLog)}</pre>`);
  }
  if (!hasDebugLog) return "";
  return card(
    m.debugOffer,
    `<form method="post" action="/dashboard/traces/${encodeURIComponent(event.id)}/debug-log">${hidden("csrf", csrf)}<button class="btn secondary small">${escapeHtml(m.debugShow)}</button></form>`,
  );
}

/** Runs that share the trace (one workflow run) are found by its id near this run's start. */
function relatedLink(e: UsageEvent, t: UsageMessages): string {
  if (e.traceId === e.id || e.traceId === e.jobId) return "";
  const params = new URLSearchParams({
    from: new Date(e.startedAt - 2 * DAY).toISOString(),
    to: new Date(e.startedAt + 2 * DAY).toISOString(),
    q: e.traceId,
  });
  return ` · <a href="${escapeHtml(`/dashboard/traces?${params}`)}">${escapeHtml(t.trace.related)}</a>`;
}

const allTraces = (t: UsageMessages) =>
  `<p><a href="/dashboard/traces">← ${escapeHtml(t.trace.all)}</a></p>`;

export function tracePage(ctx: UsagePageContext, view: TraceView): string {
  const t = messagesFor(ctx.prefs.lang).usage;
  const m = t.trace;
  const e = view.detail.event;
  return usageShell(
    ctx,
    "traces",
    { title: e.command, before: allTraces(t) },
    `<p>${statusHtml(e.status, t)} · ${escapeHtml(timeText(e.startedAt, view.tz))} ${zoneLabel(view.tz)} · ${eventCostHtml(e, t)}${relatedLink(e, t)}</p>
<section class="card"><h2>${escapeHtml(m.timeline)}</h2>${spanWaterfall(spansOf(e), m.timelineChart(e.id), t)}</section>
<div class="grid2">
<section class="card"><h2>${escapeHtml(m.run)}</h2>${runFacts(e, view.tz, t)}</section>
<div><section class="card"><h2>${escapeHtml(m.cost)}</h2>${costFacts(e, t)}</section>
<section class="card"><h2>${escapeHtml(m.usage)}</h2>${usageFacts(e, t)}</section></div>
</div>
<section class="card"><h2>${escapeHtml(m.outputs)}</h2>${outputsTable(e, t)}</section>
${adjustmentsCard(view, ctx.csrf, t)}
${debugCard(view, ctx.csrf, t)}`,
  );
}

export function traceNotFoundPage(ctx: UsagePageContext): string {
  const t = messagesFor(ctx.prefs.lang).usage;
  return usageShell(
    ctx,
    "traces",
    { title: t.trace.notFound, lede: t.trace.notFoundBody, before: allTraces(t) },
    "",
  );
}
