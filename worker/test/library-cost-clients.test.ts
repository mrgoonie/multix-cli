/** Costs over MCP, the CLI and the dashboard: the same answers as REST. */

import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run as cliRun } from "../../src/agent/run-state.js";
import { registerLibraryCommands } from "../../src/commands/library/index.js";
import { classifyError } from "../../src/core/error-classify.js";
import { costSetup } from "./cost-setup.js";
import { authorizeAndGetToken, hiddenField, mcpCall, registerClient } from "./oauth-harness.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON of several clients, compared as data
type Json = any;
const originalFetch = globalThis.fetch;
const env = { ...process.env };

afterEach(() => {
  process.env = { ...env };
  process.exitCode = undefined;
  globalThis.fetch = originalFetch;
  cliRun.json = false;
});

async function setup() {
  const w = await costSetup();
  const made = await w.make({ ...w.image, project: "Web" }, ["a.png", "b & c.png"], 0.5);
  const unknown = await w.make(w.image, ["x.png"], null);
  const token = await authorizeAndGetToken(w.a.browser, await registerClient(w.a.browser));
  const mcp = async (tool: string, args: object): Promise<Json> => {
    const answer = await mcpCall(w.a.browser, token, "tools/call", { name: tool, arguments: args });
    return ((await answer.json()) as Json).result.structuredContent;
  };
  process.env.MULTIX_REMOTE_URL = "https://multix.example";
  process.env.MULTIX_API_KEY = w.key;
  globalThis.fetch = ((input: string, init?: RequestInit) =>
    w.a.browser.request(
      String(input).slice("https://multix.example".length),
      init as never,
    )) as never;
  const cliText = async (...args: string[]): Promise<string> => {
    const program = new Command();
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
  return { ...w, made, unknown, mcp, cli, cliText };
}

describe("clients", () => {
  it("get one report, whether they ask over REST, MCP or the CLI", async () => {
    const w = await setup();
    const period = { from: "2020-01-01", to: "2020-06-01" };
    const search = new URLSearchParams({ ...period, by: "model" });
    const rest = await w.get(`/costs?${search}`);
    expect(
      await w.mcp("multix_library_costs", { action: "report", ...period, by: "model" }),
    ).toEqual(rest);
    expect(await w.cli("costs", "--from", period.from, "--to", period.to, "--by", "model")).toEqual(
      rest,
    );
    const [file] = w.made.files;
    const cost = await w.get(`/assets/${file}/costs`);
    expect(cost.total.known_usd).toBe(0.25);
    expect(await w.mcp("multix_library_costs", { action: "file", id: file })).toEqual(cost);
    expect(await w.cli("costs", `multix://media/${file}@1`)).toEqual(cost);
    expect(await w.cli("costs", "--by", "colour")).toBe("bad_request");
    expect(await w.cli("costs", file as string, "--by", "model")).toBe("INVALID_INPUT");
  });

  it("manage alerts and the price of storage", async () => {
    const w = await setup();
    const alert = await w.cli(
      "alerts",
      "create",
      "Spending",
      "--metric",
      "spend_usd",
      "--threshold",
      "0.4",
    );
    expect(alert).toMatchObject({ metric: "spend_usd", threshold: 0.4, days: 30 });
    const changed = await w.mcp("multix_library_organize", {
      action: "set_cost_alert",
      alert_id: alert.id,
      threshold: 0.6,
    });
    expect(changed).toMatchObject({ id: alert.id, name: "Spending", threshold: 0.6 });
    const listed = await w.cli("alerts");
    // One run has an unknown cost, so nobody can say that this is all right.
    expect(listed.alerts).toMatchObject([{ state: "not_known", value: 0.5 }]);
    expect(await w.mcp("multix_library_costs", { action: "alerts" })).toEqual(listed);
    expect(await w.cli("storage-rate", "0.02")).toMatchObject({ source: "set" });
    expect(
      await w.mcp("multix_library_organize", {
        action: "set_storage_rate",
        usd_per_gb_month: null,
      }),
    ).toMatchObject({ source: "list_price", usd_per_gb_month: 0.0185 });
    expect(await w.cli("storage-rate", "cheap")).toBe("INVALID_INPUT");
    expect(
      await w.mcp("multix_library_organize", { action: "delete_cost_alert", alert_id: alert.id }),
    ).toMatchObject({ deleted: true });
    expect(await w.cli("alerts", "delete", alert.id)).toBe("alert_not_found");
    expect((await w.cli("unused")).not_known).toMatchObject({ too_new: 3 });
  });

  it("print an unknown cost as unknown", async () => {
    const w = await setup();
    const text = await w.cliText("costs");
    expect(text).toContain("$0.50 + 1 run(s) of unknown cost");
    expect(text).toMatch(/^ {2}Web {2}\$0\.50$/m);
    expect(await w.cliText("costs", w.unknown.files[0] as string)).toContain(
      "not known (1 run(s))",
    );
    expect(await w.cliText("unused")).toContain("3 file(s) not counted");
  });
});

describe("dashboard", () => {
  it("shows costs, and changes alerts and the price without script", async () => {
    const w = await setup();
    const page = async (query = "") =>
      (await w.a.browser.request(`/dashboard/library/costs${query}`)).text();
    const first = await page("?by=asset");
    expect(first).toContain("b &#38; c.png");
    expect(first).toContain('<span class="unknown">Not known</span>');
    expect(first).toContain('$0.5000 <small class="unknown">+ 1 unknown</small>');
    expect(first).not.toContain("<script");
    expect(await page("?from=2026-13-99")).toContain('class="notice warn"');

    const csrf = hiddenField(first, "csrf");
    const post = (path: string, ...fields: [string, string][]) =>
      w.a.browser.post(`/dashboard/library/costs/${path}`, [["csrf", csrf], ...fields]);
    const create = (metric: string, threshold: string) =>
      post(
        "alerts",
        ["intent", "create"],
        ["name", "Space <1>"],
        ["metric", metric],
        ["threshold", threshold],
        ["days", "30"],
        ["project_id", ""],
      );
    expect((await create("storage_bytes", "2")).status).toBe(303);
    const { alerts } = await w.get("/cost-alerts");
    expect(alerts).toMatchObject([{ threshold: 2e9, state: "ok" }]);
    expect(await page("?notice=cost-alert-saved")).toContain("Space &#60;1&#62;");
    const refused = await create("mood", "2");
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("What your files cost");
    await post("alerts", ["intent", "delete"], ["id", alerts[0].id]);
    expect((await w.get("/cost-alerts")).alerts).toEqual([]);

    expect((await post("rate", ["usd_per_gb_month", "0.03"])).status).toBe(303);
    expect(await page()).toContain("as you entered it");
    await post("rate", ["usd_per_gb_month", ""]);
    expect(await page()).toContain("the list price of");

    const history = await w.a.browser.request(`/dashboard/library/${w.made.files[0]}/history`);
    expect(await history.text()).toContain("<dt>To make it</dt><dd>$0.2500</dd>");
    const library = await (await w.a.browser.request("/dashboard/library")).text();
    expect(library).toContain('href="/dashboard/library/costs"');
  });
});
