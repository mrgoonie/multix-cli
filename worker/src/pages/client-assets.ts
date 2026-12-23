/** Addresses of the dashboard's own scripts, which scripts/build-client.mjs bundles. */

import ASSETS from "./client-assets.json";
import { LIBRARY_PATH } from "./library-query.js";

/** Scripts are served from here (routes/client-asset-routes.ts); no page's CSP allows another place. */
export const CLIENT_ASSET_PATH = `${LIBRARY_PATH}/app/`;
/** The isolated page that shows PDF, 3D and text files (pages/viewer-frame.ts). */
export const VIEWER_FRAME_PATH = `${CLIENT_ASSET_PATH}frame`;

export interface ClientAsset {
  hash: string;
  type: string;
  text?: string;
  base64?: string;
}
const assets = ASSETS as Record<string, ClientAsset>;

export const clientAsset = (name: string): ClientAsset | undefined =>
  Object.hasOwn(assets, name) ? assets[name] : undefined;

/** With the hash of the content, so a browser may keep it for good. */
export function clientAssetUrl(name: string): string {
  const asset = clientAsset(name);
  if (!asset) throw new Error(`No client asset ${name}`);
  return `${CLIENT_ASSET_PATH}${name}?v=${asset.hash}`;
}
