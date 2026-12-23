/** What the server's markup hands the scripts (src/pages/library-items.ts), and what the scripts tell each other. */

import type { PreviewFamily } from "../../src/library/preview-types.js";
import type { ViewerMessages } from "../../src/pages/i18n-viewer-en.js";

/** A file as an item or the details describe it. */
export interface FileInfo {
  name: string;
  /** Why the file cannot be opened at all, in words; null when it can. */
  problem: string | null;
  /** Null: this file can only be downloaded. */
  family: PreviewFamily | null;
  /** Same-origin address of its bytes. */
  src: string;
  bytes: number;
  /** Type and size in words. */
  info: string;
  /** Address that downloads it. */
  open: string | null;
}

export type ViewerTexts = ViewerMessages;

/** The page → the frame, once the frame is ready. */
export interface ShowMessage {
  type: "show";
  family: PreviewFamily;
  name: string;
  bytes: ArrayBuffer;
  /** Only the beginning of the file is in `bytes`. */
  cut: boolean;
  texts: ViewerTexts;
}

/** The frame → the page. */
export type FrameMessage =
  | { type: "ready" }
  | { type: "shown" }
  | { type: "close" }
  | { type: "failed"; reason: "password" | "broken" };
