import { type PictureCrop } from '@trinity/data-access/media';
import { REST_VIEW, type ImageView } from '@trinity/util/ui';

// Lengths are in circle diameters, so a resize changes nothing.

export interface PictureSize {
  readonly width: number;
  readonly height: number;
}

/** Where the picture's centre is from the circle's centre, how far it is zoomed and turned. */
export interface Placement extends ImageView {
  /** Quarter turns to the right, 0 to 3. */
  readonly turns: number;
}

export const CENTRED: Placement = { ...REST_VIEW, turns: 0 };

/** The unturned picture's size when its short edge fills the circle. */
export function coverSize({ width, height }: PictureSize): PictureSize {
  const short = Math.min(width, height);
  return { width: width / short, height: height / short };
}

/** Keeps the whole circle covered. */
export function clampPlacement(
  placement: Placement,
  natural: PictureSize,
): Placement {
  const { width, height } = coverSize(natural);
  const isSideways = placement.turns % 2 === 1;
  return {
    ...placement,
    x: clampOffset(
      placement.x,
      (isSideways ? height : width) * placement.scale,
    ),
    y: clampOffset(
      placement.y,
      (isSideways ? width : height) * placement.scale,
    ),
  };
}

/** How far a picture `length` long can move before its edge enters the circle. */
function clampOffset(offset: number, length: number): number {
  const limit = (length - 1) / 2;
  return Math.min(limit, Math.max(-limit, offset));
}

/** A quarter turn to the right about the circle's centre. */
export function turnRight(placement: Placement): Placement {
  return {
    ...placement,
    x: -placement.y,
    y: placement.x,
    turns: (placement.turns + 1) % 4,
  };
}

/** The square around the circle, in the unturned picture's own pixels. */
export function cropOf(
  placement: Placement,
  natural: PictureSize,
): PictureCrop {
  const side = Math.min(natural.width, natural.height) / placement.scale;
  // The circle's centre from the picture's centre, first as on screen.
  let fromCentre = { x: -placement.x * side, y: -placement.y * side };
  for (let turn = 0; turn < placement.turns; turn++) {
    fromCentre = { x: fromCentre.y, y: -fromCentre.x };
  }
  return {
    centreX: natural.width / 2 + fromCentre.x,
    centreY: natural.height / 2 + fromCentre.y,
    side,
    turns: placement.turns,
  };
}
