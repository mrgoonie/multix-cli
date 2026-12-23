import { describe, expect, it } from "vitest";
import { referenceIn } from "../../src/agent/media-references.js";
import {
  aliasReference,
  handleOf,
  looksLikeReference,
  parseMediaReference,
  pinnedReference,
} from "../../src/media-library/media-reference.js";

const ID = `med_${"0f".repeat(16)}`;

describe("media references", () => {
  it("reads every form and writes them back", () => {
    expect(parseMediaReference(`multix://media/${ID}`)).toEqual({
      type: "asset",
      id: ID,
      version: null,
    });
    expect(parseMediaReference(pinnedReference(ID, 12))).toMatchObject({ id: ID, version: 12 });
    expect(parseMediaReference(aliasReference("Chiến dịch Hè", "hero"))).toEqual({
      type: "alias",
      project: "chien-dich-he",
      alias: "hero",
      version: null,
    });
    expect(parseMediaReference("@summer/Hero_Shot.v2@3")).toMatchObject({
      alias: "hero_shot.v2",
      version: 3,
    });
  });

  it("refuses anything else", () => {
    for (const value of [
      "",
      ID,
      "hero",
      "@hero",
      "@/hero",
      "@summer/",
      "@summer/a/b",
      "@summer/hero@0",
      "@summer/hero shot",
      `multix://media/${ID}@latest`,
      `multix://media/${ID}/../x`,
      `multix://other/${ID}`,
      "https://example.com/@summer/hero",
      ` multix://media/${ID}`,
    ]) {
      expect([value, parseMediaReference(value)]).toEqual([value, null]);
    }
    expect(looksLikeReference("@broken")).toBe(true);
    expect(looksLikeReference("https://example.com/a.png")).toBe(false);
  });

  it("writes names of any script as one handle", () => {
    expect(handleOf("  Đà Lạt — Summer! ")).toBe("da-lat-summer");
    expect(handleOf("製品 画像")).toBe("製品-画像");
    expect(handleOf("!!!")).toBe("");
  });

  it("finds a reference with the field or role some options put around it", () => {
    expect(referenceIn("image_url=@summer/hero")).toEqual({
      before: "image_url=",
      ref: "@summer/hero",
      after: "",
    });
    expect(referenceIn(`multix://media/${ID}@2:first_frame`)).toEqual({
      before: "",
      ref: `multix://media/${ID}@2`,
      after: ":first_frame",
    });
    for (const path of [
      "photos/a.png",
      "@assets/deep/a.png",
      "https://a.example/@b/c",
      "a=b.png",
    ]) {
      expect(referenceIn(path)).toBeUndefined();
    }
    expect(() => referenceIn("multix://media/123")).toThrow(/Not a media reference/);
  });
});
