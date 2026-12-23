/** What the forms of the library's dashboard pages have in common. */

import { type AppContext, type AppDeps, type SignedIn, usageLedgerFor } from "../app-context.js";
import { redirect } from "../http-responses.js";
import { type LibraryQuery, libraryHref, readQuery } from "../pages/library-query.js";
import type { NoticeCode } from "../pages/notice-codes.js";
import { recordActivity } from "../usage/record-activity.js";

export type Post = (
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  form: FormData,
) => Promise<Response>;

/** The list the form was sent from. */
export const backOf = (form: FormData): LibraryQuery =>
  readQuery(new URLSearchParams(String(form.get("back") ?? "")));

export function savedAt(query: LibraryQuery, notice: NoticeCode): Response {
  const href = libraryHref(query);
  return redirect(`${href}${href.includes("?") ? "&" : "?"}notice=${notice}`);
}

export function logTo(ctx: AppContext, deps: AppDeps, id: string) {
  return (kind: string, target: string) =>
    recordActivity(usageLedgerFor(ctx.env, deps, id), { actor: `dashboard:${id}`, kind, target });
}
