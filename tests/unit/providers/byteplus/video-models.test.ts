/**
 * Seedance model ids: the defaults and list use the ids BytePlus documents,
 * and the names older multix versions sent map to them with a warning.
 */

import { describe, expect, it } from "vitest";
import {
  BYTEPLUS_VIDEO_MODELS,
  DEFAULT_BYTEPLUS_VIDEO_MODEL,
  bytePlusVideoSettings,
  resolveBytePlusVideoModel,
} from "../../../../src/providers/byteplus/models.js";

describe("BytePlus Seedance model ids", () => {
  it("defaults to a documented dated id that is in the model list", () => {
    expect(DEFAULT_BYTEPLUS_VIDEO_MODEL).toBe("dreamina-seedance-2-0-260128");
    expect(BYTEPLUS_VIDEO_MODELS.map((m) => m.id)).toEqual([
      "dreamina-seedance-2-0-fast-260128",
      "dreamina-seedance-2-0-260128",
      "dreamina-seedance-2-0-mini-260615",
      "dreamina-seedance-2-5-260628",
      "dreamina-seedance-2-5-flash-261115",
      "dreamina-seedance-2-6-261215",
      "dreamina-seedance-2-6-flash-261215",
    ]);
  });

  it.each([
    ["seedance-2.0", "dreamina-seedance-2-0-260128"],
    ["seedance-2.0-fast", "dreamina-seedance-2-0-fast-260128"],
    ["seedance-2.0-pro", "dreamina-seedance-2-0-260128"],
    [" seedance-2.0 ", "dreamina-seedance-2-0-260128"],
  ])("maps the legacy name %j to %s with a deprecation warning", (legacy, documented) => {
    const r = resolveBytePlusVideoModel(legacy);
    expect(r.model).toBe(documented);
    expect(r.deprecation).toContain(legacy.trim());
    expect(r.deprecation).toContain(documented);
  });

  it("passes documented and unknown ids through unchanged, without a warning", () => {
    for (const id of [
      "dreamina-seedance-2-0-260128",
      "dreamina-seedance-2-0-mini-260615",
      "ep-123",
    ]) {
      expect(resolveBytePlusVideoModel(id)).toEqual({ model: id });
    }
  });
});

describe("bytePlusVideoSettings", () => {
  it.each([
    ["dreamina-seedance-2-0-260128", "1080p"],
    ["dreamina-seedance-2-0-mini-260615", "720p"],
    ["dreamina-seedance-2-5-flash-261115", "720p"],
    ["dreamina-seedance-2-6-261215", "1080p"],
    ["ep-123", "1080p"],
  ])("defaults %s to %s, 8 s, 16:9", (model, resolution) => {
    expect(bytePlusVideoSettings(model, {})).toEqual({
      resolution,
      duration: 8,
      aspectRatio: "16:9",
    });
  });

  it("accepts every listed resolution and both ends of the duration range", () => {
    for (const m of BYTEPLUS_VIDEO_MODELS) {
      for (const resolution of m.resolutions) {
        for (const duration of [m.minSeconds, m.maxSeconds, -1]) {
          expect(
            bytePlusVideoSettings(m.id, {
              resolution: resolution.toUpperCase(),
              duration: String(duration),
            }),
          ).toMatchObject({ resolution, duration });
        }
      }
    }
  });

  it.each([
    ["dreamina-seedance-2-0-mini-260615", { resolution: "1080p" }, /use 480p, 720p$/],
    ["dreamina-seedance-2-6-261215", { resolution: "480p" }, /use 720p, 1080p, 4k$/],
    ["dreamina-seedance-2-6-flash-261215", { resolution: "4k" }, /use 480p, 720p, 1080p$/],
    ["dreamina-seedance-2-0-260128", { duration: "16" }, /--duration 4-15/],
    ["dreamina-seedance-2-5-260628", { duration: "31" }, /--duration 4-30/],
    ["dreamina-seedance-2-5-260628", { duration: "5.5" }, /whole seconds/],
    ["dreamina-seedance-2-5-260628", { duration: "abc" }, /got abc/],
  ])("%s refuses %j", (model, given, message) => {
    expect(() => bytePlusVideoSettings(model, given)).toThrow(message);
  });

  it("keeps the first frame's ratio on 2.5 and 2.6 only", () => {
    const frames = (model: string, aspectRatio?: string) =>
      bytePlusVideoSettings(model, { aspectRatio }, true).aspectRatio;
    expect(frames("dreamina-seedance-2-0-260128")).toBe("16:9");
    expect(frames("dreamina-seedance-2-5-260628")).toBe("adaptive");
    expect(frames("dreamina-seedance-2-6-flash-261215", "adaptive")).toBe("adaptive");
    expect(() => frames("dreamina-seedance-2-6-261215", "9:16")).toThrow(/first frame's aspect/);
  });

  it("passes an unlisted id through unchecked", () => {
    expect(
      bytePlusVideoSettings(
        "ep-123",
        { resolution: "2K", duration: "40", aspectRatio: "2:1" },
        true,
      ),
    ).toEqual({ resolution: "2K", duration: 40, aspectRatio: "2:1" });
  });
});
