/**
 * The backups page of the media library, called by library-dashboard-routes.ts.
 *
 *   GET  /dashboard/library/backups          backups, and how the last restores went
 *   POST /dashboard/library/backups          make or delete one
 *   POST /dashboard/library/backups/key      create or enter the recovery key; a new one is in the answer only
 *   POST /dashboard/library/backups/restore  check or restore one, or look for missing files again
 */

import type { AppContext, AppDeps, SignedIn } from "../app-context.js";
import { html, redirect } from "../http-responses.js";
import { LibraryError, type LibraryErrorCode } from "../library/library-errors.js";
import { type LibraryService, libraryServiceFor } from "../library/library-service.js";
import { messagesFor } from "../pages/i18n.js";
import {
  BACKUPS_PATH,
  type BackupsView,
  RECOVERY_KEY_PATH,
  RESTORE_PATH,
  libraryBackupsPage,
} from "../pages/library-backups-page.js";
import type { NoticeCode } from "../pages/notice-codes.js";
import { withPreferenceCookies } from "../pages/preferences.js";
import { usagePageContext } from "./usage-dashboard-routes.js";

const RESTORES_SHOWN = 5;

type Extra = Pick<BackupsView, "chosen" | "newKey" | "checked">;

async function viewOf(library: LibraryService, extra: Extra): Promise<BackupsView> {
  const [list, { restores }, { projects }] = await Promise.all([
    library.backups.list(),
    library.backups.restores(),
    library.organise.projects(),
  ]);
  return { list, restores: restores.slice(0, RESTORES_SHOWN), projects, ...extra };
}

/** `problem`: what stopped a change on this page. */
export async function backupsResponse(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  extra: Extra = {},
  problem?: LibraryErrorCode,
): Promise<Response> {
  const { page, resolved } = await usagePageContext(ctx, request, signedIn);
  const { problems } = messagesFor(page.prefs.lang).library;
  const answer = (code: LibraryErrorCode | undefined, view: BackupsView | null) =>
    html(
      code ? new LibraryError(code, "").status : 200,
      libraryBackupsPage(code ? { ...page, notice: { warning: problems[code] } } : page, view),
      withPreferenceCookies(resolved),
    );
  try {
    const chosen = { id: new URL(request.url).searchParams.get("backup") ?? undefined };
    const library = libraryServiceFor(ctx, deps, signedIn.account.id);
    return answer(problem, await viewOf(library, { chosen, ...extra }));
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    return answer(problem ?? error.code, null);
  }
}

const field = (form: FormData, name: string): string => String(form.get(name) ?? "").trim();

/** What a restore form asked for. */
function chosenIn(form: FormData): NonNullable<BackupsView["chosen"]> {
  return {
    id: field(form, "other_id") || field(form, "backup_id") || undefined,
    path: field(form, "path") || undefined,
    place: field(form, "place") || undefined,
  };
}

type Log = (kind: string, target: string) => Promise<void>;
type Change = (
  library: LibraryService,
  form: FormData,
  log: Log,
) => Promise<Extra | { to: NoticeCode; part?: string }>;

const changeKey: Change = async ({ backups }, form, log) => {
  const made = await backups.setRecoveryKey({
    recovery_key: field(form, "recovery_key"),
    replace: field(form, "replace") === "yes",
  });
  await log("library.recovery_key_set", made.key_id);
  return made.recovery_key ? { newKey: made.recovery_key } : { to: "recovery-key-saved" };
};

const changeBackups: Change = async ({ backups }, form, log) => {
  if (field(form, "intent") === "delete") {
    const { id } = await backups.remove(field(form, "id"));
    await log("library.backup_deleted", id);
    return { to: "backup-deleted" };
  }
  const { id } = await backups.create({ project_id: field(form, "project_id") });
  await log("library.backup_created", id);
  return { to: "backup-created" };
};

const changeRestores: Change = async ({ backups }, form, log) => {
  const intent = field(form, "intent");
  if (intent === "look-again") {
    await backups.recheck(field(form, "id"));
    return { to: "restore-checking", part: "#restores" };
  }
  const chosen = chosenIn(form);
  const answer = await backups.restore({
    backup_id: chosen.id,
    path: chosen.path,
    storage_map: chosen.place,
    recovery_key: field(form, "recovery_key"),
    preview: intent !== "restore",
  });
  if (answer.preview) return { chosen, checked: answer };
  await log("library.restored", answer.backup_id);
  return { to: "library-restored", part: "#restores" };
};

export const BACKUP_POSTS: Record<string, Change> = {
  [RECOVERY_KEY_PATH]: changeKey,
  [BACKUPS_PATH]: changeBackups,
  [RESTORE_PATH]: changeRestores,
};

/** Make a change and show the page again, with what stopped it if something did. */
export async function postBackups(
  ctx: AppContext,
  deps: AppDeps,
  request: Request,
  signedIn: SignedIn,
  form: FormData,
  log: Log,
): Promise<Response> {
  const change = BACKUP_POSTS[new URL(request.url).pathname] as Change;
  try {
    const done = await change(libraryServiceFor(ctx, deps, signedIn.account.id), form, log);
    if ("to" in done) return redirect(`${BACKUPS_PATH}?notice=${done.to}${done.part ?? ""}`);
    return backupsResponse(ctx, deps, request, signedIn, done);
  } catch (error) {
    if (!(error instanceof LibraryError)) throw error;
    return backupsResponse(ctx, deps, request, signedIn, { chosen: chosenIn(form) }, error.code);
  }
}
