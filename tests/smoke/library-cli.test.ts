/**
 * `multix library` through dist/cli.js, with a media library server on
 * loopback: a generation works with sync off or the server gone, and with
 * sync on its file is streamed to the link the server returned.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedEnv } from "./child-env.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "../../dist/cli.js");
const FAKE_TTS = pathToFileURL(path.resolve(here, "fixtures/fake-elevenlabs-fetch.mjs")).href;
const KEY = "mxk_smoke_test_not_a_real_key";

describe("library (smoke)", { timeout: 30_000 }, () => {
  let tmp: string;
  let server: http.Server;
  let origin: string;
  let requests: { line: string; headers: http.IncomingHttpHeaders; body: Buffer }[];

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-library-smoke-"));
    requests = [];
    server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      requests.push({
        line: `${req.method} ${req.url}`,
        headers: req.headers,
        body: Buffer.concat(chunks),
      });
      const reply = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url === "/api/v1/me") {
        reply({ id: "gh-1", login: "octocat", api_key_scopes: ["library:write"] });
      } else if (req.url === "/api/v1/library/uploads") {
        const send = { method: "PUT", url: `${origin}/bucket/file`, headers: {}, expires_at: "" };
        reply({ id: "up_1", state: "pending", asset: null, send });
      } else if (req.url === "/api/v1/library/uploads/up_1/finish") {
        reply({ id: "med_1", ref: "multix://media/med_1", name: "x.mp3" });
      } else {
        res.writeHead(200).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const cli = (...args: string[]) =>
    execa("node", ["--import", FAKE_TTS, CLI, ...args], {
      cwd: tmp,
      env: {
        ...isolatedEnv(tmp),
        ELEVENLABS_API_KEY: "test-not-a-key",
        MULTIX_API_KEY: KEY,
        MULTIX_REMOTE_URL: origin,
        MULTIX_HISTORY: "",
        MULTIX_HISTORY_FILE: path.join(tmp, "history.jsonl"),
        MULTIX_LIBRARY_SYNC_FILE: path.join(tmp, "sync.json"),
      },
      extendEnv: false,
      reject: false,
    });
  const speak = (name: string) =>
    cli("elevenlabs", "tts", "--text", name, "--output", name, "--json");

  it("generates offline, and sends a run's file only while sync is on", async () => {
    const off = await speak("one.mp3");
    expect(off.exitCode, off.stdout).toBe(0);
    expect(requests).toEqual([]);

    const on = await cli("library", "sync", "on", "--json");
    expect(JSON.parse(on.stdout)).toMatchObject({
      ok: true,
      data: { enabled: true, account: "octocat", synced: 0, waiting: 0 },
    });
    const synced = await speak("two.mp3");
    expect(synced.exitCode, synced.stderr).toBe(0);
    expect(JSON.parse(synced.stdout).ok).toBe(true);
    const bytes = fs.readFileSync(path.join(tmp, "two.mp3"));
    const put = requests.find((r) => r.line === "PUT /bucket/file");
    expect(put?.body).toEqual(bytes);
    expect(put?.headers["content-length"]).toBe(String(bytes.length));
    expect(put?.headers["transfer-encoding"]).toBeUndefined();
    // The API key goes to the server, never to the storage service.
    expect(put?.headers.authorization).toBeUndefined();
    const announced = requests.find((r) => r.line.endsWith("/uploads"))?.body.toString() ?? "{}";
    expect(JSON.parse(announced)).toMatchObject({
      name: "two.mp3",
      source: "synced",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      provider: "elevenlabs",
    });
    expect(announced).not.toContain(tmp);

    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    const unreachable = await speak("three.mp3");
    expect(unreachable.exitCode).toBe(0);
    expect(JSON.parse(unreachable.stdout).ok).toBe(true);
    expect(unreachable.stderr).toMatch(/saved here but not in your media library yet/);
    expect(unreachable.stderr).not.toContain(KEY);
    const status = JSON.parse((await cli("library", "sync", "status", "--json")).stdout);
    expect(status.data.profiles).toMatchObject([{ synced: 1, waiting: 1, enabled: true }]);
  });

  it("uploads the files it is given and refuses a missing one before sending any", async () => {
    fs.writeFileSync(path.join(tmp, "a.png"), "A");
    const missing = await cli("library", "upload", "a.png", "nope.png", "--json");
    expect(JSON.parse(missing.stdout).error.code).toBe("NOT_FOUND");
    expect(requests).toEqual([]);
    const done = await cli("library", "upload", "a.png", "--json");
    expect(JSON.parse(done.stdout)).toMatchObject({
      ok: true,
      data: { files: [{ path: "a.png", sent: true, asset: { id: "med_1" } }] },
    });
  });
});
