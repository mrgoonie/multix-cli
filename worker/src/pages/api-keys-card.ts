/**
 * Dashboard card for creating, listing, editing scopes and revoking REST API keys.
 * A new key is rendered once, in the response to the create request, and is
 * never stored or shown again.
 */

import {
  API_KEY_SCOPES,
  type ApiKeyScope,
  DEFAULT_API_KEY_SCOPES,
  effectiveScopes,
} from "../accounts/api-key-scopes.js";
import type { ApiKeyRecord } from "../accounts/api-key-store.js";
import { MAX_API_KEYS_PER_ACCOUNT } from "../accounts/api-key-store.js";
import { escapeHtml } from "../http-responses.js";
import { copyField } from "./copy-button.js";
import type { Lang, Messages } from "./i18n.js";
import { formatDate } from "./page-layout.js";

/** A key created by this request, shown once. */
export interface NewApiKey {
  name: string;
  key: string;
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
}

/** The one-time display of a new key, placed at the top of the page. */
export function newApiKeyNotice(created: NewApiKey, t: Messages, lang: Lang): string {
  return `<section class="card" id="new-api-key" aria-labelledby="new-api-key-h">
<h2 id="new-api-key-h">${t.apiKeys.newHeading(created.name)}</h2>
<p>${escapeHtml(t.apiKeys.newBody)}</p>
${copyField(created.key, t.apiKeys.newLabel, "new-api-key-value", lang)}
</section>`;
}

function scopeChoices(t: Messages, legend: string, selected: readonly ApiKeyScope[]): string {
  const a = t.apiKeys;
  const boxes = API_KEY_SCOPES.map((scope) => {
    const checked = selected.includes(scope) ? " checked" : "";
    return `<label class="scope-choice"><input type="checkbox" name="scope" value="${scope}"${checked}> <span class="mono">${scope}</span> <small class="muted">${escapeHtml(a.scopeHelp[scope])}</small></label>`;
  }).join("");
  return `<fieldset class="scopes"><legend>${escapeHtml(legend)}</legend>${boxes}</fieldset>`;
}

export function apiKeysCard(
  keys: ApiKeyRecord[],
  csrf: string,
  origin: string,
  t: Messages,
): string {
  const a = t.apiKeys;
  const rows = keys
    .map((k) => {
      const scopes = effectiveScopes(k.scopes);
      const fields = hidden("csrf", csrf) + hidden("id", k.id);
      return `<tr><td>
<div class="row spread">
<div><strong>${escapeHtml(k.name)}</strong> <span class="mono muted">${escapeHtml(k.prefix)}…</span></div>
<form method="post" action="/dashboard/api-keys">${fields}<button class="btn danger small" name="intent" value="revoke" aria-label="${escapeHtml(`${a.revoke} ${k.name}`)}">${escapeHtml(a.revoke)}</button></form>
</div>
<small class="muted">${a.created(formatDate(k.createdAt))} · ${escapeHtml(a.scopes)}: <span class="mono">${escapeHtml(scopes.join(", ") || a.noScopes)}</span></small>
<details>
<summary class="small" style="cursor:pointer;padding:var(--mx-space-2) 0" aria-label="${escapeHtml(`${a.editScopes} ${k.name}`)}">${escapeHtml(a.editScopes)}</summary>
<form method="post" action="/dashboard/api-keys" class="row" autocomplete="off">
${fields}${hidden("original_scopes", scopes.join(","))}
${scopeChoices(t, a.editScopesLegend, scopes)}
<button class="btn small" name="intent" value="update-scopes" aria-label="${escapeHtml(`${a.saveScopes} ${k.name}`)}">${escapeHtml(a.saveScopes)}</button>
</form>
</details>
</td></tr>`;
    })
    .join("");
  const list = rows ? `<table>${rows}</table>` : `<p class="muted">${escapeHtml(a.none)}</p>`;
  const create =
    keys.length < MAX_API_KEYS_PER_ACCOUNT
      ? `<form method="post" action="/dashboard/api-keys" class="row" autocomplete="off" style="margin-top:var(--mx-space-4)">
${hidden("csrf", csrf)}
<input type="text" name="name" required maxlength="64" placeholder="${escapeHtml(a.namePlaceholder)}" aria-label="${escapeHtml(a.nameLabel)}" spellcheck="false">
<button class="btn small" name="intent" value="create">${escapeHtml(a.create)}</button>
${scopeChoices(t, a.scopesLegend, DEFAULT_API_KEY_SCOPES)}
</form>`
      : `<p class="muted"><small>${escapeHtml(a.limit(MAX_API_KEYS_PER_ACCOUNT))}</small></p>`;
  return `<section class="card" id="api-keys" aria-labelledby="api-keys-h">
<h2 id="api-keys-h">${escapeHtml(a.heading)}</h2>
<p class="card-intro">${a.intro(origin)}</p>
${list}
${create}
</section>`;
}
