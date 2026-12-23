/** What every `multix library` and `multix workflow` command needs: the server, its key and output. */

import { run } from "../../agent/run-state.js";
import { requireApiKey } from "../../media-library/output-sync.js";
import { type LibraryAsset, RemoteLibrary } from "../../media-library/remote-library.js";
import { resolveRemoteUrl } from "../agent/history-sync.js";

export const URL_OPTION = [
  "--url <origin>",
  "Server origin (default: MULTIX_REMOTE_URL or https://multix.zuey.me)",
] as const;

export interface ServerOptions {
  url?: string;
}

export const megabytes = (bytes: number): string =>
  bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`;

export const assetLine = (a: LibraryAsset): string =>
  `${a.id}  ${a.created_at.slice(0, 16).replace("T", " ")}  ${a.kind}  ${megabytes(a.bytes)}  ${a.name}${a.status === "ready" ? "" : `  (${a.status})`}`;

export function print(value: unknown, lines: string[]): void {
  if (run.json) console.log(JSON.stringify(value));
  else for (const line of lines) console.log(line);
}

export function connect(
  opts: ServerOptions,
  scope:
    | "library:read"
    | "library:write"
    | "library:share"
    | "library:purge"
    | "library:ai"
    | "workflows"
    | "workflows:authorize",
): RemoteLibrary {
  const url = resolveRemoteUrl(opts.url);
  return new RemoteLibrary(url, requireApiKey(url, scope));
}
