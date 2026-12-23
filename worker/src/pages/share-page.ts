/**
 * What visitors of a public link see: the files, or a form for the password,
 * or that the link does not work. They are anonymous, so the page shows names,
 * types, sizes and lengths and nothing else the library knows about a file.
 */

import { escapeHtml } from "../http-responses.js";
import type { AssetView } from "../library/library-views.js";
import { MAX_THUMBNAIL_BYTES, previewOf } from "../library/preview-types.js";
import type { ShareMessages } from "./i18n-share-en.js";
import { type Lang, messagesFor } from "./i18n.js";
import { publicPage } from "./page-layout.js";
import type { Preferences } from "./preferences.js";
import { bytesText, durationText } from "./usage-format.js";

const e = escapeHtml;

const STYLES = `
.share-head{margin-bottom:var(--mx-space-5)}
.share-head h1{font-size:var(--mx-text-2xl);overflow-wrap:anywhere}
.share-head p{margin:var(--mx-space-1) 0 0}
.share-files{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:var(--mx-space-4);list-style:none;margin:0;padding:0}
.share-files.one{grid-template-columns:minmax(0,1fr)}
.share-files>li{display:flex;flex-direction:column;min-width:0;background:var(--mx-surface);border:1px solid var(--mx-line);border-radius:var(--mx-radius-lg);overflow:hidden}
.share-media{position:relative;display:grid;place-items:center;width:100%;aspect-ratio:4/3;background:var(--mx-bg-deep);color:var(--mx-text-muted);font-family:var(--mx-font-mono);font-size:var(--mx-text-sm);text-decoration:none}
.share-media :is(img,video){position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
.share-media audio{width:calc(100% - var(--mx-space-5))}
.one .share-media{aspect-ratio:auto;height:min(70dvh,720px)}
.one .share-media.flat{height:180px}
.share-info{display:flex;align-items:center;justify-content:space-between;gap:var(--mx-space-3);padding:var(--mx-space-3) var(--mx-space-4);margin-top:auto}
.share-info div{min-width:0}
.share-info p{margin:0;overflow-wrap:anywhere}
.share-info .btn{flex:none;min-height:40px}
.share-pages{display:flex;gap:var(--mx-space-3);margin-top:var(--mx-space-5)}
`;

export interface VisitedFile {
  /** Address of the file in this link. */
  href: string;
  file: Pick<
    AssetView,
    "name" | "original_name" | "kind" | "mime" | "bytes" | "duration_s" | "status"
  >;
}

export interface VisitView {
  title: string;
  files: VisitedFile[];
  /** Addresses of the pages around this one. */
  previous: string | null;
  next: string | null;
}

const extension = (name: string): string => /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1] ?? "";

function fileItem({ href, file }: VisitedFile, t: ShareMessages["visit"], lang: Lang): string {
  const family = previewOf(file)?.family;
  const [src, name] = [e(href), e(file.name)];
  const label = extension(file.name) || messagesFor(lang).library.kindOne[file.kind];
  const media =
    family === "image" && file.bytes <= MAX_THUMBNAIL_BYTES
      ? `<a class="share-media" href="${src}"><img src="${src}" alt="${name}" loading="lazy" decoding="async"></a>`
      : family === "video"
        ? `<div class="share-media"><video controls playsinline preload="metadata" src="${src}#t=0.001" aria-label="${name}"></video></div>`
        : family === "audio"
          ? `<div class="share-media flat"><audio controls preload="metadata" src="${src}" aria-label="${name}"></audio></div>`
          : `<div class="share-media flat">${e(label.toUpperCase())}</div>`;
  const facts = [
    bytesText(file.bytes),
    file.duration_s === null ? "" : durationText(file.duration_s * 1000),
  ];
  const ready = file.status === "ready";
  const note = ready ? facts.filter(Boolean).join(" · ") : t.unavailable;
  const download = ready
    ? `<a class="btn secondary small" href="${src}?download=1" aria-label="${e(t.downloadName(file.name))}">${e(t.download)}</a>`
    : "";
  return `<li>${media}<div class="share-info"><div><p>${name}</p><p class="muted small">${e(note)}</p></div>${download}</div></li>`;
}

export function sharePage(view: VisitView, prefs: Preferences, here: string): string {
  const t = messagesFor(prefs.lang).share.visit;
  const { title, files, previous, next } = view;
  const turn = (href: string | null, label: string) =>
    href ? `<a class="btn secondary" href="${e(href)}">${e(label)}</a>` : "";
  const single = files.length === 1 && !previous && !next;
  const count = files.length > 0 && !previous && !next ? t.count(files.length) : "";
  return publicPage(
    title,
    `<style>${STYLES}</style><div class="share-head"><h1>${e(title)}</h1>${count ? `<p class="muted">${e(count)}</p>` : ""}</div>
${files.length > 0 ? `<ul class="share-files${single ? " one" : ""}">${files.map((file) => fileItem(file, t, prefs.lang)).join("\n")}</ul>` : `<p>${e(t.empty)}</p>`}
${previous || next ? `<nav class="share-pages">${turn(previous, t.previous)}${turn(next, t.next)}</nav>` : ""}`,
    prefs,
    { here, wide: true },
  );
}

/** Says nothing about what is behind the password, not even its title. */
export function shareLockedPage(
  action: string,
  prefs: Preferences,
  problem?: { wrong: true } | { busyMinutes: number },
): string {
  const t = messagesFor(prefs.lang).share.visit;
  const said = problem && ("wrong" in problem ? t.wrong : t.busy(problem.busyMinutes));
  return publicPage(
    t.lockedTitle,
    `<section class="panel"><h1>${e(t.lockedTitle)}</h1><p class="muted">${e(t.lockedBody)}</p>
${said ? `<p class="notice warn" role="alert">${e(said)}</p>` : ""}
<form method="post" action="${e(action)}"><div class="fields"><label>${e(t.password)}<input type="password" name="password" autocomplete="off" required maxlength="128"></label></div>
<p class="actions"><button class="btn">${e(t.unlock)}</button></p></form></section>`,
    prefs,
    { here: action },
  );
}

export function shareGonePage(prefs: Preferences, here: string): string {
  const t = messagesFor(prefs.lang).share.visit;
  return publicPage(
    t.goneTitle,
    `<section class="panel"><h1>${e(t.goneTitle)}</h1><p>${e(t.goneBody)}</p></section>`,
    prefs,
    { here },
  );
}
