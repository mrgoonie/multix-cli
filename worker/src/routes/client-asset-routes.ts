/**
 * GET /dashboard/library/app/<name>: the dashboard's own scripts and the
 * isolated viewer page, built into the server (scripts/build-client.mjs).
 * Public code without account data, so it needs no session. Scripts are asked
 * for with their content hash, so a browser may keep them for good.
 */

import { text } from "../http-responses.js";
import {
  CLIENT_ASSET_PATH,
  type ClientAsset,
  VIEWER_FRAME_PATH,
  clientAsset,
} from "../pages/client-assets.js";
import { viewerFrameResponse } from "../pages/viewer-frame.js";

export const isClientAsset = (pathname: string): boolean => pathname.startsWith(CLIENT_ASSET_PATH);

/** The viewers are large, so they stay unread until somebody opens such a file. */
async function contentOf(name: string, asset: ClientAsset): Promise<string | Uint8Array> {
  let { text: script, base64 } = asset;
  if (script === undefined && base64 === undefined) {
    const { default: viewers } = await import("../pages/client-viewers.json");
    ({ text: script, base64 } = (viewers as Record<string, Partial<ClientAsset>>)[name] ?? {});
  }
  if (base64 === undefined) return script ?? "";
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

export async function clientAssetResponse(url: URL, origin: string): Promise<Response> {
  if (url.pathname === VIEWER_FRAME_PATH) return viewerFrameResponse(url, origin);
  const name = url.pathname.slice(CLIENT_ASSET_PATH.length);
  const asset = clientAsset(name);
  if (!asset) return text(404, "Not Found");
  const current = url.searchParams.get("v") === asset.hash;
  return new Response((await contentOf(name, asset)) as BodyInit, {
    headers: {
      "content-type": asset.type,
      "x-content-type-options": "nosniff",
      // The viewer page has no origin of its own, so its scripts are asked for from elsewhere.
      "access-control-allow-origin": "*",
      "cache-control": current ? "public, max-age=31536000, immutable" : "no-store",
    },
  });
}
