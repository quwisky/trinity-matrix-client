import { rootFontSize } from '@trinity/util/ui';

/** In px at the default text size. */
const HEADING = 32;

/** The width a grid reports, with what grows with the text. */
export interface GridSize {
  readonly width: number;
  readonly textScale: number;
  readonly heading: number;
}

export function gridSizeFor(width: number): GridSize {
  const textScale = rootFontSize() / 16;
  return { width, textScale, heading: HEADING * textScale };
}
