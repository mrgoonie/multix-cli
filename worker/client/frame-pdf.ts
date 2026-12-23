/**
 * PDF pages as pictures with their text over them, so it can be selected and
 * read aloud. Scripts, forms and attachments of the file are left alone.
 */

import { GlobalWorkerOptions, type PDFPageProxy, TextLayer, getDocument } from "pdfjs-dist";
import type { FrameTools } from "./frame.js";
import { button, el, fill } from "./shared/dom.js";
import type { ShowMessage } from "./shared/types.js";

/** Pictures larger than this many pixels are left out instead of filling the memory. */
const MAX_PICTURE_PIXELS = 64_000_000;
const MAX_CANVAS_PIXELS = 16_000_000;
/** Width a page needs next to it, in CSS pixels. */
const MARGIN = 32;

/**
 * This page has no origin, so it cannot start a worker from an address, nor a
 * module from a blob. A classic worker from a blob may import the reader.
 */
function startWorker(url: string): Promise<Worker> {
  const start = `import(${JSON.stringify(url)}).catch(() => postMessage("failed"));`;
  const worker = new Worker(URL.createObjectURL(new Blob([start], { type: "text/javascript" })));
  return new Promise((done, refuse) => {
    // The reader says hello once it listens; anything sent earlier would be lost.
    worker.addEventListener(
      "message",
      ({ data }) => (data === "failed" ? refuse(new Error("No PDF reader")) : done(worker)),
      { once: true },
    );
    worker.addEventListener("error", () => refuse(new Error("No PDF reader")), { once: true });
  });
}

export async function show({ bytes, texts: t, name }: ShowMessage, tools: FrameTools) {
  const { urls, view } = tools;
  class Decoders {
    async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
      const url = Object.hasOwn(urls, filename) ? urls[filename] : undefined;
      if (!url) throw new Error(`No ${filename}`);
      return new Uint8Array(await (await fetch(url)).arrayBuffer());
    }
  }
  GlobalWorkerOptions.workerPort = await startWorker(urls.worker as string);
  const file = await getDocument({
    data: new Uint8Array(bytes),
    BinaryDataFactory: Decoders,
    useWorkerFetch: false,
    enableXfa: false,
    maxImageSize: MAX_PICTURE_PIXELS,
  }).promise;
  const first = await file.getPage(1);
  const natural = first.getViewport({ scale: 1 });

  const pages = el("div", { class: "pages", tabindex: "0", role: "group", "aria-label": name });
  const place = el("span", { class: "view-time", role: "status" });
  const fitting = () =>
    Math.min(
      (pages.clientWidth - MARGIN) / natural.width,
      matchMedia("(max-width:640px)").matches ? 3 : 1.6,
    );
  let zoom = 1;
  let scale = 1;
  let current = 1;

  const sheets = Array.from({ length: file.numPages }, (_, i) => {
    const label = fill(t.pageOf, { n: i + 1, m: file.numPages });
    return el("section", { class: "sheet", "aria-label": label, "data-page": i + 1 });
  });
  pages.append(...sheets);
  const go = (n: number) => {
    const sheet = sheets[Math.min(Math.max(n, 1), sheets.length) - 1];
    if (sheet) pages.scrollTop = sheet.offsetTop - 12;
  };
  const resize = (next: number) => {
    zoom = Math.min(Math.max(next, 0.5), 5);
    layout();
  };
  const bar = el(
    "div",
    { class: "row bar" },
    button(t.pageBack, () => go(current - 1), {}, "\u2039"),
    place,
    button(t.pageNext, () => go(current + 1), {}, "\u203a"),
    button(t.zoomOut, () => resize(zoom / 1.25), {}, "\u2212"),
    button(t.zoomIn, () => resize(zoom * 1.25), {}, "+"),
    button(t.fit, () => resize(1)),
  );
  view.replaceChildren(pages, bar);

  const near = new Set<HTMLElement>();
  /** What a sheet shows, so an old size is neither kept nor drawn over a new one. */
  const drawn = new Map<HTMLElement, { scale: number; stop(): void }>();

  function clear(sheet: HTMLElement): void {
    drawn.get(sheet)?.stop();
    drawn.delete(sheet);
    sheet.replaceChildren();
  }

  async function draw(sheet: HTMLElement): Promise<void> {
    if (drawn.get(sheet)?.scale === scale) return;
    drawn.get(sheet)?.stop();
    let stopped = false;
    let stopDrawing = () => {};
    const mine = {
      scale,
      stop() {
        stopped = true;
        stopDrawing();
      },
    };
    drawn.set(sheet, mine);
    const page: PDFPageProxy = await file.getPage(Number(sheet.dataset.page));
    if (stopped) return;
    const viewport = page.getViewport({ scale });
    sheet.style.width = `${viewport.width}px`;
    sheet.style.height = `${viewport.height}px`;
    const wanted = Math.min(devicePixelRatio || 1, 2);
    const pixels = viewport.width * viewport.height;
    const ratio = Math.min(wanted, Math.sqrt(MAX_CANVAS_PIXELS / pixels));
    const canvas = el("canvas", {
      width: Math.floor(viewport.width * ratio),
      height: Math.floor(viewport.height * ratio),
      "aria-hidden": "true",
    });
    const task = page.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
    stopDrawing = () => task.cancel();
    try {
      await task.promise;
    } catch {
      if (!stopped) sheet.replaceChildren(el("p", { class: "muted" }, t.pageFailed));
      return;
    }
    const words = el("div", { class: "textLayer" });
    words.style.setProperty("--total-scale-factor", String(scale));
    sheet.replaceChildren(canvas, words);
    const layer = new TextLayer({
      textContentSource: page.streamTextContent(),
      container: words,
      viewport,
    });
    stopDrawing = () => layer.cancel();
    await layer.render().catch(() => {});
  }

  function layout(): void {
    const before = scale;
    const at = pages.scrollTop / before;
    scale = Math.max(0.1, fitting()) * zoom;
    for (const sheet of sheets) {
      const known = drawn.get(sheet);
      if (known) {
        const { width, height } = sheet.getBoundingClientRect();
        sheet.style.width = `${(width / known.scale) * scale}px`;
        sheet.style.height = `${(height / known.scale) * scale}px`;
      } else {
        sheet.style.width = `${natural.width * scale}px`;
        sheet.style.height = `${natural.height * scale}px`;
      }
    }
    pages.scrollTop = at * scale;
    for (const sheet of near) void draw(sheet);
  }

  const watch = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const sheet = target as HTMLElement;
        if (isIntersecting) {
          near.add(sheet);
          void draw(sheet);
        } else {
          near.delete(sheet);
          clear(sheet);
        }
      }
    },
    { root: pages, rootMargin: "800px 0px" },
  );
  layout();
  for (const sheet of sheets) watch.observe(sheet);

  const showPlace = () => {
    const middle = pages.scrollTop + pages.clientHeight / 2;
    current = Math.max(1, sheets.filter((sheet) => sheet.offsetTop <= middle).length);
    place.textContent = fill(t.pageOf, { n: current, m: file.numPages });
  };
  pages.addEventListener("scroll", showPlace, { passive: true });
  showPlace();
  let width = pages.clientWidth;
  new ResizeObserver(() => {
    if (pages.clientWidth === width) return;
    width = pages.clientWidth;
    layout();
  }).observe(pages);
  addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "+" || event.key === "=") resize(zoom * 1.25);
    else if (event.key === "-") resize(zoom / 1.25);
    else if (event.key === "0") resize(1);
    else return;
    event.preventDefault();
  });
}
