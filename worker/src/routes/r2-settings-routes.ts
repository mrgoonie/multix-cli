/**
 * POST /dashboard/storage: save (after a live access check) or remove the
 * account's output storage settings (Cloudflare R2 or another S3-compatible
 * bucket). Called by dashboard-routes.ts after the Origin,
 * session and CSRF checks. Outcomes are reported with fixed notice codes
 * (pages/notice-codes.ts); submitted values are never echoed or logged.
 */

import type { Account } from "../accounts/account-store.js";
import { parseR2Settings, r2Prefix } from "../accounts/r2-settings.js";
import type { AppContext } from "../app-context.js";
import { redirect } from "../http-responses.js";
import { logEvent } from "../redaction.js";
import { checkR2Access } from "../storage/r2-access-check.js";
import type { AccountUsageStub } from "../usage/account-usage.js";
import { recordActivity } from "../usage/record-activity.js";

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

export async function handleR2SettingsPost(
  ctx: AppContext,
  account: Account,
  form: FormData,
  usage?: AccountUsageStub,
): Promise<Response> {
  const actor = `dashboard:${account.id}`;
  if (form.get("intent") === "delete") {
    await ctx.accounts.deleteR2Settings(account.id);
    logEvent("info", "r2_settings_removed", { user: account.id });
    await recordActivity(usage, { actor, kind: "storage.removed" });
    return redirect("/dashboard?notice=r2-removed");
  }
  const parsed = parseR2Settings({
    accountId: field(form, "account_id"),
    endpoint: field(form, "endpoint"),
    region: field(form, "region"),
    addressing: field(form, "addressing"),
    linkExpirySeconds: field(form, "link_expiry_seconds"),
    accessKeyId: field(form, "access_key_id"),
    secretAccessKey: field(form, "secret_access_key"),
    bucket: field(form, "bucket"),
    publicBaseUrl: field(form, "public_base_url"),
    prefix: field(form, "prefix"),
  });
  if (!parsed.ok) return redirect(`/dashboard?notice=r2-invalid-${parsed.problem}`);

  const result = await checkR2Access(parsed.settings, ctx.fetch, r2Prefix(parsed.settings));
  if (result !== "ok") {
    logEvent("warn", "r2_settings_check_failed", { user: account.id, result });
    return redirect(`/dashboard?notice=r2-${result}`);
  }
  await ctx.accounts.saveR2Settings(account.id, parsed.settings);
  logEvent("info", "r2_settings_saved", { user: account.id });
  await recordActivity(usage, { actor, kind: "storage.saved" });
  return redirect("/dashboard?notice=r2-saved");
}
