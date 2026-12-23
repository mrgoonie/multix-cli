/**
 * The trash and the cleanup page of the media library, called by the
 * library's dashboard routes for a signed-in session.
 *
 *   GET, POST /dashboard/library/trash    list; move there, restore, delete for good after a preview
 *   GET, POST /dashboard/library/cleanup  drafts, copies, missing files and rules
 *
 * What went wrong is said on the page the form was on.
 */

import type { AppContext, AppDeps, SignedIn } from "../app-context.js";
import { html, redirect } from "../http-responses.js";
import { LibraryError } from "../library/library-errors.js";
import { libraryServiceFor } from "../library/library-service.js";
import { purgedIds, trashTarget } from "../library/library-trash.js";
import { DEFAULT_SCOPE } from "../library/trash-types.js";
import { type Messages, messagesFor } from "../pages/i18n.js";
import { type CleanupPageView, cleanupPage } from "../pages/library-cleanup.js";
import {
  CLEANUP_PATH,
  TRASH_PAGE,
  TRASH_PATH,
  purgePage,
  trashPage,
} from "../pages/library-trash.js";
import { withPreferenceCookies } from "../pages/preferences.js";
import type { UsagePageContext } from "../pages/usage-shell.js";
import { type Post, backOf, logTo, savedAt } from "./library-dashboard-forms.js";
import { libraryResponse } from "./library-dashboard-routes.js";
import { usagePageContext } from "./usage-dashboard-routes.js";

type Visit = [ctx: AppContext, deps: AppDeps, request: Request, signedIn: SignedIn];

/** An answer to a form; reloading it would send the form again, so it has no switches. */
async function respond(
  [ctx, , request, signedIn]: Visit,
  body: (page: UsagePageContext, m: Messages) => Promise<string>,
  warning?: (m: Messages) => string,
): Promise<Response> {
  const { page, resolved } = await usagePageContext(ctx, request, signedIn);
  const m = messagesFor(page.prefs.lang);
  const notice = warning ? { warning: warning(m) } : page.notice;
  const here = request.method === "GET" ? page.here : undefined;
  return html(
    warning ? 409 : 200,
    await body({ ...page, notice, here }, m),
    withPreferenceCookies(resolved),
    { "img-src": "'self'" },
  );
}

const trashOf = ([ctx, deps, , signedIn]: Visit) =>
  libraryServiceFor(ctx, deps, signedIn.account.id).trash;

export function trashResponse(visit: Visit, warning?: (m: Messages) => string): Promise<Response> {
  const [, , request] = visit;
  const cursor = new URL(request.url).searchParams.get("cursor") || undefined;
  return respond(
    visit,
    async (page) => {
      const list = await trashOf(visit).list({ cursor, limit: TRASH_PAGE });
      return trashPage(page, list, { now: Date.now(), first: !cursor });
    },
    warning,
  );
}

export function cleanupResponse(
  visit: Visit,
  found?: CleanupPageView["found"],
  warning?: (m: Messages) => string,
): Promise<Response> {
  const [ctx, deps, request, signedIn] = visit;
  const asked = Number(new URL(request.url).searchParams.get("page"));
  const page = Number.isInteger(asked) && asked > 0 && asked < 10_000 ? asked : 1;
  return respond(
    visit,
    async (context) => {
      const { trash, organise } = libraryServiceFor(ctx, deps, signedIn.account.id);
      const [{ policies }, { projects }, duplicates, check] = await Promise.all([
        trash.policies(),
        organise.projects(),
        trash.duplicates({ page }),
        trash.check(),
      ]);
      return cleanupPage(context, { policies, projects, duplicates, page, check, found });
    },
    warning,
  );
}

/** The preview of deleting files for good, with a reason when the last try did nothing. */
const purgePreview = (
  visit: Visit,
  ids: string[],
  skip: boolean,
  warning?: (m: Messages) => string,
) =>
  respond(
    visit,
    async (page) => purgePage(page, await trashOf(visit).purge({ ids, skip_wait: skip }), skip),
    warning,
  );

export const trashPost: Post = async (ctx, deps, request, signedIn, form) => {
  const visit: Visit = [ctx, deps, request, signedIn];
  const trash = trashOf(visit);
  const log = logTo(ctx, deps, signedIn.account.id);
  // The button of one file, or one for all that are ticked.
  const one = form.get("restore");
  const ids = one ? [String(one)] : form.getAll("id").map(String);
  const intent = one ? "restore" : form.get("intent");
  const fromCleanup = form.get("from") === "cleanup";
  if (ids.length === 0) {
    const choose = (m: Messages) => m.trash.chooseFirst;
    if (fromCleanup) return cleanupResponse(visit, undefined, choose);
    if (intent !== "trash") return trashResponse(visit, choose);
    const { chooseFirst } = messagesFor(await langOf(visit)).trash;
    return libraryResponse(...visit, backOf(form), { message: chooseFirst });
  }
  switch (intent) {
    case "trash": {
      const answer = await trash.add({ ids });
      if (answer.trashed) await log("library.trashed", trashTarget(answer));
      if (fromCleanup) return redirect(`${CLEANUP_PATH}?notice=library-trashed`);
      const query = { ...backOf(form), file: undefined };
      if (answer.trashed === 0) throw new LibraryError("not_found", "");
      return savedAt(query, "library-trashed");
    }
    case "restore": {
      const answer = await trash.restore({ ids });
      if (answer.restored) await log("library.restored", trashTarget(answer));
      return answer.failed > 0
        ? trashResponse(visit, (m) => m.trash.notRestored(answer.failed))
        : redirect(`${TRASH_PATH}?notice=library-restored`);
    }
    case "purge-preview":
      return purgePreview(visit, ids, form.get("skip_wait") === "true");
    case "purge": {
      const skip = form.get("skip_wait") === "true";
      if (form.get("confirm") !== "true") {
        return purgePreview(visit, ids, skip, (m) => m.trash.confirmFirst);
      }
      // Without a plan the service would only preview.
      const plan = form.get("plan") || "none";
      try {
        const answer = await trash.purge({ ids, skip_wait: skip, plan });
        const purged = purgedIds(answer);
        for (const id of purged) await log("library.purged", id);
        return answer.failed > 0
          ? trashResponse(visit, (m) => m.trash.purgeStopped(purged.length, answer.failed))
          : redirect(`${TRASH_PATH}?notice=library-purged`);
      } catch (error) {
        if (!(error instanceof LibraryError)) throw error;
        const { code } = error;
        const why = (m: Messages) =>
          code === "purge_blocked" ? m.trash.blockers.object_changed : m.library.problems[code];
        return code === "plan_changed"
          ? purgePreview(visit, ids, skip, why)
          : trashResponse(visit, why);
      }
    }
    default:
      throw new LibraryError("bad_request", "");
  }
};

const langOf = async ([ctx, , request, signedIn]: Visit) =>
  (await usagePageContext(ctx, request, signedIn)).page.prefs.lang;

export const cleanupPost: Post = async (ctx, deps, request, signedIn, form) => {
  const visit: Visit = [ctx, deps, request, signedIn];
  const trash = trashOf(visit);
  const log = logTo(ctx, deps, signedIn.account.id);
  const project = String(form.get("project") ?? "");
  const scope = form.get("scope") ?? DEFAULT_SCOPE;
  try {
    switch (form.get("intent")) {
      case "preview":
        return cleanupResponse(visit, { result: await trash.cleanup({ project }), project });
      case "run": {
        const answer = await trash.cleanup({ project, plan: form.get("plan") || "none" });
        if (answer.trashed) await log("library.cleaned", `${answer.trashed} files`);
        return redirect(`${TRASH_PATH}?notice=library-trashed`);
      }
      case "rule": {
        const days = (name: string) => String(form.get(name) ?? "").trim() || null;
        const policy = await trash.setPolicy(scope, {
          trash_days: days("trash_days") ?? undefined,
          draft_days: days("draft_days"),
        });
        await log("library.policy_changed", policy.scope);
        return redirect(`${CLEANUP_PATH}?notice=library-policy-saved`);
      }
      case "reset": {
        const policy = await trash.resetPolicy(scope);
        await log("library.policy_changed", policy.scope);
        return redirect(`${CLEANUP_PATH}?notice=library-policy-saved`);
      }
      case "check": {
        const run = await trash.startCheck();
        await log("library.checked", run.id);
        return redirect(`${CLEANUP_PATH}?notice=library-checking`);
      }
      default:
        throw new LibraryError("bad_request", "");
    }
  } catch (error) {
    if (!(error instanceof LibraryError) || error.code === "unavailable") throw error;
    const { code } = error;
    const why = (m: Messages) => m.library.problems[code];
    // What changed since the preview shows in a new one.
    const again =
      code === "plan_changed" ? { result: await trash.cleanup({ project }), project } : undefined;
    return cleanupResponse(visit, again, why);
  }
};
