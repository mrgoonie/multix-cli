/**
 * Previews on the library page: the first frame of videos on the screen,
 * videos that play under the mouse, and the full-screen viewer, whose code is
 * loaded when somebody opens the first file.
 */

import type { FileInfo, ViewerTexts } from "../shared/types.js";
import type { ViewerOptions } from "../viewer.js";

const HOVER_MS = 200;
/** Just after the start: some browsers draw no frame at 0. */
const FIRST_FRAME = 0.001;

export interface Previews {
  /** Show the file of an item, or of the details, full screen. */
  view(holder: HTMLElement): void;
  /** Tell which items are selected, for the button that compares two pictures. */
  selected(items: HTMLElement[]): void;
}

const fileOf = (holder: HTMLElement): FileInfo | null =>
  holder.dataset.file ? (JSON.parse(holder.dataset.file) as FileInfo) : null;

export function startPreviews(root: HTMLElement, failed: () => void): Previews {
  const { script, frame, texts } = JSON.parse(root.dataset.viewer ?? "{}") as {
    script: string;
    frame: string;
    texts: ViewerTexts;
  };
  const list = root.querySelector("[data-items]") as HTMLElement;
  const compare = root.querySelector<HTMLButtonElement>("[data-compare]");
  const still = matchMedia("(prefers-reduced-motion:reduce)");

  async function open(files: (FileInfo | null)[]): Promise<void> {
    const known = files.filter((file) => file !== null);
    if (known.length === 0 || document.querySelector("dialog.view")) return;
    try {
      const { openViewer } = (await import(script)) as {
        openViewer(files: FileInfo[], options: ViewerOptions): void;
      };
      openViewer(known, { texts, frameUrl: frame });
    } catch {
      failed();
    }
  }

  // ---- Videos in the list

  const saving = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
  const seen = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const thumb = target as HTMLElement;
        const video = thumb.querySelector("video");
        if (isIntersecting && !video) addVideo(thumb);
        // A video that is not on the screen should not hold memory or a connection.
        else if (!isIntersecting && video) dropVideo(video);
      }
    },
    { rootMargin: "100px" },
  );

  function addVideo(thumb: HTMLElement): void {
    const video = document.createElement("video");
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.tabIndex = -1;
    video.ariaHidden = "true";
    video.src = `${thumb.dataset.video}#t=${FIRST_FRAME}`;
    // The type of the file stays visible when there is no frame to show.
    video.addEventListener("error", () => video.remove());
    thumb.append(video);
  }
  function dropVideo(video: HTMLVideoElement): void {
    video.removeAttribute("src");
    video.load();
    video.remove();
  }
  function watch(): void {
    for (const thumb of list.querySelectorAll<HTMLElement>("[data-video]")) seen.observe(thumb);
  }
  if (!saving) {
    watch();
    new MutationObserver(watch).observe(list, { childList: true, subtree: true });
  }

  let hovered: HTMLElement | null = null;
  let waiting = 0;
  function leave(): void {
    clearTimeout(waiting);
    const video = hovered?.querySelector("video");
    hovered = null;
    if (!video) return;
    video.pause();
    video.currentTime = FIRST_FRAME;
  }
  list.addEventListener("pointerover", (event) => {
    if (event.pointerType !== "mouse" || !(event.target instanceof Element)) return;
    const item = event.target.closest<HTMLElement>(".lib-item");
    if (item === hovered) return;
    leave();
    if (!item || still.matches) return;
    hovered = item;
    waiting = window.setTimeout(() => {
      item
        .querySelector("video")
        ?.play()
        .catch(() => {});
    }, HOVER_MS);
  });
  list.addEventListener("pointerleave", leave);

  // ---- Details and buttons

  // Loading errors do not bubble, so listen on the way down.
  root.addEventListener(
    "error",
    (event) => {
      const media = event.target;
      if (!(media instanceof HTMLMediaElement) || !media.controls) return;
      const text = document.createElement("p");
      text.className = "muted";
      text.textContent = texts.problems.broken;
      media.replaceWith(text);
    },
    true,
  );
  root.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const large = root.querySelector<HTMLElement>(".lib-large");
    if (event.target.closest("[data-full],.lib-large img") && large) void open([fileOf(large)]);
    else if (event.target.closest("[data-compare]")) void open(pair);
  });

  let pair: (FileInfo | null)[] = [];
  return {
    view: (holder) => void open([fileOf(holder)]),
    selected(items) {
      if (!compare) return;
      pair = items.length === 2 ? items.map(fileOf) : [];
      compare.hidden = pair.length !== 2 || pair.some((file) => file?.family !== "image");
    },
  };
}
