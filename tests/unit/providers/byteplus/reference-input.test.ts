/**
 * Tests for parseRefSpec — path:role syntax with Windows path / colon escape edge cases.
 */

import { describe, expect, it } from "vitest";
import type { Logger } from "../../../../src/core/logger.js";
import {
  DEFAULT_BYTEPLUS_REF_LIMITS,
  findBytePlusVideoModel,
} from "../../../../src/providers/byteplus/models.js";
import {
  parseRefSpec,
  resolveRefSpec,
  validateRefCounts,
} from "../../../../src/providers/byteplus/reference-input.js";
import type { ResolvedRef } from "../../../../src/providers/byteplus/types.js";

describe("parseRefSpec", () => {
  it("parses path:role", () => {
    expect(parseRefSpec("./photo.jpg:subject")).toEqual({
      path: "./photo.jpg",
      role: "subject",
    });
  });

  it("returns path with no role when no colon", () => {
    expect(parseRefSpec("./photo.jpg")).toEqual({ path: "./photo.jpg" });
  });

  it("treats Windows drive prefix as path, not role", () => {
    expect(parseRefSpec("C:\\Users\\me\\photo.jpg")).toEqual({
      path: "C:\\Users\\me\\photo.jpg",
    });
  });

  it("honors backslash-colon escape", () => {
    expect(parseRefSpec("path\\:with\\:colons:role")).toEqual({
      path: "path:with:colons",
      role: "role",
    });
  });

  it("parses URL with role", () => {
    expect(parseRefSpec("https\\://example.com/x.jpg:style")).toEqual({
      path: "https://example.com/x.jpg",
      role: "style",
    });
  });

  it.each([
    ["https://example.com/x.jpg", undefined],
    ["http://example.com:8443/x.jpg", undefined],
    ["https://example.com:8443", undefined],
    ["https://example.com/x.jpg?at=12:30&sig=ab:cd", undefined],
    ["https://example.com/v1/files/x:download", undefined],
    ["https://example.com:8443/x.jpg", "subject"],
    ["https://example.com/x", "reference_image"],
    ["https://example.com/x.jpg?sig=ab", "first_frame"],
  ])("reads the URL %s as typed, with the role %s", (url, role) => {
    const spec = role ? `${url}:${role}` : url;
    expect(parseRefSpec(spec)).toEqual(role ? { path: url, role } : { path: url });
  });

  it("still takes an escaped colon in a URL", () => {
    expect(parseRefSpec("https://example.com/a\\:b.jpg\\:c")).toEqual({
      path: "https://example.com/a:b.jpg:c",
    });
  });
});

describe("resolveRefSpec", () => {
  it("sends an unescaped URL without a role warning", async () => {
    const warnings: string[] = [];
    const logger = { warn: (m: string) => warnings.push(m) } as unknown as Logger;
    const url = "https://example.com/a.mp4";
    expect(await resolveRefSpec("video", url, logger)).toEqual({
      kind: "video",
      url,
      role: "reference_video",
    });
    expect(warnings).toEqual([]);
  });
});

describe("validateRefCounts", () => {
  function refs(image: number, video: number, audio: number): ResolvedRef[] {
    const out: ResolvedRef[] = [];
    for (let i = 0; i < image; i++) out.push({ kind: "image", url: "x" });
    for (let i = 0; i < video; i++) out.push({ kind: "video", url: "x" });
    for (let i = 0; i < audio; i++) out.push({ kind: "audio", url: "x" });
    return out;
  }

  it("accepts within limits", () => {
    expect(() => validateRefCounts(refs(DEFAULT_BYTEPLUS_REF_LIMITS.image, 0, 0))).not.toThrow();
    expect(() => validateRefCounts(refs(9, 3, 3))).not.toThrow();
  });

  it("rejects when image refs exceed limit", () => {
    expect(() => validateRefCounts(refs(DEFAULT_BYTEPLUS_REF_LIMITS.image + 1, 0, 0))).toThrow(
      /image refs/,
    );
  });

  it.each([
    ["dreamina-seedance-2-0-mini-260615", 9, 3, 3],
    ["dreamina-seedance-2-5-260628", 30, 10, 10],
    ["dreamina-seedance-2-5-flash-261115", 10, 5, 5],
    ["dreamina-seedance-2-6-261215", 30, 10, 10],
    ["dreamina-seedance-2-6-flash-261215", 10, 5, 5],
  ])("%s takes %i images, %i videos and %i audio clips", (id, image, video, audio) => {
    const limits = findBytePlusVideoModel(id)?.refs;
    expect(() => validateRefCounts(refs(image, video, audio), limits)).not.toThrow();
    expect(() => validateRefCounts(refs(image + 1, 0, 0), limits)).toThrow(/image refs/);
    expect(() => validateRefCounts(refs(0, video + 1, 0), limits)).toThrow(/video refs/);
    expect(() => validateRefCounts(refs(0, 0, audio + 1), limits)).toThrow(/audio refs/);
  });
});
