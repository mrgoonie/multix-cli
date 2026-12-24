/**
 * Runs that start from the media library tab, for a signed-in session.
 *
 *   GET  /dashboard/library/run?file=…              what can be made with a file
 *   GET  /dashboard/library/run?use=<command>:<input>[&file=…]   the command's form
 *   GET  /dashboard/library/run?workflow=<uri>[&file=…]          the workflow's form
 *   GET  /dashboard/library/run?part=files          the account's files as JSON, for the form's script
 *   GET  /dashboard/library/run?again=<id>@<version>   the form that made a file, filled in again
 *   GET  /dashboard/library/run/{job_id}            how a run is going
 *   GET  /dashboard/library/run/workflow/{run_id}   the same for a workflow
 *   POST /dashboard/library/run                     price, start or stop a run
 *
 * A form is turned into the request a REST client would send and takes the
 * same path (startRun, WorkflowManager), so caps, budgets, authorizations and
 * the rules for library files are the same. The posts arrive after the
 * session, Origin and CSRF checks of dashboard-routes.ts.
 */

import { commandCapability } from "../../../src/capabilities/command-capabilities.js";
import type { MediaKind } from "../../../src/media-library/media-input-kinds.js";
import { startRun } from "../api/job-api-handlers.js";
import type { AppContext, AppDeps, SignedIn } from "../app-context.js";
import { json, redirect } from "../http-responses.js";
import { JobRunner } from "../jobs/job-runner.js";
import { LibraryError } from "../library/library-errors.js";
import type { AssetView } from "../library/library-views.js";
import { messagesFor } from "../pages/i18n.js";
import {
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
import { PresetStore } from "../presets/preset-store.js";
import { againForm, postAgain } from "./rerun-dashboard.js";
import {
  type RunPage,
  jobState,
  jobsOf,
  libraryOf,
  limitsOf,
  logRun,
  namesOf,
  openRunPage,
  priceOf,
  problemOf,
  problemPage,
  show,
  startedResponse,
  workflowsOf,
} from "./run-page-context.js";

export const isRunPath = (pathname: string): boolean =>
  pathname === RUN_PATH || pathname.startsWith(`${RUN_PATH}/`);

const FILES_PER_PAGE = 24;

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
  reuse: boolean;
}

/** The form a target leads to; null when there is no such command or workflow. */
async function formFor(r: RunPage, { target, values, maxCost, reuse }: Given) {
  const base = { target, values, maxCost, names: await namesOf(r, values) };
  if (target.workflow) {
    const flow = await workflowsOf(r).describe(target.workflow);
    const view: FormView = {
      ...base,
      title: flow.skill,
      description: flow.description ?? "",
      fields: workflowFields(flow.inputs, flow.steps),
      priced: true,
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
    reuse,
    reusable: commandCapability(command.command) !== undefined,
    hasKeys: command.hasKeys,
    available: jobsOf(r) !== undefined,
  };
  return { view, command };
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
  const found = await formFor(r, { target, values, maxCost: "", reuse: false });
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

const wantsJson = (request: Request): boolean =>
  request.headers.get("accept") === "application/json";

// ---- How a run is going

async function workflowState(r: RunPage, runId: string): Promise<StateView> {
  const run = await workflowsOf(r).status(runId);
  return {
    id: run.run_id,
    status: run.status,
    outputs: run.steps.flatMap((step) => step.outputs),
    stdout: "",
    ...(run.error ? { error: run.error } : {}),
    steps: run.steps,
    ...("result" in run ? { partial: run.result?.partial } : {}),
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

export async function handleRunGet(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const r = await openRunPage(ctx, deps, request, signedIn);
  try {
    if (pathname !== RUN_PATH) return await state(r, pathname);
    if (searchParams.get("part") === "files") return await filesResponse(r, searchParams);
    if (searchParams.get("again")) return await againForm(r, searchParams.get("again") as string);
    if (searchParams.get("use") || searchParams.get("workflow")) return await form(r, searchParams);
    return await chooser(r, searchParams.get("file") ?? "");
  } catch (error) {
    const { status, text } = await problemOf(r, error);
    if (wantsJson(request)) return json(status, { error: text });
    return show(r, problemPage(r, text), status);
  }
}

// ---- Price, start and stop

function givenOf(form: FormData): Given {
  const values: Record<string, string> = {};
  for (const [name, value] of form.entries()) {
    if (/^[aiow]\./.test(name) && typeof value === "string" && value !== "") values[name] = value;
  }
  const text = (name: string) => String(form.get(name) ?? "") || undefined;
  return {
    target: {
      use: text("use"),
      workflow: text("workflow"),
      file: text("file"),
      again: text("again"),
    },
    values,
    maxCost: String(form.get("max_cost_usd") ?? "").trim(),
    reuse: form.get("reuse") === "1",
  };
}

export async function handleRunPost(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  form: FormData,
): Promise<Response> {
  const r = await openRunPage(ctx, deps, request, signedIn);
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
    if (given.target.again)
      return await postAgain(r, given.target.again, given, intent === "price");
    found = await formFor(r, given);
    if (!found) throw new LibraryError("bad_request", "There is no such command on this server");
    if (found.flow) {
      const { uri, inputs } = found.flow;
      const values = workflowInputs(inputs, given.values);
      if (intent === "price") {
        const { cost, refused } = await workflowsOf(r).plan(uri, values);
        const price = { low: cost.expected_usd, high: cost.high_usd };
        const page = refused ? { ...r.page, notice: { warning: refused.message } } : r.page;
        return show({ ...r, page }, runFormPage(page, { ...found.view, price }));
      }
      const run = await workflowsOf(r).start(uri, values);
      await logRun(r, "library.workflow_started", run.run_id);
      return redirect(`${WORKFLOW_RUN_PATH}/${run.run_id}`);
    }
    const body = {
      ...commandBody(found.command, given.values),
      wait_seconds: 0,
      reuse: given.reuse,
      // Text that is no number is refused by the same check as a client's.
      ...(given.maxCost ? { max_cost_usd: Number(given.maxCost) } : {}),
    };
    const price = intent === "price";
    const presets = new PresetStore(ctx.env.ACCOUNTS_KV, r.userId);
    const answer = await startRun(jobsOf(r), limitsOf(r), body, presets, price);
    if (price) {
      return show(r, runFormPage(r.page, { ...found.view, price: priceOf(answer.estimate) }));
    }
    return await startedResponse(r, answer);
  } catch (error) {
    const { status, text } = await problemOf(r, error);
    const page = { ...r.page, notice: { warning: text } };
    return found
      ? show({ ...r, page }, runFormPage(page, found.view), status)
      : show(r, problemPage(r, text), status);
  }
}
