/** Video with scrubbing, single frames and a loop. It starts with its first frame as a still picture. */

import { button, clock, el, fill } from "../shared/dom.js";
import type { FileInfo, ViewerTexts } from "../shared/types.js";
import { frameRate, frameTime } from "./frame-step.js";
import type { Shown } from "./shown.js";

export function videoPlayer(file: FileInfo, t: ViewerTexts, fail: () => void): Shown {
  const video = el("video", { playsinline: true, preload: "auto", "aria-label": file.name });
  video.src = file.src;
  const time = el("span", { class: "view-time" }, clock(0, 2));
  const scrub = el("input", {
    type: "range",
    min: 0,
    max: 1,
    step: "any",
    value: 0,
    class: "view-scrub",
    "aria-label": t.position,
  });
  let fps: number | null = null;

  const toggle = () => (video.paused ? void video.play().catch(() => {}) : video.pause());
  const play = button(t.play, toggle, { class: "btn small view-play" });
  const loop = button(t.loop, () => press(loop, "loop"), { "aria-pressed": "false" });
  const mute = button(t.mute, () => press(mute, "muted"), { "aria-pressed": "false" });
  const back = button(t.frameBack, () => void step(-1), {}, "\u2039");
  const next = button(t.frameNext, () => void step(1), {}, "\u203a");

  function press(control: HTMLElement, setting: "loop" | "muted"): void {
    video[setting] = !video[setting];
    control.setAttribute("aria-pressed", String(video[setting]));
  }

  /** Play a few frames without sound to see how long one is. */
  async function measure(): Promise<void> {
    if (fps !== null || !("requestVideoFrameCallback" in video)) return;
    const start = video.currentTime;
    const { muted } = video;
    const times: number[] = [];
    video.muted = true;
    await new Promise<void>((done) => {
      const enough = setTimeout(done, 600);
      const seen = (_now: number, frame: VideoFrameCallbackMetadata) => {
        times.push(frame.mediaTime);
        if (times.length < 6) video.requestVideoFrameCallback(seen);
        else {
          clearTimeout(enough);
          done();
        }
      };
      video.requestVideoFrameCallback(seen);
      video.play().catch(() => done());
    });
    video.pause();
    video.muted = muted;
    fps = frameRate(times) ?? 30;
    video.currentTime = start;
  }

  let stepping = false;
  async function step(by: number): Promise<void> {
    if (stepping) return;
    stepping = true;
    const from = video.paused ? video.currentTime : null;
    video.pause();
    await measure();
    video.currentTime = frameTime(from ?? video.currentTime, by, fps, video.duration);
    stepping = false;
  }

  let dragging = false;
  function show(): void {
    const { currentTime, duration } = video;
    const total = Number.isFinite(duration) ? duration : 0;
    scrub.max = String(total || 1);
    if (!dragging) scrub.value = String(currentTime);
    scrub.style.setProperty("--done", `${total ? (currentTime / total) * 100 : 0}%`);
    const text = fill(t.timeOf, { now: clock(currentTime, 2), total: clock(total, 2) });
    time.textContent = text;
    scrub.setAttribute("aria-valuetext", text);
  }
  scrub.addEventListener("input", () => {
    dragging = true;
    video.currentTime = Number(scrub.value);
  });
  scrub.addEventListener("change", () => {
    dragging = false;
  });
  for (const event of ["loadedmetadata", "durationchange", "timeupdate", "seeked", "ended"]) {
    video.addEventListener(event, show);
  }
  const showState = () => {
    play.textContent = video.paused ? t.play : t.pause;
  };
  video.addEventListener("play", showState);
  video.addEventListener("pause", showState);
  video.addEventListener("click", toggle);
  video.addEventListener("error", fail);

  // The slider moves smoothly while the video plays.
  let frame = 0;
  const tick = () => {
    if (!video.paused) show();
    frame = requestAnimationFrame(tick);
  };
  tick();

  return {
    stage: el("div", { class: "view-stage view-video" }, video),
    tools: [
      scrub,
      el("div", { class: "row" }, play, back, next, loop, mute, time),
      el("p", { class: "muted view-hint" }, t.videoKeys),
    ],
    focus: play,
    onKey(event) {
      const onButton = event.target instanceof HTMLButtonElement;
      const keys: Record<string, () => void> = {
        ...(onButton ? {} : { " ": toggle }),
        k: toggle,
        ",": () => void step(-1),
        ".": () => void step(1),
        l: () => loop.click(),
        m: () => mute.click(),
      };
      keys[event.key]?.();
      return event.key in keys;
    },
    dispose() {
      cancelAnimationFrame(frame);
      video.removeEventListener("error", fail);
      video.pause();
      video.removeAttribute("src");
      video.load();
    },
  };
}
