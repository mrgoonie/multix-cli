/**
 * The shell every usage tab shares: its navigation, notice, heading and the
 * small building blocks (tables, hidden inputs) the tabs are made of.
 * Server-rendered links and forms only: no script.
 */

import { escapeHtml } from "../http-responses.js";
import { type Messages, messagesFor } from "./i18n.js";
import { type NoticeCode, isWarning } from "./notice-codes.js";
import { type NavItem, appShell } from "./page-layout.js";
import type { Preferences } from "./preferences.js";
import { USAGE_STYLES } from "./usage-styles.js";

export type UsageTab =
  | "overview"
  | "library"
  | "prompts"
  | "usage"
  | "budgets"
  | "traces"
  | "routes"
  | "activities";

/** A known notice, or a warning in plain text (a rejected filter or form). */
export type UsageNotice = { code: NoticeCode } | { warning: string };

/** What every usage page needs to know about the visitor and the request. */
export interface UsagePageContext {
  prefs: Preferences;
  /** This page's GET URL, or undefined when reloading it would lose what it shows. */
  here?: string;
  login: string;
  avatarUrl?: string;
  csrf: string;
  notice?: UsageNotice;
}

export function usageNav(t: Messages, current?: UsageTab): NavItem[] {
  const n = t.usage.nav;
  const tab = (id: UsageTab, icon: NavItem["icon"]): NavItem => ({
    href: `/dashboard/${id}`,
    label: n[id],
    icon,
    current: id === current,
  });
  return [
    tab("overview", "overview"),
    tab("library", "storage"),
    tab("prompts", "file"),
    tab("usage", "chart"),
    tab("budgets", "wallet"),
    tab("traces", "trace"),
    tab("routes", "route"),
    tab("activities", "activity"),
    { href: "/dashboard", label: n.settings, icon: "key" },
  ];
}

function noticeHtml(notice: UsageNotice | undefined, t: Messages): string {
  if (!notice) return "";
  const warn = "warning" in notice || isWarning(notice.code);
  const message = "warning" in notice ? notice.warning : t.notices[notice.code];
  return `<p class="notice${warn ? " warn" : ""}" role="status">${escapeHtml(message)}</p>`;
}

export interface UsageHeading {
  title: string;
  /** Plain text under the heading. */
  lede?: string;
  /** Trusted markup above the heading (a back link). */
  before?: string;
}

/** A usage tab: navigation, optional notice, heading, then `body` (trusted markup). */
export function usageShell(
  ctx: UsagePageContext,
  current: UsageTab,
  heading: UsageHeading,
  body: string,
): string {
  const t = messagesFor(ctx.prefs.lang);
  return appShell(
    {
      title: `${heading.title} · ${t.overview.title}`,
      prefs: ctx.prefs,
      here: ctx.here,
      navLabel: t.usage.nav.label,
      nav: usageNav(t, current),
      account: { login: ctx.login, avatarUrl: ctx.avatarUrl, csrf: ctx.csrf },
    },
    `<style>${USAGE_STYLES}</style>${noticeHtml(ctx.notice, t)}<section class="usage-head">${heading.before ?? ""}<h1>${escapeHtml(heading.title)}</h1>${heading.lede ? `<p class="lede">${escapeHtml(heading.lede)}</p>` : ""}</section>
${body}`,
  );
}

export function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
}

/** Column of a data table: its label, and whether it holds numbers. */
export type Column = string | { num: string };

/**
 * A table that scrolls sideways inside its own box on narrow screens. The
 * box takes keyboard focus, so it can be scrolled without a pointer.
 * `rows` is trusted markup.
 */
export function dataTable(label: string, columns: Column[], rows: string): string {
  const head = columns
    .map((c) =>
      typeof c === "string"
        ? `<th scope="col">${escapeHtml(c)}</th>`
        : `<th scope="col" class="num">${escapeHtml(c.num)}</th>`,
    )
    .join("");
  return `<div class="scroll" role="region" tabindex="0" aria-label="${escapeHtml(label)}"><table class="data"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function selectOptions(
  options: ReadonlyArray<readonly [value: string, label: string]>,
  selected: string | undefined,
): string {
  return options
    .map(
      ([value, label]) =>
        `<option value="${escapeHtml(value)}"${value === (selected ?? "") ? " selected" : ""}>${escapeHtml(label)}</option>`,
    )
    .join("");
}
