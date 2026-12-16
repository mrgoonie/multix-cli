/**
 * The one-time owner claim on the standalone server (SQLite file, in-memory
 * rate limiter): it survives a restart, closes the first-boot bootstrap, and
 * stays absent when MULTIX_BOOTSTRAP_TOKEN is unset.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bytesToBase64 } from "../../src/accounts/base64.js";
import { openDatabase } from "../sqlite-database.js";
import { type StandaloneApp, createStandaloneApp } from "../standalone-app.js";
import { prepareBootstrap } from "../standalone-bootstrap.js";

const BASE = "https://multix.example.com";
const TOKEN = "tose-generated-bootstrap-token-0123456789abcdef";
const OWNER = { owner_email: "owner@example.com", owner_external_id: "tose-user-42" };

let dir: string;
const open: { app: StandaloneApp; close(): Promise<void> }[] = [];

function vars(extra: Record<string, string> = {}): Record<string, string> {
  return {
    MULTIX_PUBLIC_URL: BASE,
    MULTIX_LOCAL_AUTH: "true",
    SESSION_SECRET: "standalone-session-secret-0123456789abcdef",
    SECRETS_ENCRYPTION_KEY: bytesToBase64(new Uint8Array(32).fill(9)),
    ...extra,
  };
}

async function start(extra: Record<string, string>, authRateLimit?: number) {
  const database = openDatabase(join(dir, "multix.sqlite"));
  const app = await createStandaloneApp({ database, vars: vars(extra), authRateLimit });
  const printed: string[] = [];
  const state = await prepareBootstrap(app.env, (line) => printed.push(line));
  const running = {
    app,
    state,
    printed,
    async close() {
      await app.stop(1000);
      database.close();
    },
  };
  open.push(running);
  return running;
}

function claim(app: StandaloneApp, token = TOKEN, owner: object = OWNER): Promise<Response> {
  return app.fetch(
    new Request(`${BASE}/api/v1/bootstrap/claim`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(owner),
    }),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "multix-claim-"));
});

afterEach(async () => {
  for (const running of open.splice(0)) await running.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("owner claim on the standalone server", () => {
  it("is 404 when MULTIX_BOOTSTRAP_TOKEN is unset", async () => {
    const { app, state } = await start({});
    expect(state).toBe("generated");
    expect((await claim(app)).status).toBe(404);
  });

  it("claims once, survives a restart and closes the bootstrap", async () => {
    const first = await start({ MULTIX_BOOTSTRAP_TOKEN: TOKEN });
    expect(first.state).toBe("env_token");
    const response = await claim(first.app);
    expect(response.status).toBe(200);
    const result = (await response.json()) as { account_id: string };
    expect(result.account_id).toMatch(/^local-/);
    expect((await first.app.fetch(new Request(`${BASE}/dashboard/setup`))).status).toBe(404);
    await open.splice(0)[0]?.close();

    const second = await start({ MULTIX_BOOTSTRAP_TOKEN: TOKEN });
    expect(second.state).toBe("done");
    expect(second.printed).toEqual([]);
    const repeat = await claim(second.app);
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual(result);
    const other = await claim(second.app, TOKEN, { owner_email: "else@example.com" });
    expect(other.status).toBe(409);
  });

  it("rate limits failed attempts with the server's auth limiter", async () => {
    const { app } = await start({ MULTIX_BOOTSTRAP_TOKEN: TOKEN }, 2);
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await claim(app, `wrong-${i}`)).status);
    expect(statuses).toEqual([401, 401, 429]);
  });
});
