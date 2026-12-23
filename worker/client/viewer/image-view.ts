/**
 * Zoom and pan of one picture, or of two that move together. What is seen is
 * kept as a zoom relative to "fits the screen" and the point of the picture in
 * the middle, so two pictures of different sizes show the same part.
 */

export interface View {
  /** 1: the whole picture fits. */
  zoom: number;
  /** The point in the middle, as a part of the width and height. */
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}

/** Eight screen pixels for one of the picture is as close as it gets. */
const CLOSEST = 8;
const STEP = 1.4;

/** Screen pixels per picture pixel when the whole picture fits; small ones are not blown up. */
export const fitScale = (picture: Size, stage: Size): number =>
  Math.min(stage.width / picture.width, stage.height / picture.height, 1);

/** Keep the zoom in its limits and the picture on the screen. */
export function clampView(view: View, picture: Size, stage: Size): View {
  const fit = fitScale(picture, stage);
  const zoom = Math.min(Math.max(view.zoom, 1), Math.max(CLOSEST / fit, 1));
  const inside = (at: number, length: number, room: number) => {
    const half = room / 2 / (length * fit * zoom);
    return half >= 0.5 ? 0.5 : Math.min(Math.max(at, half), 1 - half);
  };
  return {
    zoom,
    x: inside(view.x, picture.width, stage.width),
    y: inside(view.y, picture.height, stage.height),
  };
}

/** Zoom so that the point of the picture under (`px`, `py`), measured from the middle of the stage, stays there. */
export function zoomAt(
  view: View,
  factor: number,
  px: number,
  py: number,
  picture: Size,
  stage: Size,
): View {
  const fit = fitScale(picture, stage);
  const zoom = clampView({ ...view, zoom: view.zoom * factor }, picture, stage).zoom;
  const shift = (length: number, by: number) =>
    by / (length * fit * view.zoom) - by / (length * fit * zoom);
  const x = view.x + shift(picture.width, px);
  const y = view.y + shift(picture.height, py);
  return clampView({ zoom, x, y }, picture, stage);
}

export interface Controls {
  zoomIn(): void;
  zoomOut(): void;
  fit(): void;
  actual(): void;
}

/** Let `stages`, each with one picture in it, be zoomed and moved together. */
export function controlPictures(
  stages: { stage: HTMLElement; image: HTMLImageElement }[],
  onZoom: (percent: number) => void,
): { controls: Controls; dispose(): void } {
  let view: View = { zoom: 1, x: 0.5, y: 0.5 };
  const sizes = ({ stage, image }: (typeof stages)[number]) => ({
    picture: { width: image.naturalWidth || 1, height: image.naturalHeight || 1 },
    stage: { width: stage.clientWidth || 1, height: stage.clientHeight || 1 },
  });

  function draw(): void {
    stages.forEach((one, i) => {
      const { picture, stage } = sizes(one);
      const own = clampView(view, picture, stage);
      const scale = fitScale(picture, stage) * own.zoom;
      const left = stage.width / 2 - own.x * picture.width * scale;
      const top = stage.height / 2 - own.y * picture.height * scale;
      one.image.style.transform = `translate(${left}px,${top}px) scale(${scale})`;
      one.image.style.imageRendering = scale >= 4 ? "pixelated" : "";
      if (i === 0) onZoom(Math.round(scale * 100));
    });
  }

  function set(next: View, one = stages[0]): void {
    if (!one) return;
    const { picture, stage } = sizes(one);
    view = clampView(next, picture, stage);
    draw();
  }
  const zoom = (factor: number, one = stages[0], px = 0, py = 0) => {
    if (!one) return;
    const { picture, stage } = sizes(one);
    set(zoomAt(view, factor, px, py, picture, stage), one);
  };
  const move = (dx: number, dy: number, one = stages[0]) => {
    if (!one) return;
    const { picture, stage } = sizes(one);
    const scale = fitScale(picture, stage) * view.zoom;
    const x = view.x - dx / (picture.width * scale);
    const y = view.y - dy / (picture.height * scale);
    set({ ...view, x, y }, one);
  };
  const controls: Controls = {
    zoomIn: () => zoom(STEP),
    zoomOut: () => zoom(1 / STEP),
    fit: () => set({ zoom: 1, x: 0.5, y: 0.5 }),
    actual: () => {
      const [one] = stages;
      if (!one) return;
      const { picture, stage } = sizes(one);
      zoom(1 / fitScale(picture, stage) / view.zoom);
    },
  };

  const stop = new AbortController();
  const { signal } = stop;
  for (const one of stages) {
    const { stage } = one;
    const pointers = new Map<number, { x: number; y: number }>();
    const fromMiddle = (x: number, y: number) => {
      const box = stage.getBoundingClientRect();
      return [x - box.left - box.width / 2, y - box.top - box.height / 2] as const;
    };
    stage.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        const pixels = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
        const factor = Math.exp(-Math.max(-240, Math.min(240, pixels)) / 240);
        zoom(factor, one, ...fromMiddle(event.clientX, event.clientY));
      },
      { signal, passive: false },
    );
    stage.addEventListener(
      "pointerdown",
      (event) => {
        if (event.button !== 0) return;
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        stage.setPointerCapture(event.pointerId);
      },
      { signal },
    );
    stage.addEventListener(
      "pointermove",
      (event) => {
        const before = pointers.get(event.pointerId);
        if (!before) return;
        const now = { x: event.clientX, y: event.clientY };
        const [other] = [...pointers].filter(([id]) => id !== event.pointerId).map(([, p]) => p);
        pointers.set(event.pointerId, now);
        if (!other) {
          move(now.x - before.x, now.y - before.y, one);
          return;
        }
        // Two fingers: their distance zooms, the point between them moves.
        const apart = (p: typeof now) => Math.hypot(p.x - other.x, p.y - other.y) || 1;
        move((now.x - before.x) / 2, (now.y - before.y) / 2, one);
        const middle = fromMiddle((now.x + other.x) / 2, (now.y + other.y) / 2);
        zoom(apart(now) / apart(before), one, ...middle);
      },
      { signal },
    );
    for (const end of ["pointerup", "pointercancel"] as const) {
      stage.addEventListener(end, (event) => pointers.delete(event.pointerId), { signal });
    }
    stage.addEventListener(
      "dblclick",
      (event) => {
        if (view.zoom > 1.01) controls.fit();
        else zoom(3, one, ...fromMiddle(event.clientX, event.clientY));
      },
      { signal },
    );
    stage.addEventListener(
      "keydown",
      (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const keys: Record<string, () => void> = {
          "+": controls.zoomIn,
          "=": controls.zoomIn,
          "-": controls.zoomOut,
          "0": controls.fit,
          "1": controls.actual,
          ArrowLeft: () => move(60, 0, one),
          ArrowRight: () => move(-60, 0, one),
          ArrowUp: () => move(0, 60, one),
          ArrowDown: () => move(0, -60, one),
        };
        const act = keys[event.key];
        if (!act) return;
        event.preventDefault();
        act();
      },
      { signal },
    );
    one.image.addEventListener("load", draw, { signal });
  }
  const observer = new ResizeObserver(draw);
  for (const { stage } of stages) observer.observe(stage);
  draw();
  return {
    controls,
    dispose() {
      stop.abort();
      observer.disconnect();
    },
  };
}
