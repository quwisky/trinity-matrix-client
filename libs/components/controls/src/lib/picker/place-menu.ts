interface Size {
  readonly width: number;
  readonly height: number;
}

export interface MenuPlace {
  readonly left: number;
  readonly top: number;
  /** Where the anchor's middle is, from the menu's left edge. */
  readonly pointer: number;
  readonly isBelow: boolean;
}

/** From the anchor, and from the edges of what the menu is drawn in. */
const GAP_PX = 8;

/** Centres a menu above its anchor, or below where there is no room, and within the sides. */
export function placeMenu(
  anchor: Size & { readonly left: number; readonly top: number },
  menu: Size,
  containerWidth: number,
): MenuPlace {
  const middle = anchor.left + anchor.width / 2;
  const furthest = containerWidth - menu.width - GAP_PX;
  const left = Math.max(GAP_PX, Math.min(middle - menu.width / 2, furthest));
  const above = anchor.top - menu.height - GAP_PX;
  const isBelow = above < 0;
  return {
    left,
    top: isBelow ? anchor.top + anchor.height + GAP_PX : above,
    pointer: middle - left,
    isBelow,
  };
}
