import { describe, expect, it } from "vitest";
import { version } from "../../package.json";
import { fullEnv, rpc } from "./helpers.js";

describe("MCP protocol", () => {
  it("initializes over Streamable HTTP", async () => {
    const body = await rpc(fullEnv(), "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(body.result.serverInfo.name).toBe("multix");
    expect(body.result.serverInfo.version).toBe(version);
    expect(body.result.capabilities.tools).toBeDefined();
  });

  it("offers only the read-only tools when the job bindings are absent", async () => {
    const body = await rpc(fullEnv(), "tools/list");
    const names = body.result.tools.map((t: { name: string }) => t.name);
    expect(names.sort()).toEqual([
      "multix_catalog",
      "multix_model_catalog",
      "multix_route",
      "multix_skills",
    ]);
  });

  it("reports an unknown tool as an error", async () => {
    const body = await rpc(fullEnv(), "tools/call", { name: "multix_nope", arguments: {} });
    expect(body.error ?? body.result?.isError).toBeTruthy();
  });
});
