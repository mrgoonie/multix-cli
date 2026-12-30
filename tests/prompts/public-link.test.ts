import { describe, expect, it } from "vitest";
import { parseExamples, parseSource } from "../../src/prompts/normalize.js";
import { withoutCredentials } from "../../src/prompts/public-link.js";

describe("stored links", () => {
  it("drop signed queries and credentials", () => {
    expect(withoutCredentials("https://cdn.example.com/a.png?X-Amz-Signature=s")).toBe(
      "https://cdn.example.com/a.png",
    );
    expect(withoutCredentials("https://u:p@example.com/a")).toBe("https://example.com/a");
    expect(parseSource({ type: "url", url: "https://v.example.com/a.mp4?oh=1&oe=2" }).url).toBe(
      "https://v.example.com/a.mp4",
    );
    expect(parseExamples(["https://example.com/a.png?token=t"])).toEqual([
      "https://example.com/a.png",
    ]);
  });

  it("keep ordinary links as they are", () => {
    const url = "https://www.youtube.com/watch?v=abc123";
    expect(withoutCredentials(url)).toBe(url);
  });
});
