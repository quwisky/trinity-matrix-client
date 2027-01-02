export interface GridSection<T> {
  readonly id: string;
  /** Empty draws no heading. */
  readonly title: string;
  readonly note?: string;
  readonly items: readonly T[];
  /** Ends the section with an empty cell (Add). */
  readonly trailing?: boolean;
  /** A text below the cells, for which a titled section keeps this height. */
  readonly credit?: { readonly text: string; readonly height: number };
}

export interface GridCell<T> {
  /** Position in reading order over the whole grid. */
  readonly index: number;
  readonly section: string;
  /** Null is the trailing cell. */
  readonly item: T | null;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface GridHeading {
  readonly section: string;
  readonly title: string;
  readonly note?: string;
  readonly top: number;
  readonly height: number;
  /** Below the section's cells. */
  readonly credit?: {
    readonly text: string;
    readonly top: number;
    readonly height: number;
  };
}

export interface GridLayout<T> {
  /** Decides what the arrow keys do. */
  readonly flow: 'rows' | 'columns';
  readonly cells: readonly GridCell<T>[];
  readonly headings: readonly GridHeading[];
  readonly height: number;
}

export interface PlacedSection<T> {
  readonly id: string;
  /** Where its heading starts, or its cells if it has none. */
  readonly top: number;
  readonly heading: GridHeading | undefined;
  readonly firstCell: GridCell<T>;
}

/** Square cells in sections, filled row by row. Nothing is placed until there is a width. */
export function layoutRows<T>(
  sections: readonly GridSection<T>[],
  o: {
    width: number;
    minCell: number;
    columns?: number;
    heading: number;
    gap: number;
  },
): GridLayout<T> {
  const cells: GridCell<T>[] = [];
  const headings: GridHeading[] = [];
  const columns =
    o.columns ??
    Math.max(1, Math.floor((o.width + o.gap) / (o.minCell + o.gap)));
  const size = (o.width - o.gap * (columns - 1)) / columns;
  if (size <= 0) {
    return { flow: 'rows', cells, headings, height: 0 };
  }

  let top = 0;
  for (const section of sections) {
    const items: (T | null)[] = [...section.items];
    if (section.trailing) {
      items.push(null);
    }
    if (items.length === 0) {
      continue;
    }
    const headingTop = top;
    if (section.title) {
      top += o.heading;
    }
    items.forEach((item, position) => {
      cells.push({
        index: cells.length,
        section: section.id,
        item,
        left: (position % columns) * (size + o.gap),
        top: top + Math.floor(position / columns) * (size + o.gap),
        width: size,
        height: size,
      });
    });
    top += Math.ceil(items.length / columns) * (size + o.gap);
    if (section.title) {
      const { id, title, note } = section;
      const credit = section.credit && { ...section.credit, top };
      headings.push({
        section: id,
        title,
        note,
        top: headingTop,
        height: o.heading,
        credit,
      });
      top += credit ? credit.height + o.gap : 0;
    }
  }

  const height = cells.length ? top - o.gap : 0;
  return { flow: 'rows', cells, headings, height };
}

/** Pictures of any shape, each put in the shortest column. `ratio` is width / height. */
export function layoutColumns<T>(
  items: readonly T[],
  ratio: (item: T) => number,
  o: { width: number; columns: number; gap: number; top?: number },
): GridLayout<T> {
  const width = (o.width - o.gap * (o.columns - 1)) / o.columns;
  if (width <= 0) {
    return { flow: 'columns', cells: [], headings: [], height: 0 };
  }

  const start = o.top ?? 0;
  const bottoms = new Array<number>(o.columns).fill(start);
  const cells = items.map((item, index): GridCell<T> => {
    const column = bottoms.indexOf(Math.min(...bottoms));
    const itemRatio = ratio(item);
    const height = itemRatio > 0 ? width / itemRatio : width;
    const top = bottoms[column];
    bottoms[column] = top + height + o.gap;
    const left = column * (width + o.gap);
    return { index, section: '', item, left, top, width, height };
  });

  const height = cells.length ? Math.max(...bottoms) - o.gap : start;
  return { flow: 'columns', cells, headings: [], height };
}

export function sectionsOf<T>({
  cells,
  headings,
}: GridLayout<T>): PlacedSection<T>[] {
  const headingOf = new Map(headings.map((h) => [h.section, h]));
  return cells
    .filter((cell, i) => cell.section !== cells[i - 1]?.section)
    .map((firstCell) => {
      const id = firstCell.section;
      const heading = headingOf.get(id);
      return { id, top: heading?.top ?? firstCell.top, heading, firstCell };
    });
}

/**
 * The heading to keep in view once its own place is above `top`, moved up by `shift` as the next
 * section arrives.
 */
export function pinnedHeading<T>(
  sections: readonly PlacedSection<T>[],
  top: number,
  viewportHeight: number,
): { readonly heading: GridHeading; readonly shift: number } | null {
  const reached = sections.filter((section) => section.top <= top);
  const heading = reached.at(-1)?.heading;
  if (!heading || heading.top === top || !canPin(heading, viewportHeight)) {
    return null;
  }
  const next = sections[reached.length]?.top ?? Infinity;
  return { heading, shift: Math.min(0, next - top - heading.height) };
}

/** Not in a grid so low, as with large text, that it would hide most of the cells. */
export function canPin(heading: GridHeading, viewportHeight: number): boolean {
  return viewportHeight >= 5 * heading.height;
}

/**
 * What to show with a cell: also the heading above a first row and the credit below a last, and
 * above the other rows the room that the pinned heading covers.
 */
export function extentOf<T>(
  layout: GridLayout<T>,
  cell: GridCell<T>,
  viewportHeight: number,
): { readonly top: number; readonly bottom: number } {
  const heading = layout.headings.find((h) => h.section === cell.section);
  const cells = layout.cells.filter((c) => c.section === cell.section);
  const isInFirstRow = cells[0]?.top === cell.top;
  const isInLastRow = cells.at(-1)?.top === cell.top;
  const lowest = (isInLastRow && heading?.credit) || cell;
  const covered =
    heading && canPin(heading, viewportHeight) ? heading.height : 0;
  return {
    top: isInFirstRow && heading ? heading.top : cell.top - covered,
    bottom: lowest.top + lowest.height,
  };
}

/** The cell of the same item in another layout. */
export function findAgain<T>(
  layout: GridLayout<T>,
  { section, item }: GridCell<T>,
  keyOf: (item: T) => string,
): GridCell<T> | null {
  const keyIn = (cell: { item: T | null }) =>
    cell.item === null ? null : keyOf(cell.item);
  const key = keyIn({ item });
  return (
    layout.cells.find((c) => c.section === section && keyIn(c) === key) ?? null
  );
}

/** What lies between `top` and `bottom`, plus the cell `keep` so that focus survives scrolling. */
export function visiblePart<T>(
  layout: GridLayout<T>,
  top: number,
  bottom: number,
  keep: number,
): GridLayout<T> {
  const isVisible = (box: { top: number; height: number }) =>
    box.top < bottom && box.top + box.height > top;
  return {
    ...layout,
    cells: layout.cells.filter((c) => c.index === keep || isVisible(c)),
    headings: layout.headings.filter(
      ({ credit, ...title }) =>
        isVisible(title) || (credit && isVisible(credit)),
    ),
  };
}

/** The index a key moves to from `from`, or null for a key the grid does not use. Takes the whole layout. */
export function moveCell<T>(
  layout: GridLayout<T>,
  from: number,
  key: string,
  pageHeight: number,
): number | null {
  const current = layout.cells[from];
  if (!current) {
    return null;
  }

  const last = layout.cells.length - 1;
  switch (key) {
    case 'ArrowLeft':
      return Math.max(0, from - 1);
    case 'ArrowRight':
      return Math.min(last, from + 1);
    case 'Home':
      return layout.flow === 'rows' ? rowOf(layout, current)[0].index : 0;
    case 'End':
      return layout.flow === 'rows'
        ? rowOf(layout, current).at(-1)!.index
        : last;
    case 'ArrowUp':
      return moveVertically(layout, current, -1, 0);
    case 'ArrowDown':
      return moveVertically(layout, current, 1, 0);
    case 'PageUp':
      return moveVertically(layout, current, -1, pageHeight);
    case 'PageDown':
      return moveVertically(layout, current, 1, pageHeight);
    default:
      return null;
  }
}

function rowOf<T>(layout: GridLayout<T>, cell: GridCell<T>): GridCell<T>[] {
  return layout.cells.filter((c) => c.top === cell.top);
}

/** Goes as far as `reach` allows, and always at least one cell if there is one that way. */
function moveVertically<T>(
  layout: GridLayout<T>,
  from: GridCell<T>,
  direction: 1 | -1,
  reach: number,
): number {
  const distance = (c: GridCell<T>) => (c.top - from.top) * direction;
  const ahead = layout.cells.filter(
    (c) => distance(c) > 0 && (layout.flow === 'rows' || c.left === from.left),
  );
  if (ahead.length === 0) {
    return from.index;
  }

  const distances = ahead.map(distance);
  const within = distances.filter((d) => d <= reach);
  const target = within.length ? Math.max(...within) : Math.min(...distances);
  const offset = (c: GridCell<T>) => Math.abs(c.left - from.left);
  return ahead
    .filter((c) => distance(c) === target)
    .reduce((best, c) => (offset(c) < offset(best) ? c : best)).index;
}
