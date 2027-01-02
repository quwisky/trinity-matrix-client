import {
  layoutColumns,
  layoutRows,
  moveCell,
  pinnedHeading,
  sectionsOf,
  visiblePart,
} from './grid-layout';

const numbers = (count: number) => Array.from({ length: count }, (_, i) => i);

const rows = (counts: number[], width = 360) =>
  layoutRows(
    counts.map((count, s) => ({
      id: `s${s}`,
      title: `S${s}`,
      items: numbers(count),
    })),
    { width, minCell: 40, heading: 30, gap: 0 },
  );

// Column 0 holds indexes 0, 3, 5; column 1 holds 1, 2, 4.
const columns = () =>
  layoutColumns([1, 2, 2, 1, 1, 1], (ratio) => ratio, {
    width: 206,
    columns: 2,
    gap: 6,
  });

describe('layoutRows', () => {
  it('fills the width with whole cells', () => {
    expect(rows([10]).cells[8]).toMatchObject({
      left: 320,
      top: 30,
      width: 40,
    });
    expect(rows([10]).cells[9]).toMatchObject({ left: 0, top: 70 });
  });

  it('takes a fixed number of columns and leaves gaps between cells', () => {
    const layout = layoutRows([{ id: 'a', title: 'A', items: numbers(3) }], {
      width: 210,
      minCell: 40,
      columns: 2,
      heading: 30,
      gap: 10,
    });

    expect(layout.cells.map((c) => [c.left, c.top, c.width])).toEqual([
      [0, 30, 100],
      [110, 30, 100],
      [0, 140, 100],
    ]);
    expect(layout.height).toBe(240);
  });

  it('ends a section with an empty cell that counts in reading order', () => {
    const layout = layoutRows(
      [
        { id: 'a', title: 'A', note: 'n', items: ['x'], trailing: true },
        { id: 'b', title: 'B', items: ['y'] },
      ],
      { width: 360, minCell: 40, heading: 30, gap: 0 },
    );

    expect(layout.cells.map((c) => [c.index, c.section, c.item])).toEqual([
      [0, 'a', 'x'],
      [1, 'a', null],
      [2, 'b', 'y'],
    ]);
    expect(layout.headings[0]).toEqual({
      section: 'a',
      title: 'A',
      note: 'n',
      top: 0,
      height: 30,
    });
  });

  it('puts a credit below the cells it is for', () => {
    const credit = { text: 'By Someone', height: 20 };
    const layout = layoutRows(
      [
        { id: 'a', title: 'A', items: ['x'], credit },
        { id: 'b', title: 'B', items: ['y'], credit },
      ],
      { width: 90, minCell: 40, columns: 2, heading: 30, gap: 10 },
    );

    expect(layout.headings.map((h) => h.credit)).toEqual([
      { text: 'By Someone', top: 80, height: 20 },
      { text: 'By Someone', top: 190, height: 20 },
    ]);
    expect(layout.headings[1].top).toBe(110);
    expect(layout.height).toBe(210);
  });

  it('gives no space to an empty section and no heading to an empty title', () => {
    const layout = layoutRows(
      [
        { id: 'none', title: 'None', items: [] },
        { id: 'found', title: '', items: [1] },
        { id: 'add', title: 'Add', items: [], trailing: true },
      ],
      { width: 360, minCell: 40, heading: 30, gap: 0 },
    );

    expect(layout.cells.map((c) => [c.section, c.top])).toEqual([
      ['found', 0],
      ['add', 70],
    ]);
    expect(layout.headings.map((h) => h.section)).toEqual(['add']);
    expect(layout.height).toBe(110);
  });

  it('places nothing before the width is known', () => {
    expect(rows([10], 0)).toMatchObject({
      cells: [],
      headings: [],
      height: 0,
    });
  });
});

describe('layoutColumns', () => {
  it('puts each picture in the shorter column and keeps reading order', () => {
    const layout = layoutColumns([1, 2, 1], (r) => r, {
      width: 206,
      columns: 2,
      gap: 6,
    });

    expect(layout.cells.map((c) => [c.left, c.top])).toEqual([
      [0, 0],
      [106, 0],
      [106, 56],
    ]);
    expect(layout.height).toBe(156);
  });

  it('starts below the given top', () => {
    const layout = layoutColumns([1], (r) => r, {
      width: 100,
      columns: 1,
      gap: 6,
      top: 40,
    });

    expect(layout.cells[0].top).toBe(40);
    expect(layout.height).toBe(140);
  });

  it('draws a picture without a usable ratio as a square', () => {
    const layout = layoutColumns([0, -1, NaN], (r) => r, {
      width: 100,
      columns: 1,
      gap: 0,
    });

    expect(layout.cells.map((c) => c.height)).toEqual([100, 100, 100]);
  });

  it('places nothing before the width is known', () => {
    const layout = layoutColumns([1], (r) => r, {
      width: 0,
      columns: 2,
      gap: 6,
    });

    expect(layout).toMatchObject({ cells: [], height: 0 });
  });
});

describe('visiblePart', () => {
  it('draws only the visible cells and the focused one', () => {
    const part = visiblePart(rows([1900]), 1000, 1400, 0);

    // Rows 24 to 34 of 9 cells reach into 1000 to 1400.
    expect(part.cells.map((c) => c.index)).toEqual([
      0,
      ...numbers(99).map((i) => 216 + i),
    ]);
    expect(part.headings).toEqual([]);
    expect(part.height).toBe(rows([1900]).height);
  });

  it('draws the headings in view and no others', () => {
    const part = visiblePart(rows([10, 10]), 0, 50, 0);

    expect(part.headings.map((h) => h.section)).toEqual(['s0']);
    expect(part.cells.map((c) => c.index)).toEqual(numbers(9));
  });
});

describe('pinnedHeading', () => {
  // The second section starts at 270.
  const sections = sectionsOf(rows([50, 10]));
  const pinnedAt = (top: number, height = 200) => {
    const pinned = pinnedHeading(sections, top, height);
    return pinned && [pinned.heading.title, pinned.shift];
  };

  it('is the one above the top, pushed up by the next', () => {
    expect(pinnedAt(0)).toBeNull();
    expect(pinnedAt(1)).toEqual(['S0', 0]);
    expect(pinnedAt(240)).toEqual(['S0', 0]);
    expect(pinnedAt(255)).toEqual(['S0', -15]);
    expect(pinnedAt(270)).toBeNull();
    expect(pinnedAt(271)).toEqual(['S1', 0]);
  });

  it('is none in a low grid', () => {
    expect(pinnedAt(50, 149)).toBeNull();
  });
});

describe('moveCell', () => {
  it('moves down into the same column of the next section', () => {
    expect(moveCell(rows([10, 10]), 3, 'ArrowDown', 400)).toBe(9); // short last row: its last cell
    expect(moveCell(rows([9, 10]), 3, 'ArrowDown', 400)).toBe(12);
    expect(moveCell(rows([9, 10]), 12, 'ArrowUp', 400)).toBe(3);
  });

  it('stays put at the edges and ignores other keys', () => {
    expect(moveCell(rows([10]), 0, 'ArrowUp', 400)).toBe(0);
    expect(moveCell(rows([10]), 0, 'ArrowLeft', 400)).toBe(0);
    expect(moveCell(rows([10]), 9, 'ArrowRight', 400)).toBe(9);
    expect(moveCell(rows([10]), 9, 'ArrowDown', 400)).toBe(9);
    expect(moveCell(rows([10]), 0, 'a', 400)).toBeNull();
    expect(moveCell(rows([10], 0), 0, 'ArrowDown', 400)).toBeNull();
  });

  it('goes to the ends of the row with Home and End', () => {
    expect(moveCell(rows([20]), 12, 'Home', 400)).toBe(9);
    expect(moveCell(rows([20]), 12, 'End', 400)).toBe(17);
  });

  it('moves a page at a time, at least one row', () => {
    const layout = rows([90]);

    expect(moveCell(layout, 3, 'PageDown', 100)).toBe(21);
    expect(moveCell(layout, 21, 'PageUp', 100)).toBe(3);
    expect(moveCell(layout, 3, 'PageDown', 10)).toBe(12);
    expect(moveCell(layout, 75, 'PageDown', 400)).toBe(84);
  });

  it('stays in the column of a picture grid', () => {
    expect(moveCell(columns(), 0, 'ArrowDown', 400)).toBe(3);
    expect(moveCell(columns(), 2, 'ArrowDown', 400)).toBe(4);
    expect(moveCell(columns(), 5, 'ArrowUp', 400)).toBe(3);
    expect(moveCell(columns(), 1, 'PageDown', 1000)).toBe(4);
  });

  it('walks a picture grid in reading order and jumps to its ends', () => {
    expect(moveCell(columns(), 2, 'ArrowRight', 400)).toBe(3);
    expect(moveCell(columns(), 3, 'ArrowLeft', 400)).toBe(2);
    expect(moveCell(columns(), 3, 'Home', 400)).toBe(0);
    expect(moveCell(columns(), 3, 'End', 400)).toBe(5);
  });
});
