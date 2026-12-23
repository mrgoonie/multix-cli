/**
 * The third-party price feed's two files as fixtures, served by an in-memory
 * fetch with ETags. Any other request throws, so a test cannot start a job.
 */

import type { FetchFn } from "../../src/capabilities/model-discovery.js";

type Row = Record<string, unknown>;

/** A video price row in the feed's own shape. */
export function videoRow(extra: Row = {}): Row {
  return {
    family: "Clip",
    model: "Clip 2.0",
    slug: "clip-2-0",
    variant: null,
    provider: "fal",
    official: false,
    mode: "generate",
    res: "1080p",
    audio: true,
    usdPerSec: 0.1,
    listed: "0.1 USD per second",
    source: "https://fal.ai/models/acme/clip-2/text-to-video",
    checked: "2026-12-14",
    verified: true,
    gone: false,
    promo: false,
    promoUntil: null,
    changed: null,
    was: null,
    ...extra,
  };
}

/** An image price row in the feed's own shape. */
export function imageRow(extra: Row = {}): Row {
  return {
    family: "Paint",
    model: "Paint 1",
    slug: "paint-1",
    variant: null,
    provider: "Replicate",
    official: false,
    mode: "generate",
    res: null,
    quality: null,
    usdPerImage: 0.03,
    listed: "0.03 USD per image",
    from: false,
    source: "https://replicate.com/acme/paint-1",
    checked: "2026-12-14",
    verified: true,
    gone: false,
    promo: false,
    ...extra,
  };
}

/** One model at three providers for one exact configuration, and rows that look alike but are not. */
export function feedRows(): { video: Row[]; image: Row[] } {
  return {
    video: [
      videoRow(),
      videoRow({
        provider: "Atlas Cloud",
        usdPerSec: 0.08,
        listed: "0.08 USD per second",
        source: "https://www.atlascloud.ai/models/acme/clip-2/text-to-video",
      }),
      videoRow({
        provider: "WaveSpeed",
        usdPerSec: 0.12,
        listed: "0.12 USD per second",
        source: "https://wavespeed.ai/models/acme/clip-2/text-to-video",
      }),
      videoRow({
        provider: "Replicate",
        audio: false,
        usdPerSec: 0.05,
        listed: "0.05 USD per second",
        source: "https://replicate.com/acme/clip-2",
      }),
      videoRow({
        provider: "Runware",
        variant: "Fast",
        usdPerSec: 0.04,
        listed: "0.04 USD per second",
        source: "https://runware.ai/models/clip-2-fast",
      }),
      videoRow({
        provider: "Token Shop",
        usdPerSec: 0.03,
        listed: "7 USD per 1M tokens",
        source: "https://tokens.example.com/pricing",
      }),
      videoRow({
        provider: "Clip China",
        usdPerSec: 0.02,
        listed: "0.14 CNY per second",
        source: "https://clip.example.cn/pricing",
      }),
      videoRow({
        provider: "Silent Shop",
        audio: null,
        usdPerSec: 0.01,
        listed: "0.01 USD per second",
        source: "https://silent.example.com/pricing",
      }),
      // Editing a video, at the same resolution and audio as the prices for generating one.
      videoRow({
        provider: "Edit Shop",
        mode: "video input",
        usdPerSec: 0.02,
        listed: "0.02 USD per second",
        source: "https://edit.example.com/pricing",
      }),
    ],
    image: [imageRow()],
  };
}

export interface FeedFetch {
  fetch: FetchFn;
  data: ReturnType<typeof feedRows>;
  calls: { url: string; etag?: string }[];
  /** Answer instead of the feed, for the failure cases. */
  intercept?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;
}

export const FEED_HOST = "https://raw.githubusercontent.com/jutsuhq/";

/** An `intercept` for a host that accepts the connection and never answers; it ends when the caller gives up. */
export const neverAnswers = (_url: string, init?: RequestInit): Promise<Response> =>
  new Promise((_resolve, reject) => {
    const signal = init?.signal;
    signal?.addEventListener("abort", () => reject(signal.reason));
  });

export function feedFetch(data = feedRows()): FeedFetch {
  const self: FeedFetch = {
    data,
    calls: [],
    fetch: async (input, init) => {
      const url = String(input);
      if (!url.startsWith(FEED_HOST) || (init?.method ?? "GET") !== "GET") {
        throw new Error(`unexpected request: ${init?.method ?? "GET"} ${url}`);
      }
      const etag = new Headers(init?.headers).get("if-none-match") ?? undefined;
      self.calls.push({ url, ...(etag ? { etag } : {}) });
      const answer = self.intercept?.(url, init);
      if (answer) return answer;
      const rows = url.endsWith("/image-prices.json") ? self.data.image : self.data.video;
      const body = JSON.stringify({ updated: "2026-12-14", rows });
      const tag = `"${body.length}-${[...body].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0)}"`;
      if (etag === tag) return new Response(null, { status: 304, headers: { etag: tag } });
      return new Response(body, { headers: { etag: tag } });
    },
  };
  return self;
}
