/**
 * Runs that start from the media library tab, for a signed-in session.
 *
 *   GET  /dashboard/library/run?file=…              what can be made with a file
 *   GET  /dashboard/library/run?use=<command>:<input>[&file=…]   the command's form
 *   GET  /dashboard/library/run?workflow=<uri>[&file=…]          the workflow's form
 *   GET  /dashboard/library/run?part=files          the account's files as JSON, for the form's script
 *   GET  /dashboard/library/run/{job_id}            how a run is going
 *   GET  /dashboard/library/run/workflow/{run_id}   the same for a workflow
 *   POST /dashboard/library/run                     price, start or stop a run
 *
 * A form is turned into the request a REST client would send and takes the
 * same path (startRun, WorkflowManager), so caps, budgets, authorizations and
 * the rules for library files are the same. The posts arrive after the
 * session, Origin and CSRF checks of dashboard-routes.ts.
 */

import type { MediaKind } from "../../../src/media-library/media-input-kinds.js";
import { toolEnvFor } from "../accounts/account-store.js";
import { errorResponse } from "../api/api-http.js";
import { startRun } from "../api/job-api-handlers.js";
import { workflowManager } from "../api/workflow-api-handlers.js";
import { type AppContext, type AppDeps, type SignedIn, usageLedgerFor } from "../app-context.js";
import { limitsFrom, secretValues, serverSettings } from "../config.js";
import { html, json, redirect } from "../http-responses.js";
import { type JobCaller, jobsContextFor } from "../jobs/job-context.js";
import type { JobOutput, JobStatus } from "../jobs/job-protocol.js";
import { JobRunner } from "../jobs/job-runner.js";
import { LibraryError } from "../library/library-errors.js";
import { libraryServiceFor } from "../library/library-service.js";
import type { AssetView } from "../library/library-views.js";
import { CLIENT_ASSET_PATH } from "../pages/client-assets.js";
import { messagesFor } from "../pages/i18n.js";
import { withPreferenceCookies } from "../pages/preferences.js";
import {
  type FieldValues,
  type RunField,
  commandBody,
  commandFields,
  workflowFields,
  workflowInputs,
} from "../pages/run-fields.js";
import {
  type FormView,
  RUN_PATH,
  type StateView,
  WORKFLOW_RUN_PATH,
  chooserPage,
  filesPart,
  isOver,
  runFormPage,
  stateHtml,
  statePage,
} from "../pages/run-pages.js";
import { type UsagePageContext, usageShell } from "../pages/usage-shell.js";
import { PresetStore } from "../presets/preset-store.js";
import type { ProviderKeys } from "../provider-secret-names.js";
import { recordActivity } from "../usage/record-activity.js";
import { usagePageContext } from "./usage-dashboard-routes.js";

export const isRunPath = (pathname: string): boolean =>
  pathname === RUN_PATH || pathname.startsWith(`${RUN_PATH}/`);

const CALLER: JobCaller = { source: "dashboard", clientId: "dashboard" };
const FILES_PER_PAGE = 24;

interface RunPage {
  ctx: AppContext;
  deps: AppDeps;
  request: Request;
  userId: string;
  keys: ProviderKeys;
  page: UsagePageContext;
  headers: Headers;
}

async function open(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
): Promise<RunPage> {
  const { page, resolved } = await usagePageContext(ctx, request, signedIn);
  const userId = signedIn.account.id;
  return {
    ctx,
    deps,
    request,
    userId,
    keys: await ctx.accounts.providerKeys(userId),
    page,
    headers: withPreferenceCookies(resolved),
  };
}

const jobsOf = (r: RunPage) => jobsContextFor(r.ctx.env, r.ctx, r.userId, r.keys, r.deps, CALLER);
const libraryOf = (r: RunPage) => libraryServiceFor(r.ctx, r.deps, r.userId, r.keys);
const workflowsOf = (r: RunPage) => workflowManager(r.ctx, r.deps, r.userId, r.keys, CALLER);

const show = (r: RunPage, body: string, status = 200) =>
  html(status, body, r.headers, {
    "script-src": `${r.ctx.origin}${CLIENT_ASSET_PATH}`,
    "img-src": "'self'",
    "media-src": "'self'",
    "connect-src": "'self'",
  });

/** The status and safe message the API would answer with; library problems in the reader's language. */
async function problemOf(r: RunPage, error: unknown): Promise<{ status: number; text: string }> {
  const response = errorResponse(error, "dashboard_run", secretValues(r.keys));
  if (error instanceof LibraryError && error.code !== "bad_request") {
    const m = messagesFor(r.page.prefs.lang).library;
    return { status: response.status, text: m.problems[error.code] };
  }
  const { error: found } = (await response.json()) as { error: { message: string } };
  return { status: response.status, text: found.message };
}

// ---- What can be made with a file

async function chooser(r: RunPage, file: string): Promise<Response> {
  const library = libraryOf(r);
  const [asset, { actions }] = await Promise.all([library.get(file), library.actions(file)]);
  return show(r, chooserPage(r.page, { asset, actions, workflows: await workflowsFor(r, asset) }));
}

/** Workflows the account allowed as they are served now, with an input the file fits. */
async function workflowsFor(r: RunPage, { kind }: AssetView) {
  if (!(r.deps.skills ?? r.ctx.env.MULTIX_SKILLS)) return [];
  const manager = workflowsOf(r);
  const { authorizations } = await manager.authorizations();
  const found = await Promise.all(
    // A skill that was removed or changed since needs a new authorization, so it is not offered.
    authorizations.map(({ uri }) => manager.describe(uri).catch(() => null)),
  );
  return found.flatMap((flow) =>
    flow?.authorized &&
    workflowFields(flow.inputs, flow.steps).some(({ kinds }) => kinds?.includes(kind))
      ? [{ uri: flow.uri, name: flow.skill, description: flow.description ?? "" }]
      : [],
  );
}

// ---- Forms

interface Given {
  target: FormView["target"];
  values: Record<string, string>;
  maxCost: string;
}

/** The form a target leads to; null when there is no such command or workflow. */
async function formFor(r: RunPage, { target, values, maxCost }: Given) {
  const base = { target, values, maxCost, names: await namesOf(r, values) };
  if (target.workflow) {
    const flow = await workflowsOf(r).describe(target.workflow);
    const view: FormView = {
      ...base,
      title: flow.skill,
      description: flow.description ?? "",
      fields: workflowFields(flow.inputs, flow.steps),
      priced: false,
      hasKeys: true,
      available: jobsOf(r) !== undefined,
    };
    return { view, flow };
  }
  const [path = "", use] = (target.use ?? "").split(":");
  const command = commandFields(path, r.keys, use);
  if (!command) return null;
  const view: FormView = {
    ...base,
    title: command.command,
    description: command.description,
    fields: command.fields,
    priced: true,
    hasKeys: command.hasKeys,
    available: jobsOf(r) !== undefined,
  };
  return { view, command };
}

/** Names to show beside references; one that leads nowhere is left to the run to refuse. */
async function namesOf(r: RunPage, values: FieldValues): Promise<Record<string, string>> {
  const refs = Object.entries(values)
    .filter(([key]) => /^[iow]\./.test(key))
    .flatMap(([, value]) => value.split("\n").map((line) => line.trim()))
    .filter((ref) => ref.startsWith("multix://media/") || /^@\S+\/\S+$/.test(ref));
  const library = libraryOf(r);
  const found = await Promise.all(
    [...new Set(refs)].slice(0, 20).map((ref) =>
      library.get(ref).then(
        ({ name }): [string, string] => [ref, name],
        () => null,
      ),
    ),
  );
  return Object.fromEntries(found.filter((entry) => entry !== null));
}

/** The place a file goes when a form is opened with one. */
function placeFor(fields: RunField[], use: string | undefined, kind: MediaKind) {
  const fits = fields.filter(({ kinds }) => kinds?.includes(kind));
  return fits.find(({ label }) => label === use) ?? fits[0];
}

async function form(r: RunPage, params: URLSearchParams): Promise<Response> {
  const target = {
    use: params.get("use") || undefined,
    workflow: params.get("workflow") || undefined,
    file: params.get("file") || undefined,
  };
  const values: Record<string, string> = {};
  const asset = target.file ? await libraryOf(r).get(target.file) : null;
  const found = await formFor(r, { target, values, maxCost: "" });
  if (!found) throw new LibraryError("bad_request", "There is no such command on this server");
  const { view } = found;
  const place = asset && placeFor(view.fields, target.use?.split(":")[1], asset.kind);
  if (asset && place) {
    const ref = asset.alias_ref ?? asset.ref;
    values[place.key] = ref;
    view.names = { [ref]: asset.name };
    // The field the file is in is what this form is about.
    place.main = true;
  }
  return show(r, runFormPage(r.page, view));
}

async function filesResponse(r: RunPage, params: URLSearchParams): Promise<Response> {
  const { library: m, run: t } = messagesFor(r.page.prefs.lang);
  try {
    const { assets, next_cursor: next } = await libraryOf(r).list({
      q: params.get("q") || undefined,
      kind: params.get("kind") || undefined,
      cursor: params.get("cursor") || undefined,
      limit: FILES_PER_PAGE,
    });
    return json(200, { html: filesPart(assets, m, t), next });
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    return json(error.status, { error: m.problems[error.code] });
  }
}

// ---- How a run is going

const jobState = (payload: Record<string, unknown>): StateView => ({
  id: String(payload.job_id),
  status: payload.status as JobStatus,
  outputs: payload.outputs as JobOutput[],
  stdout: String(payload.stdout ?? ""),
  ...(payload.error || payload.status === "failed"
    ? // A command that ended by itself says why on its last lines.
      { error: String(payload.error || payload.stderr_tail) }
    : {}),
  ...(payload.note ? { note: String(payload.note) } : {}),
});

async function workflowState(r: RunPage, runId: string): Promise<StateView> {
  const run = await workflowsOf(r).status(runId);
  return {
    id: run.run_id,
    status: run.status,
    outputs: run.steps.flatMap((step) => step.outputs),
    stdout: "",
    ...(run.error ? { error: run.error } : {}),
    steps: run.steps,
  };
}

async function state(r: RunPage, pathname: string): Promise<Response> {
  const workflow = pathname.startsWith(`${WORKFLOW_RUN_PATH}/`);
  const id = pathname.slice((workflow ? WORKFLOW_RUN_PATH : RUN_PATH).length + 1);
  const jobs = jobsOf(r);
  if (!jobs) throw new LibraryError("unavailable", "");
  const view = workflow
    ? await workflowState(r, id)
    : jobState(await new JobRunner(jobs).status(id));
  if (wantsJson(r.request)) {
    return json(200, { html: stateHtml(view, r.page), over: isOver(view.status) });
  }
  return show(r, statePage(r.page, view));
}

const wantsJson = (request: Request): boolean =>
  request.headers.get("accept") === "application/json";

export async function handleRunGet(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const r = await open(ctx, deps, request, signedIn);
  try {
    if (pathname !== RUN_PATH) return await state(r, pathname);
    if (searchParams.get("part") === "files") return await filesResponse(r, searchParams);
    if (searchParams.get("use") || searchParams.get("workflow")) return await form(r, searchParams);
    return await chooser(r, searchParams.get("file") ?? "");
  } catch (error) {
    const { status, text } = await problemOf(r, error);
    if (wantsJson(request)) return json(status, { error: text });
    return show(r, problemPage(r, text), status);
  }
}

/** Only what went wrong; the navigation leads back. */
function problemPage({ page }: RunPage, warning: string): string {
  const { title } = messagesFor(page.prefs.lang).library;
  return usageShell({ ...page, notice: { warning } }, "library", { title }, "");
}

// ---- Price, start and stop

function givenOf(form: FormData): Given {
  const values: Record<string, string> = {};
  for (const [name, value] of form.entries()) {
    if (/^[aiow]\./.test(name) && typeof value === "string" && value !== "") values[name] = value;
  }
  const text = (name: string) => String(form.get(name) ?? "") || undefined;
  return {
    target: { use: text("use"), workflow: text("workflow"), file: text("file") },
    values,
    maxCost: String(form.get("max_cost_usd") ?? "").trim(),
  };
}

export async function handleRunPost(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  form: FormData,
): Promise<Response> {
  const r = await open(ctx, deps, request, signedIn);
  const log = (kind: string, target: string) =>
    recordActivity(usageLedgerFor(ctx.env, deps, r.userId), {
      actor: `dashboard:${r.userId}`,
      kind,
      target,
    });
  const intent = form.get("intent");
  const given = givenOf(form);
  let found: Awaited<ReturnType<typeof formFor>> = null;
  try {
    if (intent === "stop") {
      const id = String(form.get("run_id"));
      const jobs = jobsOf(r);
      if (!jobs) throw new LibraryError("unavailable", "");
      await new JobRunner(jobs).cancel(id);
      return redirect(`${RUN_PATH}/${encodeURIComponent(id)}`);
    }
    if (intent === "stop-workflow") {
      const id = String(form.get("run_id"));
      await workflowsOf(r).cancel(id);
      return redirect(`${WORKFLOW_RUN_PATH}/${encodeURIComponent(id)}`);
    }
    found = await formFor(r, given);
    if (!found) throw new LibraryError("bad_request", "There is no such command on this server");
    if (found.flow) {
      const { uri, inputs } = found.flow;
      const run = await workflowsOf(r).start(uri, workflowInputs(inputs, given.values));
      await log("library.workflow_started", run.run_id);
      return redirect(`${WORKFLOW_RUN_PATH}/${run.run_id}`);
    }
    const body = {
      ...commandBody(found.command, given.values),
      wait_seconds: 0,
      // Text that is no number is refused by the same check as a client's.
      ...(given.maxCost ? { max_cost_usd: Number(given.maxCost) } : {}),
    };
    const price = intent === "price";
    const limits = limitsFrom(toolEnvFor(serverSettings(ctx.env), r.keys));
    const presets = new PresetStore(ctx.env.ACCOUNTS_KV, r.userId);
    const answer = await startRun(jobsOf(r), limits, body, presets, price);
    if (price) {
      const { low_usd: low, high_usd: high } = answer.estimate as {
        low_usd: number | null;
        high_usd: number | null;
      };
      return show(r, runFormPage(r.page, { ...found.view, price: { low, high } }));
    }
    await log("library.run_started", String(answer.job_id));
    return redirect(`${RUN_PATH}/${String(answer.job_id)}`);
  } catch (error) {
    const { status, text } = await problemOf(r, error);
    const page = { ...r.page, notice: { warning: text } };
    return found
      ? show({ ...r, page }, runFormPage(page, found.view), status)
      : show(r, problemPage(r, text), status);
  }
}
