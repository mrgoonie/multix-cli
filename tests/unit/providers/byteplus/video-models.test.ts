/**
 * Seedance model ids: the defaults and list use the ids BytePlus documents,
 * and the names older multix versions sent map to them with a warning.
 */

import { describe, expect, it } from "vitest";
import {
  BYTEPLUS_VIDEO_MODELS,
  DEFAULT_BYTEPLUS_VIDEO_MODEL,
  resolveBytePlusVideoModel,
} from "../../../../src/providers/byteplus/models.js";

describe("BytePlus Seedance model ids", () => {
  it("defaults to a documented dated id that is in the model list", () => {
    expect(DEFAULT_BYTEPLUS_VIDEO_MODEL).toBe("dreamina-seedance-2-0-260128");
    expect(BYTEPLUS_VIDEO_MODELS.map((m) => m.id)).toEqual([
      "dreamina-seedance-2-0-fast-260128",
      "dreamina-seedance-2-0-260128",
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
