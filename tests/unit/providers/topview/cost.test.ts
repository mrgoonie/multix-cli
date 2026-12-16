/**
 * `topview run` pre-flight prices from the public API Platform catalog
 * (saleUnitUsd): per-second video and per-image routes are priced from what
 * the body states or the route's documented API default; token-billed
 * Seedance routes, a missing or stale catalog and unstated settings stay
 * unknown. No network.
 */

import { describe, expect, it } from "vitest";
import { estimateCommand } from "../../../../src/budget/command-cost.js";
import {
  type TopviewPriceSnapshot,
  estimateTopviewCost,
} from "../../../../src/providers/topview/cost.js";

const AT = new Date("2026-12-16T12:00:00Z");
const offer = (
  spec: Record<string, string | number | boolean>,
  componentCode: string,
  usd: string,
) => ({
  spec,
  componentCode,
  unit: componentCode === "video_seconds" ? "second" : "image",
  unitSize: "1.000000000000",
  saleUnitUsd: usd,
});

const PRICES: TopviewPriceSnapshot = {
  url: "https://platform-backend.topview.ai/platform/v1/models",
  fetched_at: "2026-12-16T10:00:00.000Z",
  models: [
    {
      displayName: "Topview T1",
      offers: [
        offer({ resolution: "720p", referenceVideo: false }, "video_seconds", "0.173340000000"),
        offer({ resolution: "720p", referenceVideo: true }, "video_seconds", "0.103680000000"),
        offer({ resolution: "1080p", referenceVideo: false }, "video_seconds", "0.426465000000"),
      ],
    },
    {
      displayName: "MiniMax H3",
      offers: [
        offer({ resolution: "768P", freeReferenceImages: 5 }, "reference_images", "0.011940298508"),
        offer({ resolution: "768P", freeReferenceImages: 5 }, "video_seconds", "0.029850746269"),
      ],
    },
    {
      displayName: "GPT Image 2",
      offers: [
        offer(
          { mode: "textToImage", quality: "high", resolution: "4k" },
          "generated_images",
          "2.7008",
        ),
        offer(
          { mode: "imageToImage", quality: "low", resolution: "1k" },
          "generated_images",
          "0.0048",
        ),
      ],
    },
    {
      displayName: "Wan 3.0",
      offers: [offer({ resolution: "720P" }, "video_seconds", "0.048529411765")],
    },
    {
      displayName: "Seedance 2.0",
      offers: [offer({ resolution: "720p" }, "completion_tokens", "5.95")],
    },
  ],
};

const est = (
  route: string,
  body: Record<string, unknown>,
  prices: TopviewPriceSnapshot | null = PRICES,
) => estimateTopviewCost({ route, body, ...(prices ? { prices } : {}), at: AT });

describe("topview run pre-flight price", () => {
  it("prices a per-second video route from the body, else the API defaults", () => {
    const e = est("topview/topview-t1/text-to-video", {
      content: [],
      resolution: "1080p",
      duration: 10,
    });
    expect(e).toMatchObject({ status: "estimated", upper_bound: "estimated", high_usd: 4.26465 });
    expect(e.rate?.source).toBe(PRICES.url);
    // T1's API defaults: 720p, 5 s.
    expect(est("topview/topview-t1/text-to-video", { content: [] }).high_usd).toBe(0.8667);
  });

  it("stays unknown with a reference video, whose input seconds are billed too", () => {
    const ref = est("topview/topview-t1/omni-reference-to-video", {
      content: [{ type: "video_url", video_url: { url: "https://x/v.mp4" } }],
      duration: 5,
    });
    expect(ref).toMatchObject({ status: "unknown", reason: "missing_input", high_usd: null });
    const wan = est("alibaba/wan-3.0/reference-to-video", {
      input: { media: [{ type: "reference_video", url: "https://x/v.mp4" }] },
      parameters: { resolution: "720P", duration: 5 },
    });
    expect(wan).toMatchObject({ status: "unknown", high_usd: null });
    // Without one, the same Wan body is priced.
    expect(
      est("alibaba/wan-3.0/reference-to-video", {
        input: { media: [] },
        parameters: { resolution: "720P", duration: 5 },
      }).high_usd,
    ).toBe(0.242647);
  });

  it("adds reference images beyond the included ones to the high end", () => {
    const images = Array.from({ length: 7 }, () => ({
      type: "image_url",
      image_url: { url: "u" },
    }));
    const e = est("minimax/minimax-h3/image-to-video", { content: images, duration: 10 });
    expect(e).toMatchObject({ low_usd: 0.298507, high_usd: 0.322388 });
  });

  it("prices GPT Image 2 per image; auto quality uses the high tier, pixel sizes the 4k tier", () => {
    const e = est("openai/gpt-image-2/text-to-image", {
      prompt: "x",
      size: "1024x1024",
      quality: "auto",
      n: 2,
    });
    expect(e).toMatchObject({ status: "estimated", high_usd: 5.4016 });
    // `size` is an alias of `aspect_ratio`: WxH there also takes the 4k tier.
    expect(
      est("openai/gpt-image-2/text-to-image", {
        prompt: "x",
        aspect_ratio: "3840x2160",
        resolution: "1k",
        quality: "high",
      }).high_usd,
    ).toBe(2.7008);
    expect(
      est("openai/gpt-image-2/edit", { prompt: "x", resolution: "1k", quality: "low" }).high_usd,
    ).toBe(0.0048);
    expect(est("openai/gpt-image-2/text-to-image", { prompt: "x" }).reason).toBe("missing_input");
  });

  it("stays unknown when the price cannot be read up front", () => {
    expect(est("bytedance/seedance-2.0/text-to-video", { content: [] }).reason).toBe("no_price");
    expect(est("alibaba/wan-3.0/text-to-video", { input: { prompt: "x" } }).reason).toBe(
      "missing_input",
    );
    expect(est("topview/topview-t1/text-to-video", { content: [], duration: -1 }).reason).toBe(
      "missing_input",
    );
    expect(est("topview/topview-t1/text-to-video", { content: [] }, null).reason).toBe("no_price");
    const old = { ...PRICES, fetched_at: "2026-12-14T00:00:00.000Z" };
    expect(est("topview/topview-t1/text-to-video", { content: [] }, old).reason).toBe("stale");
    expect(est("nope/route", {}).reason).toBe("missing_input");
  });

  it("estimateCommand reads the route, inline --input and the cached catalog", () => {
    const e = estimateCommand(
      "topview run",
      { input: '{"content":[],"duration":4}' },
      { topviewRoute: "topview/topview-t1/text-to-video", topviewPrices: PRICES, at: AT },
    );
    expect(e).toMatchObject({ status: "estimated", provider: "topview", high_usd: 0.69336 });
  });
});
