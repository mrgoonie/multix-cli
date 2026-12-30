/** Backups over MCP, the CLI and the dashboard: the same answers as REST, and no key where it does not belong. */

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run as cliRun } from "../../src/agent/run-state.js";
import { registerLibraryCommands } from "../../src/commands/library/index.js";
import { ELSEWHERE, type Server, backupServer, sendBackup } from "./backup-setup.js";
import { RUNS, send } from "./library-runs.js";
import { authorizeAndGetToken, hiddenField, mcpCall, registerClient } from "./oauth-harness.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON of several clients, compared as data
type Json = any;
const originalFetch = globalThis.fetch;
const env = { ...process.env };
let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "multix-backup-clients-"));
});
afterEach(() => {
  process.env = { ...env };
  process.exitCode = undefined;
  globalThis.fetch = originalFetch;
  cliRun.json = false;
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** A server with one stored file in a project, and its recovery key. */
async function filled() {
  const server = await backupServer();
  const project = await server.project("Summer");
  const file = server.add("hero.png");
  await server.edit(file, { project_id: project, alias: "hero" });
  const { recovery_key: key } = await server.ok("/library/recovery-key", send("POST", {}));
  return { server, project, file, key: key as string };
}

/** Run `multix library backups …` here against a server in this process. */
async function cliFor(server: Server) {
  process.env.MULTIX_REMOTE_URL = "https://multix.example";
  process.env.MULTIX_API_KEY = await server.a.key(RUNS);
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    if (!url.startsWith("https://multix.example")) return server.s3.fetch(url, init);
    const answer = await server.a.browser.request(url.slice(22), init as never);
    // The alarm that looks for restored files.
    if (/\/restores(\/\w+\/check)?$/.test(url) && init.method === "POST") {
      await server.settle(server.a.userId);
    }
    return answer;
  }) as never;
  return async (...args: string[]): Promise<{ text: string; code: number }> => {
    process.exitCode = undefined;
    const program = new Command();
    registerLibraryCommands(program);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await program.parseAsync(["node", "multix", "library", "backups", ...args]);
    const text = log.mock.calls.map(([line]) => String(line)).join("\n");
    log.mockRestore();
    return { text, code: Number(process.exitCode ?? 0) };
  };
}

describe("MCP", () => {
  it("makes and lists backups, and neither takes nor gives a key", async () => {
    const server = await backupServer();
    server.add("a.png");
    const token = await authorizeAndGetToken(
      server.a.browser,
      await registerClient(server.a.browser),
    );
    const mcp = async (name: string, args: object): Promise<Json> =>
      (
        (await (
          await mcpCall(server.a.browser, token, "tools/call", { name, arguments: args })
        ).json()) as Json
      ).result;
    const early = await mcp("multix_library_manage", { action: "create_backup" });
    expect(early).toMatchObject({ isError: true });
    expect(JSON.stringify(early)).toContain("recovery_key_needed");
    const { recovery_key: key } = await server.ok("/library/recovery-key", send("POST", {}));
    const made = await mcp("multix_library_manage", { action: "create_backup" });
    expect(made.structuredContent).toMatchObject({ files: 1, project: null });
    const listed = await mcp("multix_library", { action: "backups" });
    expect(listed.structuredContent.backups).toMatchObject([{ id: made.structuredContent.id }]);
    // The two reads can fall in different seconds, so ages are not compared.
    const ageless = (body: Json) => ({
      ...body,
      latest_age_seconds: undefined,
      backups: body.backups.map((b: Json) => ({ ...b, age_seconds: undefined })),
    });
    expect(ageless(listed.structuredContent)).toEqual(ageless(await server.ok("/library/backups")));
    const restores = await mcp("multix_library", { action: "restores" });
    expect(restores.structuredContent).toEqual({ restores: [] });
    expect(JSON.stringify([made, listed, restores])).not.toContain(key.slice(5, 40));
    const { tools } = (
      (await (await mcpCall(server.a.browser, token, "tools/list", {})).json()) as Json
    ).result;
    for (const { name, inputSchema } of tools) {
      expect([name, JSON.stringify(inputSchema)]).not.toContain("recovery_key");
    }
  });
});

describe("CLI", () => {
  it(
    "says what a backup leaves out and what a restore could not find",
    { timeout: 40_000 },
    async () => {
      const { server, file, key } = await filled();
      const from = await cliFor(server);
      expect((await from("list")).text).toContain("No complete backup yet.");
      const made = (await from("create")).text;
      expect(made).toContain("1 file in 1 version");
      expect(made).toContain("The media files are not part of it.");
      const id = /bkp_\w+/.exec(made)?.[0] as string;
      const folder = join(dir, "copy");
      await from("download", id, "--output", folder);
      expect(readdirSync(folder)).toContain("backup.json");
      for (const name of readdirSync(folder)) {
        expect(readFileSync(join(folder, name), "latin1")).not.toContain("hero");
      }

      const target = await backupServer({ settings: ELSEWHERE });
      const keyFile = join(dir, "key");
      writeFileSync(keyFile, `${key}\n`);
      const to = await cliFor(target);
      const args = ["restore", folder, "--recovery-key-file", keyFile];
      await expect(to(...args, "--map", "somewhere")).rejects.toThrow("--map takes");
      expect((await to(...args, "--preview")).text).toContain("say where they are now with --map");
      const partial = await to(...args, "--map", "connected");
      expect(partial.code).toBe(1);
      expect(partial.text).toContain("restored in part");
      expect(partial.text).toMatch(/The backup was \d+ s old/);
      expect(partial.text).toMatch(/0 verified, .* 1 missing/);
      expect(partial.text).toMatch(/Recovery took \d+ s\./);

      // The file turns up: the same command sends it and finishes.
      const from2 = await cliFor(server);
      const media = await from2("download", id, "--output", folder, "--files");
      expect(media.text).toContain("1 saved, 0 already there, 0 gone or changed");
      const again = await cliFor(target);
      const done = await again(...args, "--map", "connected");
      expect(done).toMatchObject({ code: 0 });
      expect(done.text).toContain("everything is there");
      expect(await target.ok(`/library/assets/${file}`)).toMatchObject({
        alias_ref: "@summer/hero",
      });
      expect((await again("restores")).text).toContain("restored, everything is there");
    },
  );

  it("reports media files that are gone, and keeps the rest", async () => {
    const { server } = await filled();
    server.add("lost.png");
    const cli = await cliFor(server);
    const id = /bkp_\w+/.exec((await cli("create")).text)?.[0] as string;
    const lost = [...server.s3.objects.keys()].find((path) => path.endsWith("lost.png"));
    server.s3.objects.delete(lost as string);
    const { text, code } = await cli("download", id, "--output", join(dir, "c"), "--files");
    expect(code).toBe(1);
    expect(text).toContain("1 saved, 0 already there, 1 gone or changed");
  });

  it("repairs a damaged copy when it is downloaded again", async () => {
    const { server } = await filled();
    const cli = await cliFor(server);
    const id = /bkp_\w+/.exec((await cli("create")).text)?.[0] as string;
    const folder = join(dir, "c");
    await cli("download", id, "--output", folder);
    for (const name of ["part-00001.bin", "backup.json"]) {
      const right = readFileSync(join(folder, name));
      const damaged = Buffer.from(right);
      damaged[40] = (damaged[40] as number) ^ 1;
      writeFileSync(join(folder, name), damaged);
      expect((await cli("download", id, "--output", folder)).code).toBe(0);
      expect(readFileSync(join(folder, name)).equals(right), name).toBe(true);
    }
  });

  it("does not lose a new key when it cannot be written down", async () => {
    const server = await backupServer();
    const cli = await cliFor(server);
    const file = join(dir, "key");
    writeFileSync(file, "something else");
    await expect(cli("key", "--save-to", file)).rejects.toThrow("Cannot create");
    expect((await server.ok("/library/backups")).recovery_key.configured).toBe(false);
    const { text } = await cli("key", "--save-to", `${file}2`);
    const saved = readFileSync(`${file}2`, "utf8").trim();
    expect(saved).toMatch(/^mxrk_[0-9a-f]{64}_[0-9a-f]{8}$/);
    expect(text).not.toContain(saved);
    await expect(cli("key", "--save-to", `${file}3`)).rejects.toMatchObject({
      remoteCode: "recovery_key_exists",
    });
    expect(readdirSync(dir)).not.toContain("key3");
  });
});

describe("dashboard", () => {
  it("creates the key once, makes, checks and restores backups without script", async () => {
    const { server, key, project } = await filled();
    const target = await backupServer({ settings: ELSEWHERE });
    const open = async (query = "", w = target) =>
      (await w.a.browser.request(`/dashboard/library/backups${query}`)).text();
    const first = await open();
    expect(first).toContain("Create recovery key");
    expect(first).not.toContain("Back up now");
    const csrf = hiddenField(first, "csrf");
    const post = (path: string, fields: Record<string, string>) =>
      target.a.browser.post(`/dashboard/library/backups${path}`, [
        ["csrf", csrf],
        ...Object.entries(fields),
      ]);
    const made = await post("/key", {});
    expect(made.headers.get("cache-control")).toBe("no-store");
    const shown = /mxrk_[0-9a-f]{64}_[0-9a-f]{8}/.exec(await made.text())?.[0] as string;
    expect(shown).toBeTruthy();
    expect(await open()).not.toContain(shown);
    expect((await post("", { intent: "create", project_id: "" })).status).toBe(303);
    expect(await open("?notice=backup-created")).toContain("The newest backup is 1 minute old");

    // A backup of the other server, copied to a folder of this bucket.
    const backup = await server.ok("/library/backups", send("POST", { project_id: project }));
    await sendBackup(server, target, backup.id);
    const fields = { other_id: backup.id, recovery_key: key };
    const asked = await post("/restore", { ...fields, intent: "restore", place: "" });
    expect(asked.status).toBe(409);
    const text = await asked.text();
    expect(text).toContain("Choose below where they are now");
    expect(text).toContain(`value="${backup.id}" selected`);
    expect(text).not.toContain(key);
    const checked = await post("/restore", { ...fields, intent: "check", place: "connected" });
    expect(await checked.text()).toContain("This backup can be restored");
    expect((await target.ok("/library/restores")).restores).toEqual([]);
    const restored = await post("/restore", { ...fields, intent: "restore", place: "connected" });
    expect(restored.headers.get("location")).toBe(
      "/dashboard/library/backups?notice=backup-restored#restores",
    );
    await target.settle(target.a.userId);
    const page = await open();
    expect(page).toContain('<li class="unknown">1 missing</li>');
    const [{ id }] = (await target.ok("/library/restores")).restores;
    expect((await post("/restore", { intent: "look-again", id })).status).toBe(303);
    const wrong = await post("/restore", { ...fields, recovery_key: shown, intent: "check" });
    expect(wrong.status).toBe(422);
    await post("", { intent: "delete", id: backup.id });
    expect(await open()).not.toContain(backup.id);
    const library = await (await target.a.browser.request("/dashboard/library")).text();
    expect(library).toContain('href="/dashboard/library/backups"');
  });
});
