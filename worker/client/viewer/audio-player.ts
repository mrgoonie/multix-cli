/** Audio with its waveform, which is also the slider to jump with, and a loop. */

import { button, clock, el, fill } from "../shared/dom.js";
import type { FileInfo, ViewerTexts } from "../shared/types.js";
import type { Shown } from "./shown.js";
import { peaks } from "./waveform.js";

/** The waveform needs the whole file in memory; longer recordings play without one. */
const MAX_WAVEFORM_BYTES = 40 * 1024 * 1024;

export function audioPlayer(file: FileInfo, t: ViewerTexts, fail: () => void): Shown {
  const audio = el("audio", { preload: "metadata" });
  audio.src = file.src;
  const canvas = el("canvas", { "aria-hidden": "true" });
  const scrub = el("input", {
    type: "range",
    min: 0,
    max: 1,
    step: "any",
    value: 0,
    "aria-label": t.position,
  });
  const note = el("p", { class: "muted view-hint", role: "status" }, t.readingWave);
  const wave = el("div", { class: "view-wave" }, canvas, scrub);
  const time = el("span", { class: "view-time" }, clock(0));
  let parts: number[] = [];

  const toggle = () => (audio.paused ? void audio.play().catch(() => {}) : audio.pause());
  const play = button(t.play, toggle, { class: "btn small view-play" });
  const loop = button(
    t.loop,
    () => {
      audio.loop = !audio.loop;
      loop.setAttribute("aria-pressed", String(audio.loop));
    },
    { "aria-pressed": "false" },
  );

  function draw(): void {
    const { clientWidth: width, clientHeight: height } = wave;
    const ratio = devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
    if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
    const g = canvas.getContext("2d");
    if (!g) return;
    const style = getComputedStyle(wave);
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, width, height);
    const done = audio.duration ? (audio.currentTime / audio.duration) * width : 0;
    const quiet = style.getPropertyValue("--mx-text-faint");
    const played = style.getPropertyValue("--mx-text");
    const bars = parts.length || 1;
    const room = width / bars;
    for (let i = 0; i < bars; i++) {
      const size = Math.max(2, (parts[i] ?? 0) * (height - 8));
      g.fillStyle = i * room < done ? played : quiet;
      g.fillRect(i * room, (height - size) / 2, parts.length ? Math.max(1, room - 1) : width, size);
    }
    g.fillStyle = played;
    g.fillRect(Math.min(done, width - 2), 0, 2, height);
  }

  function show(): void {
    const total = Number.isFinite(audio.duration) ? audio.duration : 0;
    scrub.max = String(total || 1);
    scrub.value = String(audio.currentTime);
    const text = fill(t.timeOf, { now: clock(audio.currentTime), total: clock(total) });
    time.textContent = text;
    scrub.setAttribute("aria-valuetext", text);
    draw();
  }
  scrub.addEventListener("input", () => {
    audio.currentTime = Number(scrub.value);
  });
  for (const event of ["loadedmetadata", "durationchange", "timeupdate", "seeked", "ended"]) {
    audio.addEventListener(event, show);
  }
  const showState = () => {
    play.textContent = audio.paused ? t.play : t.pause;
  };
  audio.addEventListener("play", showState);
  audio.addEventListener("pause", showState);
  audio.addEventListener("error", fail);

  const stop = new AbortController();
  async function readWave(): Promise<void> {
    if (file.bytes > MAX_WAVEFORM_BYTES) throw new Error("too long");
    const response = await fetch(file.src, { signal: stop.signal });
    if (!response.ok) throw new Error("no file");
    // Reading sound needs no speaker, and an offline context asks for none.
    const context = new OfflineAudioContext(1, 1, 22_050);
    const sound = await context.decodeAudioData(await response.arrayBuffer());
    const channels = Array.from({ length: Math.min(sound.numberOfChannels, 2) }, (_, i) =>
      sound.getChannelData(i),
    );
    parts = peaks(channels, 300);
    note.textContent = "";
    draw();
  }
  readWave().catch(() => {
    if (!stop.signal.aborted) note.textContent = t.noWave;
  });

  let frame = 0;
  const tick = () => {
    if (!audio.paused) show();
    frame = requestAnimationFrame(tick);
  };
  tick();
  const observer = new ResizeObserver(draw);
  observer.observe(wave);

  return {
    stage: el("div", { class: "view-stage view-audio" }, wave, note, audio),
    tools: [
      el("div", { class: "row" }, play, loop, time),
      el("p", { class: "muted view-hint" }, t.audioKeys),
    ],
    focus: play,
    onKey(event) {
      const keys: Record<string, () => void> = {
        ...(event.target instanceof HTMLButtonElement ? {} : { " ": toggle }),
        k: toggle,
        l: () => loop.click(),
      };
      keys[event.key]?.();
      return event.key in keys;
    },
    dispose() {
      stop.abort();
      observer.disconnect();
      cancelAnimationFrame(frame);
      audio.removeEventListener("error", fail);
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    },
  };
}
