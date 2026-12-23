/** Where a picture is drawn when it is zoomed and moved. */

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
