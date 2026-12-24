/**
 * Using library files in a run: what a file can become, the form of a command
 * or workflow with the account's files beside it, and how the run is going.
 * Links and forms only; client/run.ts adds choosing, dragging and updates.
 */

import { TASKS } from "../../../src/capabilities/capability-types.js";
import { escapeHtml } from "../http-responses.js";
import { CLI_CATALOG } from "../jobs/cli-catalog.js";
import type { JobOutput, JobStatus } from "../jobs/job-protocol.js";
import type { RerunProblem } from "../jobs/rerun.js";
import type { AssetView } from "../library/library-views.js";
import type { MediaAction } from "../library/media-actions.js";
import { MAX_DIRECT_UPLOAD_BYTES } from "../library/upload-input.js";
import { clientAssetUrl } from "./client-assets.js";
import { historyHref } from "./history-pages.js";
import type { LibraryMessages } from "./i18n-library-en.js";
import type { RunMessages } from "./i18n-run-en.js";
import { messagesFor } from "./i18n.js";
import { thumbnail } from "./library-items.js";
import { LIBRARY_PATH } from "./library-query.js";
import { LIBRARY_STYLES } from "./library-styles.js";
import type { FieldValues, RunField } from "./run-fields.js";
import { RUN_STYLES } from "./run-styles.js";
import { bytesText, money } from "./usage-format.js";
import { type UsagePageContext, hidden, selectOptions, usageShell } from "./usage-shell.js";

export const RUN_PATH = `${LIBRARY_PATH}/run`;
export const WORKFLOW_RUN_PATH = `${RUN_PATH}/workflow`;

/** The page a file or an earlier choice leads to. */
export const runHref = (params: Record<string, string | undefined>): string =>
  `${RUN_PATH}?${new URLSearchParams(
    Object.entries(params).filter((entry): entry is [string, string] => Boolean(entry[1])),
  )}`;

const page = (ctx: UsagePageContext, title: string, lede: string, back: string, body: string) =>
  usageShell(
    ctx,
    "library",
    { title, lede, before: back },
    `<style>${LIBRARY_STYLES}${RUN_STYLES}</style>${body}`,
  );
const backLink = (href: string, label: string) =>
  `<p><a href="${escapeHtml(href)}">\u2190 ${escapeHtml(label)}</a></p>`;
const fileHref = (id: string) => `${LIBRARY_PATH}?file=${encodeURIComponent(id)}`;

/** What each command does; an action only says what its input is. */
const ABOUT = new Map(
  CLI_CATALOG.groups.flatMap(({ commands }) => commands.map((c) => [c.command, c.description])),
);

export interface ChooserView {
  asset: AssetView;
  actions: MediaAction[];
  workflows: { uri: string; name: string; description: string }[];
}

/** What can be made with a file, by task; commands without a saved key come last. */
export function chooserPage(ctx: UsagePageContext, view: ChooserView): string {
  const { run: t, library: m } = messagesFor(ctx.prefs.lang);
  const { asset, actions, workflows } = view;
  const link = (action: MediaAction) => {
    const href = runHref({ use: `${action.command}:${action.input}`, file: asset.id });
    return `<li><a class="run-go" href="${escapeHtml(href)}"><span><strong>${escapeHtml(action.command)}</strong> <span class="muted">${escapeHtml(action.input)}</span></span><small>${escapeHtml(ABOUT.get(action.command) ?? action.description)}</small></a></li>`;
  };
  const card = (title: string, items: string) =>
    `<section class="card"><h2>${escapeHtml(title)}</h2><ul>${items}</ul></section>`;
  const cards = (some: MediaAction[]) =>
    `<div class="run-tasks">${[...TASKS, undefined]
      .map((task) => {
        const mine = some.filter(({ tasks }) => tasks[0] === task);
        return mine.length ? card(task ? t.tasks[task] : t.otherTask, mine.map(link).join("")) : "";
      })
      .join("")}</div>`;
  const ready = actions.filter(({ has_keys: usable }) => usable);
  const locked = actions.filter(({ has_keys: usable }) => !usable);
  const flows = workflows
    .map(
      ({ uri, name, description }) =>
        `<li><a class="run-go" href="${escapeHtml(runHref({ workflow: uri, file: asset.id }))}"><strong>${escapeHtml(name)}</strong><small>${escapeHtml(description)}</small></a></li>`,
    )
    .join("");
  const more = locked.length
    ? `<details class="run-more"${ready.length ? "" : " open"}><summary>${escapeHtml(t.withKey)}</summary><p><a href="/dashboard">${escapeHtml(t.addKey)}</a></p>${cards(locked)}</details>`
    : "";
  const problem =
    asset.status === "ready"
      ? ""
      : `<p class="notice warn">${escapeHtml(m.problems[asset.status === "missing" ? "file_missing" : "storage_disconnected"])}</p>`;
  return page(
    ctx,
    t.chooseTitle,
    t.chooseLede(asset.name),
    backLink(fileHref(asset.id), t.backToFile),
    `${problem}${flows ? `<div class="run-tasks">${card(t.workflows, flows)}</div>` : ""}${ready.length ? cards(ready) : ""}${more}${actions.length || flows ? "" : `<p>${escapeHtml(t.none)}</p>`}`,
  );
}

export interface FormView {
  title: string;
  description: string;
  /** The parameters that lead to this form, sent back with it. */
  target: { use?: string; workflow?: string; file?: string; again?: string };
  fields: RunField[];
  values: FieldValues;
  /** Names of files already chosen, by their reference. */
  names: Readonly<Record<string, string>>;
  maxCost: string;
  /** Whether the price can be asked for first. */
  priced: boolean;
  hasKeys: boolean;
  available: boolean;
  price?: { low: number | null; high: number | null };
  /** Whether an equal earlier result will do; undefined where that cannot be asked for. */
  reuse?: boolean;
  /** Whether results of the command can be handed out again at all. */
  reusable?: boolean;
  /** What stands in the way of making a file again, and what differs from the first run. */
  problems?: RerunProblem[];
}

function control(field: RunField, value: string): string {
  const id = `f-${escapeHtml(field.key)}`;
  const common = `id="${id}" name="${escapeHtml(field.key)}" aria-describedby="${id}-help"${field.required ? " required" : ""}`;
  const placeholder = field.preset ? ` placeholder="${escapeHtml(field.preset)}"` : "";
  if (field.type === "flag") {
    return `<input type="checkbox" ${common} value="1"${value ? " checked" : ""}>`;
  }
  if (field.type === "long" || field.multiple) {
    return `<textarea ${common} rows="${field.type === "long" ? 4 : 2}"${placeholder}>${escapeHtml(value)}</textarea>`;
  }
  const number = field.type === "number" ? ' inputmode="decimal"' : "";
  return `<input type="text" ${common}${number}${placeholder} value="${escapeHtml(value)}" autocomplete="off" spellcheck="false">`;
}

function fieldHtml(field: RunField, view: FormView, t: RunMessages, m: LibraryMessages): string {
  const value = view.values[field.key] ?? "";
  const id = `f-${escapeHtml(field.key)}`;
  const label = `<label for="${id}">${escapeHtml(field.label)}${field.required ? ` <small>(${escapeHtml(t.required)})</small>` : ""}</label>`;
  const help = [
    field.output ? t.outputHelp : field.help.replace(/[^.]$/, "$&."),
    field.multiple ? t.onePerLine : "",
    field.kinds ? t.fileHelp : "",
  ]
    .filter(Boolean)
    .join(" ");
  const about = `<small id="${id}-help">${escapeHtml(help)}</small>`;
  if (field.type === "choice") {
    const empty = field.preset ? `${t.standard} (${field.preset})` : t.standard;
    const options = [["", empty] as const, ...(field.choices ?? []).map((c) => [c, c] as const)];
    return `<div class="run-field">${label}<select id="${id}" name="${escapeHtml(field.key)}" aria-describedby="${id}-help"${field.required ? " required" : ""}>${selectOptions(options, value)}</select>${about}</div>`;
  }
  if (!field.kinds) {
    return `<div class="run-field">${label}${control(field, value)}${about}</div>`;
  }
  const names = value.split("\n").flatMap((line) => view.names[line.trim()] ?? []);
  const kinds = field.kinds.map((kind) => m.kinds[kind]).join(", ");
  return `<div class="run-field run-file" data-kinds="${field.kinds.join(" ")}"${field.multiple ? " data-multiple" : ""}>${label}${control(field, value)}
<div class="row"><button type="button" class="btn secondary small js-only" data-choose aria-label="${escapeHtml(`${t.choose}: ${field.label}`)}">${escapeHtml(t.choose)}</button><span class="muted">${escapeHtml(kinds)}</span></div>
<small class="run-chosen" data-chosen>${names.length ? escapeHtml(`${t.chosen}: ${names.join(", ")}`) : ""}</small><p class="lib-error" role="alert"></p>${about}</div>`;
}

export function runFormPage(ctx: UsagePageContext, view: FormView): string {
  const { run: t, library: m } = messagesFor(ctx.prefs.lang);
  const { target } = view;
  const show = (fields: RunField[]) => fields.map((f) => fieldHtml(f, view, t, m)).join("\n");
  const first = view.fields.filter((f) => f.main || view.values[f.key]);
  const rest = view.fields.filter((f) => !first.includes(f));
  const back = target.again
    ? backLink(historyHref(target.again.split("@")[0] ?? ""), t.backToFile)
    : target.file
      ? backLink(runHref({ file: target.file }), t.backToChoices)
      : backLink(LIBRARY_PATH, t.backToLibrary);
  const { price } = view;
  const known = price && price.high !== null;
  const priceNote = price
    ? `<p class="notice${known ? "" : " warn"}" role="status">${escapeHtml(known ? t.priceKnown(money(price.low ?? 0), money(price.high ?? 0)) : t.priceUnknown)}</p>`
    : "";
  // The cap of a workflow is part of what the account allowed.
  const cost =
    view.priced && !target.workflow
      ? `<div class="run-field"><label for="f-max">${escapeHtml(t.maxCost)}</label><input type="text" inputmode="decimal" id="f-max" name="max_cost_usd" value="${escapeHtml(view.maxCost)}" autocomplete="off" aria-describedby="f-max-help"><small id="f-max-help">${escapeHtml(t.maxCostHelp)}</small></div>`
      : "";
  const h = messagesFor(ctx.prefs.lang).history;
  const problems = view.problems?.length
    ? `<div class="notice${view.problems.some((p) => p.blocking) ? " warn" : ""}"><ul>${view.problems
        .map(
          ({ code, field, message }) =>
            `<li>${field ? `<strong>${escapeHtml(field.replace(/^\w+\./, ""))}</strong>: ` : ""}${escapeHtml(h.problems[code])} <small lang="en">${escapeHtml(message)}</small></li>`,
        )
        .join("")}</ul></div>`
    : "";
  const reuse =
    view.reuse === undefined || !view.reusable
      ? ""
      : `<div class="run-field"><label class="lib-check"><input type="checkbox" name="reuse" value="1"${view.reuse ? " checked" : ""} aria-describedby="f-reuse-help"> ${escapeHtml(h.reuse)}</label><small id="f-reuse-help">${escapeHtml(h.reuseHelp)}</small></div>`;
  const texts = {
    ...t.script,
    maxBytes: MAX_DIRECT_UPLOAD_BYTES,
    chosen: t.chosen,
    kinds: m.kinds,
  };
  const keys = view.hasKeys
    ? ""
    : `<p class="notice warn">${escapeHtml(t.noKey)}. <a href="/dashboard">${escapeHtml(t.addKey)}</a></p>`;
  const form = view.available
    ? `<form method="post" action="${RUN_PATH}" class="run-form card" data-run-form>
${hidden("csrf", ctx.csrf)}${hidden("use", target.use ?? "")}${hidden("workflow", target.workflow ?? "")}${hidden("file", target.file ?? "")}${hidden("again", target.again ?? "")}
${show(first)}
${rest.length ? `<details><summary>${escapeHtml(t.more)}</summary><div>${show(rest)}</div></details>` : ""}
${cost}${reuse}${priceNote}
<div class="row"><button class="btn" name="intent" value="run">${escapeHtml(t.run)}</button>${view.priced ? `<button class="btn secondary" name="intent" value="price">${escapeHtml(t.showPrice)}</button>` : ""}</div>
</form>`
    : `<p class="notice warn">${escapeHtml(t.noJobs)}</p>`;
  const picker =
    view.available && view.fields.some((f) => f.kinds)
      ? `<aside class="run-files card" data-files aria-labelledby="run-files-title"><h2 id="run-files-title" tabindex="-1">${escapeHtml(t.yourFiles)}</h2>
<p class="muted">${escapeHtml(t.pickHelp)}</p>
<input type="search" data-search aria-label="${escapeHtml(t.search)}" placeholder="${escapeHtml(t.search)}" maxlength="200">
<select data-kind aria-label="${escapeHtml(t.kind)}"></select>
<div data-list></div><p class="lib-error" role="alert"></p></aside>`
      : "";
  return page(
    ctx,
    view.title,
    view.description,
    back,
    `${keys}${problems}<div class="run" data-run data-text="${escapeHtml(JSON.stringify(texts))}">${form}${picker}</div>
<p class="lib-status" role="status" data-status></p>
<script type="module" src="${clientAssetUrl("run.js")}"></script>`,
  );
}

/** One page of the account's files as buttons, for the form's script. */
export function filesPart(assets: AssetView[], m: LibraryMessages, t: RunMessages): string {
  if (assets.length === 0) return `<p class="muted">${escapeHtml(t.noFiles)}</p>`;
  return `<ul>${assets
    .map((asset) => {
      const name = escapeHtml(asset.name);
      const ready = asset.status === "ready";
      const about = ready
        ? bytesText(asset.bytes)
        : asset.status === "missing"
          ? m.missing
          : m.disconnected;
      return `<li><button type="button" class="run-pick" draggable="${ready}" data-ref="${escapeHtml(asset.alias_ref ?? asset.ref)}" data-kind="${asset.kind}" data-name="${name}"${ready ? "" : " disabled"}>${thumbnail(asset, m)}<span class="lib-name" title="${name}">${name}</span><span class="lib-meta">${escapeHtml(about)}</span></button></li>`;
    })
    .join("")}</ul>`;
}

export interface StateView {
  id: string;
  status: JobStatus;
  outputs: JobOutput[];
  stdout: string;
  error?: string;
  note?: string;
  /** Steps of a workflow run. */
  steps?: StepLine[];
  /** Some steps finished although the run did not succeed. */
  partial?: boolean;
}

export interface StepLine {
  id: string;
  command: string;
  status: string;
  job_id: string | null;
  error?: string;
  /** What a step of a graph adds. */
  matrix?: Readonly<Record<string, string | number | boolean>>;
  provider?: string | null;
  charge?: string | null;
  reuse?: unknown;
}

const FINAL: readonly string[] = ["succeeded", "failed", "timed_out", "canceled"];
export const isOver = (status: string): boolean => FINAL.includes(status);

function stepHtml(step: StepLine, status: string, t: RunMessages): string {
  const about = [step.command, step.provider, ...Object.values(step.matrix ?? {})]
    .filter((part) => part !== null && part !== undefined)
    .join(", ");
  const unclear = step.charge === "unknown" && isOver(step.status);
  const link = `/dashboard/traces/${encodeURIComponent(step.job_id ?? "")}`;
  return `<li>${escapeHtml(step.id)} <span class="muted">${escapeHtml(about)}</span>: ${escapeHtml(status)}${step.reuse ? ` <small>${escapeHtml(t.stepReused)}</small>` : ""}${step.error ? `<br><small>${escapeHtml(step.error)}</small>` : ""}${unclear && step.job_id ? `<br><a href="${escapeHtml(link)}">${escapeHtml(t.stepUnclear)}</a>` : ""}</li>`;
}

export function stateHtml(view: StateView, ctx: UsagePageContext): string {
  const t = messagesFor(ctx.prefs.lang).run;
  const over = isOver(view.status);
  const word = (status: string) =>
    Object.hasOwn(t.status, status) ? t.status[status as JobStatus] : t.stepPending;
  const files = view.outputs
    .map(({ name, url, bytes }) => {
      const label = `${escapeHtml(name)} <span class="muted">${bytesText(bytes)}</span>`;
      return `<li>${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label}</li>`;
    })
    .join("");
  const steps = view.steps?.length
    ? `<h2>${escapeHtml(t.steps)}</h2>${view.partial ? `<p>${escapeHtml(t.partial)}</p>` : ""}<ol>${view.steps.map((s) => stepHtml(s, s.status === "skipped" ? t.stepSkipped : word(s.status), t)).join("")}</ol>`
    : "";
  const action = view.steps ? "stop-workflow" : "stop";
  const waiting = `<p class="muted">${escapeHtml(t.waiting)}</p><form method="post" action="${RUN_PATH}" class="row">${hidden("csrf", ctx.csrf)}${hidden("run_id", view.id)}<a class="btn secondary small" href="">${escapeHtml(t.checkAgain)}</a><button class="btn secondary small" name="intent" value="${action}">${escapeHtml(t.stop)}</button></form>`;
  const answer = view.stdout.trim()
    ? `<details${files ? "" : " open"}><summary>${escapeHtml(t.saidTitle)}</summary><pre>${escapeHtml(view.stdout)}</pre></details>`
    : "";
  return `<p role="status"><strong>${escapeHtml(word(view.status))}</strong></p>
${view.error ? `<h2>${escapeHtml(t.whatWentWrong)}</h2><pre>${escapeHtml(view.error)}</pre>` : ""}${view.note ? `<p>${escapeHtml(view.note)}</p>` : ""}
${over ? "" : waiting}${steps}
${files ? `<h2>${escapeHtml(t.results)}</h2><ul class="run-outputs">${files}</ul><p class="muted">${escapeHtml(t.resultsHelp)}</p>` : view.status === "succeeded" && !answer ? `<p>${escapeHtml(t.noOutputs)}</p>` : ""}${answer}`;
}

export function statePage(ctx: UsagePageContext, view: StateView): string {
  const t = messagesFor(ctx.prefs.lang).run;
  return page(
    ctx,
    t.statusTitle,
    "",
    backLink(LIBRARY_PATH, t.backToLibrary),
    `<section class="card run-state" data-run-state${isOver(view.status) ? "" : " data-waiting"} data-text="${escapeHtml(JSON.stringify(t.script))}">${stateHtml(view, ctx)}</section>
<p class="lib-status" role="status" data-status></p>
<script type="module" src="${clientAssetUrl("run.js")}"></script>`,
  );
}
