/**
 * GET /dashboard/library/app/<name>: the dashboard's own scripts, bundled into
 * the server (scripts/build-client.mjs). Public code without account data, so
 * it needs no session; the page asks for it with its content hash, so a
 * browser may keep it for good.
 */

import { text } from "../http-responses.js";
import CLIENT_ASSETS from "../pages/client-assets.json";
import { CLIENT_ASSET_PATH } from "../pages/library-page.js";

export const isClientAsset = (pathname: string): boolean => pathname.startsWith(CLIENT_ASSET_PATH);

export function clientAssetResponse(url: URL): Response {
  const name = url.pathname.slice(CLIENT_ASSET_PATH.length);
  const asset = Object.hasOwn(CLIENT_ASSETS, name)
    ? CLIENT_ASSETS[name as keyof typeof CLIENT_ASSETS]
    : undefined;
  if (!asset) return text(404, "Not Found");
  const current = url.searchParams.get("v") === asset.hash;
  return new Response(asset.text, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
      "cache-control": current ? "public, max-age=31536000, immutable" : "no-store",
    },
  });
}
