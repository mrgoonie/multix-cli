/**
 * The full-screen viewer, loaded when somebody opens the first file. One file
 * fills the screen, or two pictures side by side. Whatever goes wrong, the
 * name, type and size stay, with a way to try again and to download the file.
 */

import { button, el, fill } from "./shared/dom.js";
import type { FileInfo, ViewerTexts } from "./shared/types.js";
import { audioPlayer } from "./viewer/audio-player.js";
import { ViewError, frameViewer, refusal } from "./viewer/frame-viewer.js";
import { controlPictures } from "./viewer/image-view.js";
import type { Shown } from "./viewer/shown.js";
import { videoPlayer } from "./viewer/video-player.js";

export interface ViewerOptions {
  texts: ViewerTexts;
  /** Address of the isolated page for PDF, 3D and text files. */
  frameUrl: string;
}

function pictures(files: FileInfo[], t: ViewerTexts, fail: () => void): Shown {
  const stages = files.map((file) => {
    const image = el("img", { alt: file.name, draggable: "false", decoding: "async" });
    image.addEventListener("error", fail);
    image.src = file.src;
    const label = files.length > 1 ? `${file.name}. ${t.pictureKeys}` : t.pictureKeys;
    const stage = el(
      "div",
      { class: "view-picture", tabindex: "0", role: "group", "aria-label": label },
      image,
    );
    return { stage, image };
  });
  const percent = el("span", { class: "view-time", role: "status" });
  const { controls, dispose } = controlPictures(stages, (zoom) => {
    percent.textContent = `${zoom}%`;
  });
  const [first] = stages;
  return {
    stage: el(
      "div",
      { class: `view-stage view-pictures${files.length > 1 ? " two" : ""}` },
      ...stages.map(({ stage }, i) =>
        files.length > 1
          ? el("figure", {}, stage, el("figcaption", {}, files[i]?.name ?? ""))
          : stage,
      ),
    ),
    tools: [
      el(
        "div",
        { class: "row" },
        button(t.zoomOut, controls.zoomOut, {}, "\u2212"),
        percent,
        button(t.zoomIn, controls.zoomIn, {}, "+"),
        button(t.fit, controls.fit),
        button(t.actual, controls.actual),
      ),
      el("p", { class: "muted view-hint" }, files.length > 1 ? t.compareHelp : t.pictureKeys),
    ],
    focus: first?.stage,
    dispose() {
      dispose();
      for (const { image } of stages) image.removeEventListener("error", fail);
    },
  };
}

/** Ask for the first byte, to tell a file that is gone from one the browser cannot show. */
async function whyNot(file: FileInfo): Promise<unknown> {
  try {
    const response = await fetch(file.src, {
      headers: { range: "bytes=0-0" },
      cache: "no-store",
    });
    void response.body?.cancel();
    return (await refusal(response)) ?? new ViewError("broken");
  } catch {
    return new ViewError("offline");
  }
}

export function openViewer(files: FileInfo[], { texts: t, frameUrl }: ViewerOptions): void {
  const [file] = files;
  if (!file) return;
  const compare = files.length > 1;
  const title = compare ? t.compare : file.name;
  const body = el("div", { class: "view-body" });
  const tools = el("div", { class: "view-tools" });
  const close = () => dialog.close();
  const dialog = el(
    "dialog",
    { class: "view", "aria-labelledby": "view-title" },
    el(
      "header",
      { class: "view-head" },
      el(
        "div",
        {},
        el("h2", { id: "view-title" }, title),
        compare ? null : el("p", { class: "muted" }, file.info),
      ),
      el(
        "div",
        { class: "row" },
        compare ? null : download(file, t),
        button(t.close, close, { class: "btn small" }),
      ),
    ),
    body,
    tools,
  );
  let shown: Shown | null = null;

  function problem(message: string, again: boolean): void {
    shown?.dispose();
    shown = null;
    tools.replaceChildren();
    const retry = again ? button(t.again, show) : null;
    const box = el(
      "div",
      { class: "view-problem", role: "alert" },
      el("p", {}, message),
      ...(compare ? files : [file as FileInfo]).map((one) =>
        el("p", { class: "muted" }, compare ? `${one.name} · ${one.info}` : one.info),
      ),
      el("div", { class: "row" }, retry, compare ? null : download(file as FileInfo, t)),
    );
    body.replaceChildren(box);
    (box.querySelector<HTMLElement>("button,a") ?? dialog).focus();
  }

  function failed(error: unknown): void {
    const reason = error instanceof ViewError ? error.reason : "broken";
    problem(t.problems[reason], reason !== "password" && reason !== "gone");
  }
  const mediaFailed = () => {
    const from = shown;
    void Promise.all(files.map(whyNot)).then((reasons) => {
      if (shown !== from) return;
      failed(reasons.find((r) => r instanceof ViewError && r.reason !== "broken") ?? reasons[0]);
    });
  };

  function show(): void {
    if (!file) return;
    shown?.dispose();
    const { family } = file;
    if (file.problem) {
      problem(file.problem, false);
      return;
    }
    if (!family) {
      problem(t.unsupported, false);
      return;
    }
    if (family === "image") shown = pictures(files, t, mediaFailed);
    else if (family === "video") shown = videoPlayer(file, t, mediaFailed);
    else if (family === "audio") shown = audioPlayer(file, t, mediaFailed);
    else shown = frameViewer(file, frameUrl, t, failed, close);
    body.replaceChildren(shown.stage);
    tools.replaceChildren(...shown.tools);
    shown.focus?.focus();
  }

  dialog.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
    if (shown?.onKey?.(event)) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    shown?.dispose();
    dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
  show();
}

const download = (file: FileInfo, t: ViewerTexts) =>
  file.open === null
    ? null
    : el(
        "a",
        {
          class: "btn secondary small",
          href: file.open,
          target: "_blank",
          rel: "noopener",
          "aria-label": fill(t.downloadName, { name: file.name }),
        },
        t.download,
      );
