/** `multix library shares`: public links to files of the library, for people without an account. */

import { readFileSync } from "node:fs";
import type { Command } from "commander";
import { ValidationError } from "../../core/errors.js";
import type { LibraryShare } from "../../media-library/remote-sharing.js";
import { type ServerOptions, URL_OPTION, connect, print } from "./library-client.js";

const DEFAULT_EXPIRY = "7d";
const UNIT_SECONDS = { m: 60, h: 3_600, d: 86_400, w: 604_800 } as const;

/** Seconds in `12h`, `7d` or `4w`; undefined for `never`. The server checks the limits. */
export function expirySeconds(value: string): number | undefined {
  if (value === "never") return undefined;
  const [, amount, unit] = /^(\d{1,6})([mhdw])$/.exec(value) ?? [];
  if (!amount || !unit) {
    throw new ValidationError('--expires must be a time such as 12h, 7d or 4w, or "never"');
  }
  return Number(amount) * UNIT_SECONDS[unit as keyof typeof UNIT_SECONDS];
}

/** The first line of a file, or of what is piped in, so that no password is in the command itself. */
function passwordFrom(file: string): string {
  let content: string;
  try {
    content = readFileSync(file === "-" ? 0 : file, "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    throw new ValidationError(`Cannot read the password from ${file} (${code ?? "error"})`);
  }
  const password = content.split(/\r?\n/, 1)[0] ?? "";
  if (password === "") throw new ValidationError("The password is empty");
  return password;
}

function shareLine(share: LibraryShare): string {
  const files = share.kind === "asset" || share.files === null ? "" : `${share.files} file(s)`;
  const end =
    share.state !== "active" ? share.state : share.expires_at ? `until ${share.expires_at}` : "";
  const details = [
    share.kind === "asset" ? "file" : "collection",
    files,
    share.pinned ? "" : "follows changes",
    share.password ? "password" : "",
    end || "no end date",
  ];
  return `${share.title}  ${details.filter(Boolean).join(", ")}  ${share.id}`;
}

const PUBLIC_ORIGINALS =
  "Your bucket also has a public address: whoever knows the address of a file there opens it without this link, even after you revoke it.";

async function listShares(opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:read").sharing.list();
  const lines = answer.shares.map(shareLine);
  print(answer, lines.length ? lines : ["No public links."]);
}

interface CreateOptions extends ServerOptions {
  collection?: string;
  fileVersion?: string;
  title?: string;
  expires: string;
  passwordFile?: string;
  follow?: boolean;
}

async function createShare(file: string | undefined, opts: CreateOptions): Promise<void> {
  if (Boolean(file) === Boolean(opts.collection)) {
    throw new ValidationError("Name one file, or a collection with --collection <id>");
  }
  const version = opts.fileVersion;
  if (version !== undefined && !/^[1-9]\d{0,8}$/.test(version)) {
    throw new ValidationError("--file-version must be a whole number from 1");
  }
  const expires = expirySeconds(opts.expires);
  const made = await connect(opts, "library:share").sharing.create({
    id: file,
    version: version === undefined ? undefined : Number(version),
    collection_id: opts.collection,
    title: opts.title,
    pinned: opts.follow ? false : undefined,
    password: opts.passwordFile === undefined ? undefined : passwordFrom(opts.passwordFile),
    expires_in_seconds: expires,
  });
  print(made, [
    made.url,
    shareLine(made.share),
    "Copy the link now: it is not shown again. Anyone who has it can open the files.",
    ...(made.share.originals_public ? [PUBLIC_ORIGINALS] : []),
  ]);
}

async function revokeShare(id: string, opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:share").sharing.revoke(id);
  print(answer, [
    `Revoked: ${answer.share.title}. The link no longer works.`,
    ...(answer.share.originals_public ? [PUBLIC_ORIGINALS] : []),
  ]);
}

export function registerShareCommands(library: Command): void {
  const shares = library.command("shares").description("Public links to files of the library");
  shares
    .command("list", { isDefault: true })
    .description("Show the public links; the links themselves are never shown again")
    .option(...URL_OPTION)
    .action(listShares);
  shares
    .command("create [file]")
    .description("Make a public link to a file (id or reference) or a collection")
    .option(...URL_OPTION)
    .option("--collection <id>", "Share this collection instead of a file")
    .option("--file-version <n>", "This version of the file instead of the current one")
    .option("--title <text>", "Heading visitors see (default: the name)")
    .option(
      "--expires <time>",
      "How long it works, such as 12h, 7d or 4w, or never",
      DEFAULT_EXPIRY,
    )
    .option("--password-file <path>", "Ask visitors for the password in this file (- = stdin)")
    .option("--follow", "Show later changes too: the current version, or files added later")
    .action(createShare);
  shares
    .command("revoke <id>")
    .description("End a public link at once")
    .option(...URL_OPTION)
    .action(revokeShare);
}
