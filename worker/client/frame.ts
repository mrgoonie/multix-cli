/**
 * Runs in the isolated page (src/pages/viewer-frame.ts): gets one file from
 * the library page and shows it. The PDF and 3D viewers are loaded only when
 * a file needs them.
 */

import { showText } from "./frame/show-text.js";
import type { FrameMessage, ShowMessage } from "./shared/types.js";

export interface FrameTools {
  view: HTMLElement;
  /** Addresses of what is loaded on demand. */
  urls: Record<string, string>;
}

const view = document.getElementById("view") as HTMLElement;
const tools: FrameTools = { view, urls: JSON.parse(view.dataset.urls ?? "{}") };
// This page has no origin to name; nothing in these messages is private.
const tell = (message: FrameMessage) => parent.postMessage(message, "*");

async function show(message: ShowMessage): Promise<void> {
  const { family } = message;
  if (family === "pdf" || family === "model") {
    const viewer = (await import(tools.urls[family] as string)) as {
      show(message: ShowMessage, tools: FrameTools): Promise<void>;
    };
    await viewer.show(message, tools);
  } else {
    showText(message, view);
  }
}

let started = false;
addEventListener("message", async (event: MessageEvent<ShowMessage>) => {
  if (event.source !== parent || event.data?.type !== "show" || started) return;
  started = true;
  try {
    await show(event.data);
    tell({ type: "shown" });
  } catch (error) {
    const password = error instanceof Error && error.name === "PasswordException";
    tell({ type: "failed", reason: password ? "password" : "broken" });
  }
});
// The library page gives this one the keyboard; it goes to what can be scrolled or turned.
addEventListener("focus", () => {
  if (document.activeElement === document.body) {
    view.querySelector<HTMLElement>("[tabindex='0']")?.focus();
  }
});
// Esc has to work while this page has the keyboard.
addEventListener("keydown", (event) => {
  if (event.key === "Escape") tell({ type: "close" });
});
tell({ type: "ready" });
