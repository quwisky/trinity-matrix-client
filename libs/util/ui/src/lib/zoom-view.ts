/** Pure maths for zooming and panning an image; the caller applies the results. */

export interface ViewPoint {
  readonly x: number;
  readonly y: number;
}

/** Zoom and pan; `x` and `y` translate the image from its centred rest position. */
export interface ImageView extends ViewPoint {
  readonly scale: number;
}

export const REST_VIEW: ImageView = { scale: 1, x: 0, y: 0 };
export const MAX_SCALE = 4;

export const clampScale = (scale: number): number =>
  Math.min(MAX_SCALE, Math.max(1, scale));

/** One click, button press or key press of zoom. */
export const ZOOM_STEP = 1.5;

/**
 * The scale after a wheel turn. Exponential, so a mouse wheel's large steps and a trackpad
 * pinch's many small ones (sent as ctrl+wheel) zoom at the same rate, and scrolling back undoes it.
 */
export const wheelScale = (scale: number, deltaY: number): number =>
  clampScale(scale * Math.exp(-deltaY * 0.002));

/**
 * Re-scales a view so the image point under `focal` (measured from the box centre) stays
 * under it, the way a pinch or a double tap feels anchored to the fingers.
 */
export function zoomAbout(
  view: ImageView,
  nextScale: number,
  focal: ViewPoint,
): ImageView {
  const ratio = nextScale / view.scale;
  return {
    scale: nextScale,
    x: focal.x - (focal.x - view.x) * ratio,
    y: focal.y - (focal.y - view.y) * ratio,
  };
}
