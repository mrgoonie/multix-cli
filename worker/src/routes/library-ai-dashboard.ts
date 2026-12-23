/**
 * The AI descriptions page of the media library, called by library-dashboard-routes.ts.
 *
 *   GET  /dashboard/library/ai           what is allowed, and the jobs; `?file=` chooses one file, `?work=` what to do
 *   POST /dashboard/library/ai           change settings, start or control a job, take back results
 *   POST /dashboard/library/ai/preview   what a job would send and cost; sends nothing
 */

import type { AppContext, AppDeps, SignedIn } from "../app-context.js";
import { html, redirect } from "../http-responses.js";
import type { AiAction } from "../library/ai-types.js";
import { AI_ACTIONS } from "../library/ai-types.js";
import type { AiPreviewView } from "../library/library-ai.js";
import { LibraryError, type LibraryErrorCode } from "../library/library-errors.js";
import { type LibraryService, libraryServiceFor } from "../library/library-service.js";
import { messagesFor } from "../pages/i18n.js";
import {
  AI_CHOICES,
  AI_PATH,
  AI_PREVIEW_PATH,
  type AiChoice,
  type AiPageView,
  libraryAiPage,
} from "../pages/library-ai-page.js";
import type { NoticeCode } from "../pages/notice-codes.js";
import { withPreferenceCookies } from "../pages/preferences.js";
import { usagePageContext } from "./usage-dashboard-routes.js";

interface Extra {
  choice?: AiChoice;
  preview?: AiPreviewView;
}

async function viewOf(library: LibraryService, extra: Extra): Promise<AiPageView> {
  const choice = extra.choice ?? {};
  const [status, { projects }, file] = await Promise.all([
    library.ai.status(),
    library.organise.projects(),
    choice.ids ? library.get(choice.ids) : undefined,
  ]);
  return { status, projects, file, choice, preview: extra.preview };
}

/** `problem`: what stopped a change on this page. */
export async function aiResponse(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  extra?: Extra,
  problem?: LibraryErrorCode,
): Promise<Response> {
  const { page, resolved } = await usagePageContext(ctx, request, signedIn);
  const { problems } = messagesFor(page.prefs.lang).library;
  const answer = (code: LibraryErrorCode | undefined, view: AiPageView | null) =>
    html(
      code ? new LibraryError(code, "").status : 200,
      libraryAiPage(code ? { ...page, notice: { warning: problems[code] } } : page, view),
      withPreferenceCookies(resolved),
    );
  const library = libraryServiceFor(ctx, deps, signedIn.account.id);
  try {
    const { searchParams } = new URL(request.url);
    const chosen = {
      ids: searchParams.get("file") ?? undefined,
      work: searchParams.get("work") ?? undefined,
    };
    return answer(problem, await viewOf(library, extra ?? { choice: chosen }));
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    return answer(problem ?? error.code, null);
  }
}

const field = (form: FormData, name: string): string => String(form.get(name) ?? "").trim();

function choiceIn(form: FormData): AiChoice {
  return Object.fromEntries(
    AI_CHOICES.map((name) => [name, field(form, name)] as const).filter(([, value]) => value),
  );
}

/** A choice as the service takes it: a single file has no other filters. */
const requestOf = ({ ids, ...rest }: AiChoice) =>
  ids ? { ids, work: rest.work, again: rest.again } : rest;

type Log = (kind: string, target: string) => Promise<void>;

async function change({ ai }: LibraryService, form: FormData, log: Log): Promise<NoticeCode> {
  switch (field(form, "intent")) {
    case "settings": {
      const [provider, ...model] = field(form, "model").split("/");
      const settings = await ai.updateSettings({
        enabled: field(form, "enabled") === "true",
        semantic_search: field(form, "semantic_search") === "true",
        embedding_model: field(form, "embedding_model"),
        provider,
        model: model.join("/"),
        content: form.getAll("content").map(String),
        language: field(form, "language"),
        monthly_budget_usd: field(form, "monthly_budget_usd"),
        batch_size: field(form, "batch_size"),
        exclude_projects: form.getAll("exclude_projects").map(String),
      });
      await log("library.ai_settings_changed", settings.enabled ? "on" : "off");
      return "library-saved";
    }
    case "start": {
      const what = { ...requestOf(choiceIn(form)), max_usd: field(form, "max_usd") };
      const job = await ai.start(what, "dashboard");
      await log("library.ai_started", job.id);
      return "ai-started";
    }
    case "control": {
      const action = field(form, "action") as AiAction;
      if (!AI_ACTIONS.includes(action)) throw new LibraryError("bad_request", "");
      const job = await ai.control(field(form, "id"), action);
      await log(`library.ai_${action}`, job.id);
      return "ai-changed";
    }
    case "clear": {
      const { files } = await ai.clear();
      await log("library.ai_cleared", `${files} files`);
      return "ai-cleared";
    }
    default:
      throw new LibraryError("bad_request", "");
  }
}

export const AI_POSTS: readonly string[] = [AI_PATH, AI_PREVIEW_PATH];

export async function postAi(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  form: FormData,
  log: Log,
): Promise<Response> {
  const library = libraryServiceFor(ctx, deps, signedIn.account.id);
  const choice = choiceIn(form);
  try {
    if (new URL(request.url).pathname === AI_PREVIEW_PATH) {
      const preview = await library.ai.preview(requestOf(choice));
      return aiResponse(ctx, deps, request, signedIn, { choice, preview });
    }
    const notice = await change(library, form, log);
    const part = notice === "ai-started" || notice === "ai-changed" ? "#jobs" : "";
    return redirect(`${AI_PATH}?notice=${notice}${part}`);
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    return aiResponse(ctx, deps, request, signedIn, { choice }, error.code);
  }
}
