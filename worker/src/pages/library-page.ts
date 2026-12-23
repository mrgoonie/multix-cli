/** Media library tab: the account's files with filters, links to open them, and a small upload form. */

import { escapeHtml } from "../http-responses.js";
import type { AssetView } from "../library/library-service.js";
import { ASSET_SOURCES, MEDIA_KINDS } from "../library/library-types.js";
import { MAX_DIRECT_UPLOAD_BYTES } from "../library/upload-input.js";
import type { LibraryMessages } from "./i18n-library-en.js";
import { messagesFor } from "./i18n.js";
import { pager } from "./usage-components.js";
import { bytesText, count, timeText } from "./usage-format.js";
import {
  type UsagePageContext,
  dataTable,
  hidden,
  selectOptions,
  usageShell,
} from "./usage-shell.js";

export const LIBRARY_PATH = "/dashboard/library";
export const LIBRARY_FILTERS = ["q", "kind", "source"] as const;

export interface LibraryPageView {
  filter: Partial<Record<(typeof LIBRARY_FILTERS)[number], string>>;
  assets: AssetView[];
  next: string | null;
  paged: boolean;
  storageConfigured: boolean;
  pendingJobs: number;
}

function row(asset: AssetView, m: LibraryMessages): string {
  const { origin, status } = asset;
  const from = [origin.command, origin.model].filter(Boolean).join(" · ");
  const name =
    status === "ready"
      ? `<a href="${LIBRARY_PATH}/${asset.id}/open" target="_blank" rel="noopener">${escapeHtml(asset.name)}</a>`
      : escapeHtml(asset.name);
  const problem =
    status === "ready"
      ? ""
      : ` · <span class="unknown">${escapeHtml(status === "missing" ? m.missing : m.disconnected)}</span>`;
  return `<tr><td class="wrap">${name}<br><small class="muted">${escapeHtml(m.sources[asset.source])}${problem}</small></td><td>${escapeHtml(m.kinds[asset.kind])}</td><td class="num">${bytesText(asset.bytes)}</td><td>${timeText(Date.parse(asset.created_at))}</td><td class="wrap"><small>${escapeHtml(from || "–")}</small></td></tr>`;
}

export function libraryPage(ctx: UsagePageContext, view: LibraryPageView): string {
  const messages = messagesFor(ctx.prefs.lang);
  const { usage: t, library: m } = messages;
  const { filter } = view;
  const params = new URLSearchParams();
  for (const name of LIBRARY_FILTERS) if (filter[name]) params.set(name, filter[name]);
  const c = m.columns;
  const table = view.assets.length
    ? dataTable(
        m.files,
        [c.name, c.kind, { num: c.size }, c.added, c.from],
        view.assets.map((asset) => row(asset, m)).join(""),
      )
    : `<p class="muted">${escapeHtml(params.size || view.paged ? m.noMatch : m.empty)}</p>`;
  const older = view.next ? { name: "cursor", value: view.next } : null;
  const pending = view.pendingJobs
    ? `<p class="muted">${escapeHtml(m.pending(count(view.pendingJobs)))}</p>`
    : "";
  const add = view.storageConfigured
    ? `<form method="post" action="${LIBRARY_PATH}/upload" enctype="multipart/form-data">${hidden("csrf", ctx.csrf)}<div class="form-grid"><label>${escapeHtml(m.choose)}<input type="file" name="file" required></label></div><div class="row"><button class="btn small">${escapeHtml(m.upload)}</button><small class="muted">${escapeHtml(m.addHelp(bytesText(MAX_DIRECT_UPLOAD_BYTES)))}</small></div></form>`
    : `<p>${escapeHtml(m.noStorage)} <a href="/dashboard#storage">${escapeHtml(t.nav.settings)}</a></p>`;
  const any = ["", m.any] as const;
  return usageShell(
    ctx,
    "library",
    { title: m.title, lede: m.lede },
    `<section class="card"><form method="get" action="${LIBRARY_PATH}" aria-label="${escapeHtml(m.filters)}"><div class="form-grid">
<label>${escapeHtml(m.search)}<input type="search" name="q" value="${escapeHtml(filter.q ?? "")}" maxlength="200"></label>
<label>${escapeHtml(m.kind)}<select name="kind">${selectOptions([any, ...MEDIA_KINDS.map((k) => [k, m.kinds[k]] as const)], filter.kind)}</select></label>
<label>${escapeHtml(m.source)}<select name="source">${selectOptions([any, ...ASSET_SOURCES.map((s) => [s, m.sources[s]] as const)], filter.source)}</select></label>
</div><div class="row"><button class="btn small">${escapeHtml(t.apply)}</button><a class="btn secondary small" href="${LIBRARY_PATH}">${escapeHtml(t.reset)}</a></div></form></section>
<section class="card"><h2>${escapeHtml(m.files)}</h2>${pending}${table}${pager(LIBRARY_PATH, params, older, view.paged, t)}</section>
<section class="card"><h2>${escapeHtml(m.add)}</h2>${add}</section>`,
  );
}
