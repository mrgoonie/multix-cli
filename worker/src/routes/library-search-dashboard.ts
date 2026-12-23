/**
 * Search by meaning on the dashboard, called by library-dashboard-routes.ts.
 *
 *   GET  /dashboard/library/search         the form; with `?file=`, files like that one. Sends nothing
 *   POST /dashboard/library/search         search; the text goes to the AI provider when it is turned on
 */

import type { AppContext, AppDeps, SignedIn } from "../app-context.js";
import { html } from "../http-responses.js";
import { LibraryError, type LibraryErrorCode } from "../library/library-errors.js";
import { libraryServiceFor } from "../library/library-service.js";
import { messagesFor } from "../pages/i18n.js";
import {
  SEARCH_CHOICES,
  type SearchChoice,
  type SearchPageView,
  searchPage,
  similarPage,
} from "../pages/library-search-page.js";
import { withPreferenceCookies } from "../pages/preferences.js";
import { usagePageContext } from "./usage-dashboard-routes.js";

/** `form`: what was searched for, or null when the page is only opened. */
export async function searchResponse(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  form: FormData | null = null,
): Promise<Response> {
  const { page, resolved } = await usagePageContext(ctx, request, signedIn);
  const cookies = withPreferenceCookies(resolved);
  // The small pictures of the files come from this server.
  const show = (status: number, body: string) =>
    html(status, body, cookies, { "img-src": "'self'" });
  const library = libraryServiceFor(ctx, deps, signedIn.account.id);
  const { problems } = messagesFor(page.prefs.lang).library;
  const choice: SearchChoice = Object.fromEntries(
    SEARCH_CHOICES.map((name) => [name, String(form?.get(name) ?? "").trim()] as const).filter(
      ([, value]) => value,
    ),
  );
  const viewOf = async (): Promise<SearchPageView> => {
    const [status, { projects }] = await Promise.all([
      library.ai.status(),
      library.organise.projects(),
    ]);
    return { status, projects, choice };
  };
  const failed = (code: LibraryErrorCode, view: SearchPageView | null) =>
    show(
      new LibraryError(code, "").status,
      searchPage({ ...page, notice: { warning: problems[code] } }, view),
    );
  try {
    const file = form ? null : new URL(request.url).searchParams.get("file");
    if (file) {
      const [asset, similar] = await Promise.all([library.get(file), library.search.similar(file)]);
      return show(200, similarPage(page, asset.name, similar));
    }
    const answer = form ? await library.search.files({ ...choice }, "dashboard") : undefined;
    return show(200, searchPage(page, { ...(await viewOf()), answer }));
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    return failed(error.code, await viewOf().catch(() => null));
  }
}
