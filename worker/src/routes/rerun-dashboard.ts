/**
 * "Make it again" on the dashboard: the form of the command that made a file,
 * filled in with what is recorded about the run. The form names a file and
 * version as `<id>@<version>`; what the reader changes goes to the same
 * previewRerun and startRerun as a client's changes.
 */

import { commandCapability } from "../../../src/capabilities/command-capabilities.js";
import { ValidationError } from "../../../src/core/errors.js";
import type { JobToolsContext } from "../jobs/job-runner.js";
import { type RerunPreview, previewRerun, startRerun } from "../jobs/rerun.js";
import { LibraryError } from "../library/library-errors.js";
import { messagesFor } from "../pages/i18n.js";
import { type RecordedRun, changesOf, recordedValues } from "../pages/rerun-form.js";
import { commandFields } from "../pages/run-fields.js";
import { type FormView, runFormPage } from "../pages/run-pages.js";
import {
  type RunPage,
  jobsOf,
  libraryOf,
  limitsOf,
  namesOf,
  priceOf,
  problemOf,
  problemPage,
  show,
  startedResponse,
} from "./run-page-context.js";

interface Filled {
  values: Record<string, string>;
  maxCost: string;
  reuse: boolean;
}

function requireJobs(r: RunPage): JobToolsContext {
  const jobs = jobsOf(r);
  if (!jobs) throw new LibraryError("unavailable", "Runs are not available on this server");
  return jobs;
}

/** The recorded run as the form starts with it; null when its command cannot run here. */
async function recordedRun(r: RunPage, again: string) {
  const [id, version] = again.split("@");
  const preview = await previewRerun(requireJobs(r), libraryOf(r), limitsOf(r), id, { version });
  const command = preview.request && commandFields(preview.request.command, r.keys);
  if (!command) return { id, version, preview, form: null };
  const recorded: RecordedRun = {
    args: preview.request?.args,
    options: preview.request?.options,
    inputs: preview.request?.inputs,
    redacted: preview.run?.redacted ?? [],
  };
  return { id, version, preview, form: { command, recorded } };
}
type Recorded = Awaited<ReturnType<typeof recordedRun>>;

async function page(
  r: RunPage,
  { preview: { file, problems }, form }: Recorded,
  { values, maxCost, reuse }: Filled,
  now: Partial<FormView>,
  status = 200,
): Promise<Response> {
  const t = messagesFor(r.page.prefs.lang).history;
  if (!form) {
    const text = problems.filter((p) => p.blocking).map((p) => t.problems[p.code]);
    return show(r, problemPage(r, text.join(" ")), 422);
  }
  const { command } = form;
  const view: FormView = {
    title: t.again,
    description: `${command.command}. ${t.againLede(file.name, file.version)}`,
    target: { again: `${file.id}@${file.version}` },
    fields: command.fields,
    values,
    names: await namesOf(r, values),
    maxCost,
    reuse,
    reusable: commandCapability(command.command) !== undefined,
    priced: true,
    hasKeys: command.hasKeys,
    available: true,
    problems,
    ...now,
  };
  return show(r, runFormPage(r.page, view), status);
}

export async function againForm(r: RunPage, again: string): Promise<Response> {
  const found = await recordedRun(r, again);
  const values = found.form ? recordedValues(found.form.command, found.form.recorded) : {};
  return page(r, found, { values, maxCost: "", reuse: false }, {});
}

/** Price or start the form as it was sent back; the form comes back with whatever stands in the way. */
export async function postAgain(
  r: RunPage,
  again: string,
  filled: Filled,
  price: boolean,
): Promise<Response> {
  const found = await recordedRun(r, again);
  const { form, id } = found;
  if (!form) return page(r, found, filled, {});
  try {
    const changes = {
      ...changesOf(form.command, filled.values, form.recorded),
      version: found.version,
    };
    const maxCostUsd = filled.maxCost ? Number(filled.maxCost) : undefined;
    if (maxCostUsd !== undefined && !(maxCostUsd > 0)) {
      throw new ValidationError("max_cost_usd must be a number above 0");
    }
    const [jobs, library, limits] = [requireJobs(r), libraryOf(r), limitsOf(r)];
    const now: RerunPreview = await previewRerun(jobs, library, limits, id, changes, {
      maxCostUsd,
    });
    if (price || !now.ready) {
      const { problems, estimate } = now;
      const shown = price && estimate ? { price: priceOf(estimate) } : {};
      return page(r, found, filled, { problems, ...shown }, now.ready || price ? 200 : 422);
    }
    const { reuse } = filled;
    const answer = await startRerun(jobs, library, limits, id, changes, {
      waitSeconds: 0,
      maxCostUsd,
      reuse,
    });
    return await startedResponse(r, answer);
  } catch (error) {
    const { status, text } = await problemOf(r, error);
    const warned = { ...r, page: { ...r.page, notice: { warning: text } } };
    return page(warned, found, filled, {}, status);
  }
}
