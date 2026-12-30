import { describe, expect, it } from "vitest";
import { modernRpc } from "./events-helpers.js";
import { callTool, fullEnv } from "./helpers.js";

describe("built-in video QA skill over MCP", () => {
  it("discovers and reads the same instructions through the tool and resource APIs", async () => {
    const env = fullEnv();
    const uri = "skill://multix/video-qa/SKILL.md";
    const found = await callTool(env, "multix_skills", {
      action: "search",
      query: "salvage",
      task: "analysis",
    });
    expect(found.structuredContent.skills).toContainEqual(
      expect.objectContaining({ name: "video-qa", uri, visibility: "builtin" }),
    );
    const info = await callTool(env, "multix_skills", { action: "get", uri });
    const { digest } = info.structuredContent.skill.resources[0];
    const read = await callTool(env, "multix_skills", { action: "read", uri, digest });
    expect(read.isError).toBeFalsy();
    const resource = await modernRpc(env, "resources/read", { uri });
    const { text } = read.structuredContent;
    expect(resource.result.contents[0].text).toBe(text);
    const example = JSON.parse(text.split("```json")[1].split("```")[0]);
    expect(example).toMatchObject({
      op: "judge",
      video: expect.stringMatching(/^multix:\/\/media\/med_/),
      options: { adaptive: true },
      estimate: true,
    });
    for (const term of [
      "multix_video_qa",
      "multix_decide",
      "multix_job_status",
      "max_cost_usd",
      "verified",
      "sample_times_s",
      "multix.qa/v1",
    ]) {
      expect(text).toContain(term);
    }
  });
});
