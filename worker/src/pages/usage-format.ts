/**
 * Formatting shared by the usage dashboard pages. Every helper returns HTML
 * that is already escaped (or plain text safe to embed). A cost nobody
 * measured is shown as unknown, never as $0; estimates are marked.
 */

import { escapeHtml } from "../http-responses.js";
import type { UsageEvent, UsageStatus } from "../usage/usage-types.js";
import type { UsageMessages } from "./i18n-usage-en.js";

/**
 * USD with enough decimals to be meaningful: two at $1 and above, at least
 * four below (`$0.0400`), more for tiny amounts (`$0.00012`).
 */
export function money(usd: number): string {
  if (!Number.isFinite(usd)) return "unknown";
  const abs = Math.abs(usd);
  const sign = usd < 0 ? "-" : "";
  if (abs === 0) return "$0.00";
  if (abs >= 1) {
    return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  const decimals = Math.min(8, Math.max(4, Math.ceil(-Math.log10(abs)) + 1));
  return `${sign}$${abs.toFixed(decimals)}`;
}

export function count(n: number | null | undefined): string {
  return n === null || n === undefined ? "–" : n.toLocaleString("en-US");
}

export function durationText(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "–";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes} m ${String(seconds).padStart(2, "0")} s`;
}

export function bytesText(n: number | null | undefined): string {
  if (n === null || n === undefined) return "–";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function percentText(n: number | null | undefined): string {
  return n === null || n === undefined ? "–" : `${n}%`;
}

/** Minute-precision time at `tzMinutes` east of UTC (default: UTC). */
export function timeText(ms: number | null | undefined, tzMinutes = 0): string {
  if (ms === null || ms === undefined) return "–";
  return new Date(ms + tzMinutes * 60_000).toISOString().slice(0, 16).replace("T", " ");
}

/** YYYY-MM-DD at `tzMinutes` east of UTC, for date inputs. */
export function isoDay(ms: number, tzMinutes = 0): string {
  return new Date(ms + tzMinutes * 60_000).toISOString().slice(0, 10);
}

/** `UTC`, `UTC+7` or `UTC−3:30`. */
export function zoneLabel(tzMinutes: number): string {
  if (tzMinutes === 0) return "UTC";
  const abs = Math.abs(tzMinutes);
  const minutes = abs % 60;
  return `UTC${tzMinutes < 0 ? "−" : "+"}${Math.floor(abs / 60)}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}`;
}

function titled(className: string, label: string, help: string): string {
  return `<span class="${className}" title="${escapeHtml(help)}">${escapeHtml(label)}</span>`;
}

export const unknownHtml = (t: UsageMessages) => titled("unknown", t.unknown, t.unknownHelp);
export const estHtml = (t: UsageMessages) => ` ${titled("est", t.est, t.estHelp)}`;

/** One event's cost as HTML: reported, estimated (marked), unknown, no charge or pending. */
export function eventCostHtml(e: UsageEvent, t: UsageMessages): string {
  if (e.actualCostUsd !== null) return escapeHtml(money(e.actualCostUsd + e.adjustmentUsd));
  if (e.estimatedCostUsd !== null) {
    return `${escapeHtml(money(e.estimatedCostUsd + e.adjustmentUsd))}${estHtml(t)}`;
  }
  if (e.countedElsewhere) return titled("muted", t.countedElsewhere, t.countedElsewhereHelp);
  if (e.chargeState === "pending") return `<span class="muted">${escapeHtml(t.pending)}</span>`;
  if (e.chargeState === "no_charge") return `<span class="muted">${escapeHtml(t.noCharge)}</span>`;
  if (e.adjustmentUsd !== 0) {
    return `${unknownHtml(t)} <small>(${escapeHtml(t.adjusted(money(e.adjustmentUsd)))})</small>`;
  }
  return unknownHtml(t);
}

/** A known total followed by how many runs had no price, so a partial sum never reads as complete. */
export function knownWithUnknown(usd: number, unknownRuns: number, t: UsageMessages): string {
  const total = escapeHtml(money(usd));
  if (unknownRuns <= 0) return total;
  return `${total} <small class="unknown">${escapeHtml(t.plusUnknown(count(unknownRuns)))}</small>`;
}

export function statusHtml(status: UsageStatus, t: UsageMessages): string {
  return `<span class="run-${escapeHtml(status)}">${escapeHtml(t.statuses[status] ?? status)}</span>`;
}
