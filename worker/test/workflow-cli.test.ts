/** `multix workflow` against the real REST API. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadCliProgram } from "./cli-program.js";
import { URI, workflowRest } from "./workflow-rest.js";

const SERVER = "https://multix.example";
const env = { ...process.env };
let printed: string[];

beforeEach(() => {
  printed = [];
  vi.spyOn(console, "log").mockImplementation((line) => void printed.push(String(line)));
});
afterEach(() => {
  process.env = { ...env };
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function setup() {
  const w = await workflowRest();
  process.env.MULTIX_API_KEY = w.key;
  process.env.MULTIX_REMOTE_URL = SERVER;
  const wire = { lose: false };
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith(SERVER)) throw new Error(`unexpected request to ${url}`);
    const answer = await w.a.browser.request(url.slice(SERVER.length), init as never);
    if (wire.lose && init?.method === "POST") {
      wire.lose = false;
      throw new TypeError("fetch failed");
    }
    return answer;
  });
  /** Run the command and return what it printed. */
  const cli = async (...args: string[]): Promise<string> => {
    printed = [];
    const program = await loadCliProgram();
    await program.parseAsync(["workflow", ...args], { from: "user" });
    return printed.join("\n");
  };
  return { ...w, cli, wire };
}
const SUBJECT = ["--input", "subject=a red fox"];

describe("multix workflow", () => {
  it("goes from reading a workflow to the record of its run", async () => {
    const w = await setup();
    const shown = await w.cli("describe", "studio");
    expect(shown).toContain("snow.2  after still.2");
    const [, revision = "", digest = ""] = /--revision (\d+) --digest (\S+)/.exec(shown) ?? [];

    const terms = ["--max-cost", "2", "--cost-policy", "estimate"];
    const plan = await w.cli("plan", "studio", ...SUBJECT, ...terms);
    expect(plan).toMatch(/still\.1 \(16:9\) {2}gemini generate {2}\S+ {2}\$0\.\d+ \(estimated\)/);
    expect(plan).toContain("Would start once authorized. Nothing was started.");
    await expect(w.cli("run", "studio", ...SUBJECT, "--no-wait")).rejects.toThrow("not authorized");

    const allow = ["--revision", revision, "--digest", digest];
    expect(await w.cli("authorize", "studio", ...allow, ...terms)).toContain("up to $2 each");
    const started = await w.cli("run", "studio", ...SUBJECT, "--no-wait");
    const id = /Run (\S+): running/.exec(started)?.[1] as string;
    await w.finishAll();
    await w.cli("status", id);
    await w.finishAll();
    const done = await w.cli("status", id, "--wait");
    expect(done).toContain(`Run ${id}: succeeded`);
    expect(done).toContain("snow.2 (9:16): succeeded");
    expect(JSON.parse(await w.cli("record", id))).toMatchObject({ run_id: id, trace_id: id });
    expect(await w.cli("list")).toContain(`Authorized: ${URI} revision ${revision}, up to $2`);
    expect(await w.cli("revoke", "studio")).toBe("Withdrawn.");
    expect(w.jobIds()).toHaveLength(4);
  });

  it("names the key that finds a run whose answer was lost", async () => {
    const w = await setup();
    await w.authorize();
    w.wire.lose = true;
    const lost = await w.cli("run", "studio", ...SUBJECT, "--no-wait").catch((e: Error) => e);
    const key = /--idempotency-key (\S+)/.exec((lost as Error).message)?.[1] as string;
    expect(key).toBeTruthy();
    const again = await w.cli("run", "studio", ...SUBJECT, "--no-wait", "--idempotency-key", key);
    expect(again).toContain(": running");
    expect(w.jobIds()).toHaveLength(2);
    const id = /Run (\S+):/.exec(again)?.[1] as string;
    expect(await w.cli("cancel", id)).toContain(": canceled");
  });

  it("refuses what cannot be a skill, an input or an amount before asking the server", async () => {
    const w = await setup();
    await expect(w.cli("describe", "My Skill")).rejects.toThrow("neither a skill name");
    await expect(w.cli("plan", "studio", "--input", "subject")).rejects.toThrow("name=value");
    await expect(w.cli("plan", "studio", ...SUBJECT, "--max-cost", "x")).rejects.toThrow(
      "--max-cost",
    );
  });
});
