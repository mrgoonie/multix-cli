/**
 * Prompt library tab, called by dashboard-routes.ts for a signed-in session.
 *
 *   GET  /dashboard/prompts              search, filters and paging
 *   GET  /dashboard/prompts/{id}         one entry; ?confirm=delete asks before deleting
 *   POST /dashboard/prompts/{id}         intent=render, edit or delete (Origin and CSRF
 *                                        are checked by dashboard-routes.ts)
 *
 * Reads and writes go through PromptService, so the rules match REST and MCP.
 */

import { ValidationError } from "../../../src/core/errors.js";
import { type AppContext, type AppDeps, type SignedIn, libraryIndexFor } from "../app-context.js";
import { html, redirect } from "../http-responses.js";
import { LibraryError } from "../library/library-errors.js";
import { messagesFor } from "../pages/i18n.js";
import { withPreferenceCookies } from "../pages/preferences.js";
import {
  PROMPTS_PATH,
  PROMPT_PAGE_FILTERS,
  type PromptPageFilter,
  promptDeletePage,
  promptEntryPage,
  promptHref,
  promptListPage,
  promptProblemPage,
} from "../pages/prompts-page.js";
import type { UsagePageContext } from "../pages/usage-shell.js";
import { DEFAULT_PROMPT_PAGE, PromptService } from "../prompts/prompt-service.js";
import { logEvent } from "../redaction.js";
import { usagePageContext } from "./usage-dashboard-routes.js";

export const isPromptPath = (pathname: string): boolean =>
  pathname === PROMPTS_PATH || pathname.startsWith(`${PROMPTS_PATH}/`);

type Show = (status: number, body: string) => Response;

const badInput = (error: unknown): boolean =>
  error instanceof ValidationError ||
  (error instanceof LibraryError && error.code === "bad_request");

async function listPage(
  prompts: PromptService,
  page: UsagePageContext,
  params: URLSearchParams,
  show: Show,
): Promise<Response> {
  const filter: PromptPageFilter = {};
  for (const name of [...PROMPT_PAGE_FILTERS, "offset"] as const) {
    const value = params.get(name)?.trim();
    if (value) filter[name] = value;
  }
  const view = { filter, pageSize: DEFAULT_PROMPT_PAGE };
  try {
    return show(200, promptListPage(page, { ...view, found: await prompts.search({ ...filter }) }));
  } catch (error) {
    if (!badInput(error)) throw error;
    const warning = messagesFor(page.prefs.lang).prompts.problems.filter;
    return show(400, promptListPage({ ...page, notice: { warning } }, { ...view, found: null }));
  }
}

async function postEntry(
  prompts: PromptService,
  page: UsagePageContext,
  id: string,
  form: FormData,
  show: Show,
): Promise<Response> {
  const t = messagesFor(page.prefs.lang).prompts;
  const field = (name: string) => String(form.get(name) ?? "");
  const intent = field("intent");
  if (intent === "delete") {
    if (field("confirm") !== "true") {
      const notice = { warning: t.confirmNeeded };
      return show(400, promptDeletePage({ ...page, notice }, await prompts.get(id)));
    }
    await prompts.remove(id);
    return redirect(`${PROMPTS_PATH}?notice=prompt-deleted`);
  }
  if (intent === "edit") {
    try {
      const tags = field("tags").split(",");
      await prompts.update(id, { recipe: { title: field("title"), tags } });
    } catch (error) {
      if (!badInput(error)) throw error;
      const notice = { warning: t.problems.edit };
      return show(400, promptEntryPage({ ...page, notice }, { entry: await prompts.get(id) }));
    }
    return redirect(`${promptHref(id)}?notice=prompt-saved`);
  }
  const entry = await prompts.get(id);
  if (intent !== "render") return show(400, promptEntryPage(page, { entry }));
  const vars: Record<string, string> = {};
  for (const { name } of entry.recipe.variables) {
    const value = field(`var_${name}`);
    if (value !== "") vars[name] = value;
  }
  const values = { target: field("target") || undefined, vars };
  try {
    const rendered = await prompts.render(id, values.target, vars);
    return show(200, promptEntryPage(page, { entry, values, rendered }));
  } catch (error) {
    if (!badInput(error)) throw error;
    const notice = { warning: t.problems.render };
    return show(400, promptEntryPage({ ...page, notice }, { entry, values }));
  }
}

/** `form` is the checked form of a POST, or null for a GET. */
export async function promptResponse(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  form: FormData | null = null,
): Promise<Response> {
  const { page, resolved } = await usagePageContext(ctx, request, signedIn);
  const show: Show = (status, body) => html(status, body, withPreferenceCookies(resolved));
  const { pathname, searchParams } = new URL(request.url);
  const id = pathname.slice(PROMPTS_PATH.length + 1);
  const failed = (status: number, warning: string) =>
    show(status, promptProblemPage({ ...page, notice: { warning } }, id !== ""));
  const { problems } = messagesFor(page.prefs.lang).prompts;
  const library = libraryIndexFor(ctx.env, deps, signedIn.account.id);
  if (!library) return failed(503, problems.unavailable);
  const prompts = new PromptService(library);
  try {
    if (form) {
      if (!id) return failed(404, problems.notFound);
      return await postEntry(prompts, page, id, form, show);
    }
    if (!id) return await listPage(prompts, page, searchParams, show);
    const entry = await prompts.get(id);
    return show(
      200,
      searchParams.get("confirm") === "delete"
        ? promptDeletePage(page, entry)
        : promptEntryPage(page, { entry }),
    );
  } catch (error) {
    if (error instanceof LibraryError && error.code === "not_found") {
      return failed(404, problems.notFound);
    }
    logEvent("error", "prompt_dashboard_failed", {
      user: signedIn.account.id,
      error: error instanceof Error ? error.name : "unknown",
    });
    return failed(503, problems.unavailable);
  }
}
