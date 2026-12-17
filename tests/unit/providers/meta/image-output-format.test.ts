import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildCostReceipt } from "../../../../src/budget/cost-receipt.js";
import { metaFormatFromPath, saveMetaImages } from "../../../../src/providers/meta/commands/env.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);

describe("Meta image output format", () => {
  it("maps the --output extension to a Meta output_format", () => {
    expect(metaFormatFromPath("a/b.PNG")).toBe("png");
    expect(metaFormatFromPath("x.jpg")).toBe("jpeg");
    expect(metaFormatFromPath("x.jpeg")).toBe("jpeg");
    expect(metaFormatFromPath("x.webp")).toBe("webp");
    expect(metaFormatFromPath("x.gif")).toBeUndefined();
    expect(metaFormatFromPath(undefined)).toBeUndefined();
  });

  it("keeps --output when the bytes match and fixes the extension when they do not", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meta-img-"));
    const ok = saveMetaImages(
      { data: [{ b64_json: PNG.toString("base64") }], output_format: "png" },
      "image",
      path.join(dir, "a.png"),
    );
    expect(ok).toEqual([path.join(dir, "a.png")]);
    // Response says nothing about format, bytes are WebP: name follows the bytes.
    const fixed = saveMetaImages(
      { data: [{ b64_json: WEBP.toString("base64") }] },
      "image",
      path.join(dir, "b.png"),
    );
    expect(fixed).toEqual([path.join(dir, "b.webp")]);
    expect(fs.existsSync(path.join(dir, "b.png"))).toBe(false);
  });

  it("does not label Muse Image tokens as audio tokens", () => {
    const r = buildCostReceipt({
      operation_id: "op",
      outcome: "ok",
      provider: "meta",
      model: "muse-image-2.0",
      calls: [{ method: "POST", status: 200 }],
      usage: { tokens: { input: 2494, output: 5148, total: 7642 } },
    });
    expect(r.measured?.output_audio_tokens).toBeUndefined();
    expect(r.measured?.input_text_tokens).toBeUndefined();
  });
});
