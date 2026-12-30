/**
 * Where `multix prompt` keeps entries: a local directory, or the account's
 * library on a multix server with --remote.
 */

import { requireApiKey } from "../../media-library/output-sync.js";
import { filterEntries } from "../../prompts/filter.js";
import { RemotePrompts } from "../../prompts/remote.js";
import type { PromptEntry, PromptFilter } from "../../prompts/types.js";
import { resolveRemoteUrl } from "../agent/history-sync.js";
import { LocalLibrary } from "./local-library.js";

export interface BackendOptions {
  dir: string;
  remote?: boolean;
  url?: string;
}

export interface PromptLibrary {
  where: string;
  list(filter: PromptFilter): Promise<{ entries: PromptEntry[]; total: number }>;
  get(id: string): Promise<PromptEntry>;
  /** Returns the stored entry and where it went. A server gives it its own id. */
  add(entry: PromptEntry): Promise<{ entry: PromptEntry; at: string }>;
  update(entry: PromptEntry): Promise<PromptEntry>;
  remove(id: string): Promise<string>;
}

export function connectPrompts(
  url: string | undefined,
  scope: "library:read" | "library:write" | "library:ai + library:read",
): RemotePrompts {
  const origin = resolveRemoteUrl(url);
  return new RemotePrompts(origin, requireApiKey(origin, scope));
}

export function openLibrary(
  opts: BackendOptions,
  scope: "library:read" | "library:write",
  onBad: (name: string) => void = () => {},
): PromptLibrary {
  if (opts.remote || opts.url) {
    const server = connectPrompts(opts.url, scope);
    return {
      where: server.url,
      list: async (filter) => {
        const page = await server.list(filter);
        return { entries: page.prompts, total: page.total };
      },
      get: (id) => server.get(id),
      add: async (entry) => {
        const saved = await server.save(entry.recipe, entry.examples);
        return { entry: saved, at: server.url };
      },
      update: (e) => server.update(e.id, { recipe: e.recipe, examples: e.examples }),
      remove: async (id) => (await server.remove(id)).id,
    };
  }
  const local = new LocalLibrary(opts.dir);
  return {
    where: local.dir,
    list: async (filter) => filterEntries(local.all(onBad), filter),
    get: async (id) => local.get(id),
    add: async (entry) => ({ entry, at: await local.put(entry) }),
    update: async (entry) => {
      await local.put(entry);
      return entry;
    },
    remove: (id) => local.remove(id),
  };
}
