/** Public links in the library: the form that makes one, and the page that lists them and shows a new one once. */

import { escapeHtml } from "../http-responses.js";
import { MIN_SHARE_PASSWORD_CHARS, type ShareView } from "../library/library-sharing.js";
import { copyField } from "./copy-button.js";
import type { ShareMessages } from "./i18n-share-en.js";
import { type Lang, messagesFor } from "./i18n.js";
import { LIBRARY_PATH, type LibraryQuery, libraryHref, queryText } from "./library-query.js";
import { LIBRARY_STYLES } from "./library-styles.js";
import { count, timeText } from "./usage-format.js";
import { type UsagePageContext, hidden, selectOptions, usageShell } from "./usage-shell.js";

export const SHARES_PATH = `${LIBRARY_PATH}/shares`;
/** Choice made for the visitor of the form: long enough to be useful, and it ends by itself. */
const DEFAULT_EXPIRY = "604800";

const e = escapeHtml;

const STYLES = `
.share-new{display:grid;gap:var(--mx-space-3);max-width:720px}.share-new p{margin:0}
.share-list{list-style:none;margin:0;padding:0;display:grid;gap:var(--mx-space-3)}
.share-list>li{display:flex;flex-wrap:wrap;gap:var(--mx-space-3);align-items:center;justify-content:space-between;margin:0}
.share-list>li>div{min-width:0;flex:1 1 240px}
.share-list p{margin:var(--mx-space-1) 0 0}
.share-list .title{display:flex;flex-wrap:wrap;gap:var(--mx-space-2);align-items:center;margin:0;overflow-wrap:anywhere}
`;

export interface ShareTarget {
  /** A file, in the version shown. */
  file?: { id: string; version: number };
  collection?: { id: string; name: string };
  title: string;
}

/** Closed until somebody wants to share, and then ready to send as it is. */
export function shareForm(
  target: ShareTarget,
  ctx: { query: LibraryQuery; csrf: string; lang: Lang; originalsPublic: boolean | null },
): string {
  const t = messagesFor(ctx.lang).share;
  const { file, collection } = target;
  const field = (label: string, control: string, help = "") =>
    `<label>${e(label)}${control}${help ? `<small>${e(help)}</small>` : ""}</label>`;
  const what = file
    ? `${hidden("id", file.id)}${hidden("version", String(file.version))}`
    : hidden("collection_id", collection?.id ?? "");
  return `<details class="lib-share"><summary>${e(collection ? t.shareCollection(collection.name) : t.share)}</summary>
<form method="post" action="${SHARES_PATH}" class="lib-fields">${hidden("csrf", ctx.csrf)}${hidden("back", queryText(ctx.query))}${hidden("intent", "create")}${what}
<p class="muted small">${e(t.seen)}</p>${ctx.originalsPublic ? `<p class="notice warn small">${e(t.originalsPublic)}</p>` : ""}
${field(t.heading, `<input type="text" name="title" value="${e(target.title)}" maxlength="200">`)}
${field(t.expires, `<select name="expires_in_seconds">${selectOptions(t.expiry, DEFAULT_EXPIRY)}</select>`)}
${field(t.password, `<input type="password" name="password" minlength="${MIN_SHARE_PASSWORD_CHARS}" maxlength="128" autocomplete="new-password">`, t.passwordHelp(MIN_SHARE_PASSWORD_CHARS))}
<label class="lib-check"><input type="checkbox" name="follow" value="true"> ${e(collection ? t.liveCollection : t.liveFile)}</label>
<button class="btn small">${e(t.create)}</button></form></details>`;
}

const time = (value: string) => `${timeText(Date.parse(value))} UTC`;

function shareItem(share: ShareView, csrf: string, t: ShareMessages): string {
  const active = share.state === "active";
  const facts = [
    share.kind === "asset" ? t.oneFile : t.collection,
    share.kind === "collection" && share.files !== null ? t.files(count(share.files)) : "",
    share.pinned ? "" : t.follows,
    share.password ? t.hasPassword : "",
    share.state === "revoked" ? "" : share.expires_at ? t.until(time(share.expires_at)) : t.noEnd,
    t.made(time(share.created_at)),
  ];
  const revoke = active
    ? `<form method="post" action="${SHARES_PATH}">${hidden("csrf", csrf)}${hidden("intent", "revoke")}${hidden("share_id", share.id)}<button class="btn danger small" aria-label="${e(t.revokeName(share.title))}">${e(t.revoke)}</button></form>`
    : "";
  return `<li class="card"><div><p class="title"><strong>${e(share.title)}</strong> <span class="badge${active ? " ok" : ""}">${e(t.states[share.state])}</span></p><p class="muted small">${facts.filter(Boolean).map(e).join(" · ")}</p></div>${revoke}</li>`;
}

export interface SharesView {
  shares: ShareView[];
  /** A link that was just made: the only time it is shown. */
  created?: { share: ShareView; url: string };
  back?: LibraryQuery;
}

export function sharesPage(ctx: UsagePageContext, { shares, created, back }: SharesView): string {
  const t = messagesFor(ctx.prefs.lang).share;
  const made = created
    ? `<section class="card share-new" aria-labelledby="share-new"><h2 id="share-new">${e(t.createdTitle)}</h2><p>${e(t.createdBody)}</p>${copyField(created.url, t.link, "share-url", ctx.prefs.lang)}</section>`
    : "";
  const warning = shares.some((share) => share.originals_public && share.state === "active")
    ? `<p class="notice warn">${e(t.originalsPublic)}</p>`
    : "";
  const library = back ? libraryHref(back) : LIBRARY_PATH;
  return usageShell(
    ctx,
    "library",
    {
      title: t.title,
      lede: t.lede,
      before: `<p><a href="${e(library)}">\u2190 ${e(t.toLibrary)}</a></p>`,
    },
    `<style>${LIBRARY_STYLES}${STYLES}</style>${made}${warning}
${shares.length > 0 ? `<ul class="share-list">${shares.map((share) => shareItem(share, ctx.csrf, t)).join("\n")}</ul>` : `<p class="muted">${e(t.none)}</p>`}`,
  );
}
