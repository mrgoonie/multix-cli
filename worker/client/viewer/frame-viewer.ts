/**
 * Shows a PDF, 3D or text file in the isolated page (src/pages/viewer-frame.ts).
 * This page reads the bytes, because the frame may not, and hands them over.
 */

import { el, fill } from "../shared/dom.js";
import type { FileInfo, FrameMessage, ShowMessage, ViewerTexts } from "../shared/types.js";
import type { Shown } from "./shown.js";

/** Text is read up to here; more would only make the page slow. */
const MAX_TEXT_BYTES = 1024 * 1024;
const READY_MS = 20_000;

export class ViewError extends Error {
  constructor(readonly reason: "password" | "broken" | "gone" | "signedOut" | "offline") {
    super(reason);
  }
}

/** Why the server did not send the file. */
export async function refusal(response: Response): Promise<ViewError | null> {
  const { ok, redirected, status } = response;
  // A session that ended leads to the sign-in page instead of the file.
  if (redirected || response.type === "opaqueredirect") return new ViewError("signedOut");
  if (ok) return null;
  return new ViewError(status === 404 || status === 410 ? "gone" : "offline");
}

async function readBytes(
  file: FileInfo,
  signal: AbortSignal,
  progress: (part: number) => void,
): Promise<{ bytes: ArrayBuffer; cut: boolean }> {
  const text = file.family !== "pdf" && file.family !== "model";
  const cut = text && file.bytes > MAX_TEXT_BYTES;
  const headers = cut ? { range: `bytes=0-${MAX_TEXT_BYTES - 1}` } : undefined;
  const response = await fetch(file.src, { signal, headers }).catch(() => {
    throw new ViewError("offline");
  });
  const problem = await refusal(response);
  if (problem) throw problem;
  const total = Number(response.headers.get("content-length")) || file.bytes;
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read().catch(() => {
      throw new ViewError("offline");
    });
    if (done) break;
    chunks.push(value);
    size += value.length;
    progress(Math.min(1, size / (total || 1)));
    if (cut && size >= MAX_TEXT_BYTES) {
      void reader.cancel();
      break;
    }
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return { bytes: bytes.buffer, cut };
}

export function frameViewer(
  file: FileInfo,
  frameUrl: string,
  t: ViewerTexts,
  fail: (error: unknown) => void,
  close: () => void,
): Shown {
  const frame = el("iframe", {
    src: frameUrl,
    title: file.name,
    sandbox: "allow-scripts",
    referrerpolicy: "no-referrer",
  });
  const note = el("p", { class: "view-loading", role: "status" }, t.loading);
  const stop = new AbortController();
  const ready = new Promise<void>((done, refuse) => {
    const timer = setTimeout(() => refuse(new ViewError("offline")), READY_MS);
    addEventListener(
      "message",
      (event: MessageEvent<FrameMessage>) => {
        // The frame has no origin of its own to compare, so its window says who is talking.
        if (event.source !== frame.contentWindow) return;
        const { data } = event;
        if (data.type === "ready") {
          clearTimeout(timer);
          done();
        } else if (data.type === "shown") {
          note.remove();
          frame.focus();
        } else if (data.type === "close") close();
        else if (data.type === "failed") fail(new ViewError(data.reason));
      },
      { signal: stop.signal },
    );
  });
  const bytes = readBytes(file, stop.signal, (part) => {
    note.textContent = fill(t.loadingPart, { n: Math.round(part * 100) });
  });
  Promise.all([bytes, ready])
    .then(([content]) => {
      const { family, name } = file;
      if (!family) return;
      const message: ShowMessage = { type: "show", family, name, texts: t, ...content };
      frame.contentWindow?.postMessage(message, "*", [content.bytes]);
    })
    .catch((error) => {
      if (!stop.signal.aborted) fail(error);
    });
  return {
    stage: el("div", { class: "view-stage view-frame" }, frame, note),
    tools: [],
    dispose: () => stop.abort(),
  };
}
