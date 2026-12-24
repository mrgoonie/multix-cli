/** AI descriptions through REST, MCP, the CLI and the dashboard, with a provider that answers from memory. */

import { Command } from "commander";
import { vi } from "vitest";
import { run as cliRun } from "../../src/agent/run-state.js";
import { registerLibraryCommands } from "../../src/commands/library/index.js";
import { classifyError } from "../../src/core/error-classify.js";
import type { AiHost } from "../src/library/ai-runner.js";
import type { ObjectRecord } from "../src/library/library-types.js";
import { accountFolder, storageBindingOf } from "../src/library/storage-binding.js";
import { type Sent, answer } from "./ai-setup.js";
import { SETTINGS } from "./library-helpers.js";
import { librarySetup } from "./library-rest.js";
import { authorizeAndGetToken, mcpCall, registerClient } from "./oauth-harness.js";
import { memoryUsageNamespace } from "./usage-sql.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON of several clients, compared as data
type Json = any;
const SERVER = "https://multix.example";

export async function aiClients() {
  const usage = memoryUsageNamespace(() => Date.now());
  const sent: Sent[] = [];
  const provider = { respond: async (_request: Sent): Promise<Response> => answer() };
  const w = await librarySetup(
    { MULTIX_USAGE: usage.namespace },
    {
      ai: (user): AiHost => ({
        ledger: () => usage.namespace.getByName(user),
        key: async () => ({ key: "gemini-test-value-1" }),
        fetch: async (url, init) => {
          const request = {
            url: String(url),
            body: JSON.parse(String(init?.body)),
            headers: Object.fromEntries(new Headers(init?.headers)),
          };
          sent.push(request);
          return provider.respond(request);
        },
      }),
    },
  );
  const { a } = w;
  await a.connect(SETTINGS);
  const owner = await a.key([
    "account",
    "usage",
    "usage:manage",
    "library:read",
    "library:write",
    "library:ai",
  ]);
  const send = (method: string, body?: object) => ({
    method,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const rest = (method: string, path: string, body?: object, as = owner) =>
    a.call(path, send(method, body), as);
  await rest("PATCH", "/provider-keys", { keys: { GEMINI_API_KEY: "gemini-test-value-1" } });
  const token = await authorizeAndGetToken(a.browser, await registerClient(a.browser));
  const mcp = async (args: object, tool = "multix_library_ai"): Promise<Json> => {
    const response = await mcpCall(a.browser, token, "tools/call", { name: tool, arguments: args });
    return ((await response.json()) as Json).result.structuredContent;
  };
  process.env.MULTIX_REMOTE_URL = SERVER;
  process.env.MULTIX_API_KEY = owner;
  globalThis.fetch = ((input: string, init?: RequestInit) =>
    a.browser.request(String(input).slice(SERVER.length), init as never)) as never;
  const cliText = async (...args: string[]): Promise<string> => {
    const program = new Command();
    program.exitOverride().configureOutput({ writeErr: () => {} });
    registerLibraryCommands(program);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await program.parseAsync(["node", "multix", "library", ...args]);
      return log.mock.calls.map(([line]) => String(line)).join("\n");
    } finally {
      log.mockRestore();
    }
  };
  const cli = async (...args: string[]): Promise<Json> => {
    cliRun.json = true;
    try {
      return JSON.parse(await cliText(...args));
    } catch (error) {
      const known = classifyError(error);
      return known.remote_code ?? known.code;
    } finally {
      cliRun.json = false;
    }
  };
  const bindingId = (await storageBindingOf(SETTINGS)).id;
  const folder = await accountFolder(a.userId, "multix");
  let n = 0;
  const add = (name: string, extra: Partial<ObjectRecord> = {}): string => {
    const key = `${folder}/${n++}/${name}`;
    w.s3.seed(`${SETTINGS.bucket}/${key}`, name);
    return w.core(a.userId).index.record({
      bindingId,
      key,
      name,
      source: "uploaded",
      bytes: name.length,
      mime: "image/png",
      storedAt: Date.now() - 1000 + n,
      ...extra,
    }).assetId;
  };
  const settle = () => w.settle(a.userId);
  return { ...w, usage, sent, provider, owner, rest, mcp, cli, cliText, add, settle };
}
