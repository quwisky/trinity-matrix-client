import { Component, signal, viewChild } from '@angular/core';
import { TIMERS, fireEvent, render, screen } from '@trinity/testing';
import { type GridSection, layoutRows } from './grid-layout';
import { PickerGridComponent } from './picker-grid.component';

const WIDTH = 360;
const HEIGHT = 400;
const CELL = 40;
const HEADING = 30;

const numbers = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => from + i);

const list = (items: readonly number[]): GridSection<number>[] => [
  { id: 'all', title: '', items },
];

@Component({
  imports: [PickerGridComponent],
  template: `
    <button>before</button>
    <trn-picker-grid
      data-testid="grid"
      [layout]="layout()"
      [keyOf]="keyOf"
      [labelOf]="labelOf"
      [hasMenu]="hasMenu"
      [cell]="picture"
      [trailing]="add"
      [beside]="withStar() ? star : null"
      (pick)="picks.push($event)"
      (active)="active = $event"
      (menu)="menus.push($event)"
      (nearEnd)="nearEnds = nearEnds + 1"
      (section)="shownSections.push($event)"
      (width)="widths.push($event)"
    />
    <ng-template #picture let-item>{{ item }}</ng-template>
    <ng-template #star let-item>
      <button tabindex="-1" (click)="stars.push(item)">star {{ item }}</button>
    </ng-template>
    <ng-template #add let-tabbable="tabbable">
      <button [tabIndex]="tabbable ? 0 : -1">Add</button>
    </ng-template>
  `,
})
class HostComponent {
  readonly grid = viewChild.required(PickerGridComponent<number>);
  readonly layout = signal(layoutOf(list(numbers(0, 1900))));
  readonly keyOf = (item: number) => String(item);
  readonly labelOf = vi.fn((item: number) => `item ${item}`);
  readonly hasMenu = (item: number) => item !== 7;
  readonly withStar = signal(false);

  active: number | null | undefined;
  nearEnds = 0;
  readonly picks: number[] = [];
  readonly stars: number[] = [];
  readonly menus: { item: number; button: HTMLElement }[] = [];
  readonly shownSections: string[] = [];
  readonly widths: number[] = [];
}

function layoutOf(sections: readonly GridSection<number>[]) {
  return layoutRows(sections, {
    width: WIDTH,
    minCell: CELL,
    heading: HEADING,
    gap: 0,
  });
}

async function renderGrid(sections?: readonly GridSection<number>[]) {
  const { fixture } = await render(HostComponent);
  const host = fixture.componentInstance;
  const element = screen.getByTestId('grid');
  const settle = () => fixture.whenStable();
  const show = async (next: readonly GridSection<number>[]) => {
    host.layout.set(layoutOf(next));
    await settle();
  };
  if (sections) {
    await show(sections);
  }
  await settle();
  return {
    host,
    element,
    settle,
    show,
    /** The keys follow each other faster than the grid redraws. */
    press: async (...keys: string[]) => {
      for (const key of keys) {
        fireEvent.keyDown(document.activeElement!, { key });
      }
      await settle();
    },
    scrollTo: async (top: number) => {
      element.scrollTop = top;
      fireEvent.scroll(element);
      await settle();
    },
  };
}

const item = (n: number) => screen.getByRole('button', { name: `item ${n}` });
const items = () => screen.getAllByRole('button', { name: /^item/ });
const tabStops = () =>
  [...screen.getByTestId('grid').querySelectorAll('button')].filter(
    (button) => button.tabIndex === 0,
  );

describe('PickerGridComponent', () => {
  const scrollTo = vi.fn();
  const { ResizeObserver: realObserver, matchMedia: realMatchMedia } =
    globalThis;
  let observers: { resize: () => void; disconnect: () => void }[];

  // jsdom has no layout, no element scrollTo and a ResizeObserver that never reports.
  beforeEach(() => {
    observers = [];
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(WIDTH);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(HEIGHT);
    Element.prototype.scrollTo = scrollTo;
    globalThis.ResizeObserver = class {
      readonly observe = vi.fn();
      readonly disconnect = vi.fn();
      constructor(readonly resize: () => void) {
        observers.push(this);
      }
    } as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    // By hand: `vi.unstubAllGlobals()` would also strip the suite's PointerEvent stub.
    globalThis.ResizeObserver = realObserver;
    globalThis.matchMedia = realMatchMedia;
    scrollTo.mockClear();
    Reflect.deleteProperty(Element.prototype, 'scrollTo');
  });

  describe('drawing', () => {
    it('draws a small part of a long list', async () => {
      await renderGrid();

      expect(items().length).toBeGreaterThan(80);
      expect(items().length).toBeLessThan(250);
    });

    it('draws what is scrolled to', async () => {
      const { scrollTo: scroll } = await renderGrid();

      await scroll(4000);

      expect(item(900)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'item 20' })).toBeNull();
    });

    it('still draws the end when a shorter layout leaves it scrolled too far', async () => {
      const { scrollTo: scroll, show } = await renderGrid();
      await scroll(8000);

      await show(list(numbers(0, 180)));

      expect(item(179)).toBeInTheDocument();
    });

    it('names each section by its title, also once that is scrolled away', async () => {
      const { scrollTo: scroll } = await renderGrid([
        { id: 'a b', title: 'Recent', note: 'This room', items: [1, 2] },
        { id: 'c', title: 'Smileys', items: numbers(3, 1000) },
      ]);

      const recent = screen.getByRole('group', { name: 'Recent' });
      expect(recent).toHaveAccessibleDescription('This room');
      expect(recent).toContainElement(item(2));
      expect(screen.getByText('Smileys')).toBeVisible();
      // The page around the picker decides which heading levels there are.
      expect(screen.queryByRole('heading')).toBeNull();

      await scroll(2000);
      expect(screen.getByRole('group', { name: 'Smileys' })).toContainElement(
        item(450),
      );
    });

    it('keeps the title of the top section in view, once', async () => {
      const { element, scrollTo: scroll } = await renderGrid([
        { id: 'a', title: 'A', note: 'All rooms', items: numbers(0, 180) },
        { id: 'b', title: 'B', items: numbers(180, 900) },
      ]);
      const pinned = () =>
        element.querySelector('.picker-grid__pinned')?.textContent ?? null;
      expect(pinned()).toBeNull();

      await scroll(1);
      expect(pinned()).toBe('AAll rooms');
      const startOfB = HEADING + 20 * CELL;
      await scroll(startOfB - 10);
      expect(element.querySelector('.picker-grid__pinned > *')).toHaveStyle({
        transform: `translateY(${10 - HEADING}px)`,
      });
      await scroll(startOfB);
      expect(pinned()).toBeNull();
      await scroll(startOfB + 1);
      expect(pinned()).toBe('B');
    });

    it('keeps no title in view where it would hide most of the cells', async () => {
      vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(
        4 * HEADING,
      );
      const { element, scrollTo: scroll } = await renderGrid([
        { id: 'a', title: 'A', items: numbers(0, 180) },
      ]);

      await scroll(200);

      expect(element.querySelector('.picker-grid__pinned')).toBeNull();
    });

    it('keeps a long credit in view after the last of its cells', async () => {
      const credit = { text: 'By Someone', height: 900 };
      const { scrollTo: scroll } = await renderGrid([
        { id: 'a', title: 'A', items: [0] },
        { id: 'b', title: 'B', items: numbers(1, 9), credit },
        { id: 'c', title: 'C', items: numbers(20, 400) },
      ]);

      await scroll(2 * (HEADING + CELL) + 500);

      expect(screen.getByText('By Someone')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'item 8' })).toBeNull();
    });

    it('makes no group of a section without a heading', async () => {
      await renderGrid();

      expect(screen.queryByRole('group')).toBeNull();
    });

    it('reports its width once, and again when it changes', async () => {
      const { host } = await renderGrid();
      observers.forEach((observer) => observer.resize());
      expect(host.widths).toEqual([WIDTH]);

      vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(300);
      observers.forEach((observer) => observer.resize());
      expect(host.widths).toEqual([WIDTH, 300]);
    });

    it('keeps its width while it is hidden', async () => {
      const { host } = await renderGrid();

      vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(0);
      observers.forEach((observer) => observer.resize());

      expect(host.widths).toEqual([WIDTH]);
    });

    it('measures once where there is no ResizeObserver', async () => {
      Reflect.deleteProperty(globalThis, 'ResizeObserver');

      const { host } = await renderGrid();

      expect(host.widths).toEqual([WIDTH]);
    });

    it('stops watching its size when it is destroyed', async () => {
      const { fixture } = await render(HostComponent);
      await fixture.whenStable();

      fixture.destroy();

      expect(observers).toHaveLength(1);
      expect(observers[0].disconnect).toHaveBeenCalled();
    });
  });

  describe('keyboard', () => {
    it('has one Tab stop and moves it with the arrows', async () => {
      const { press } = await renderGrid();
      expect(tabStops()).toEqual([item(0)]);

      item(0).focus();
      await press('ArrowRight');
      expect(item(1)).toHaveFocus();
      expect(tabStops()).toEqual([item(1)]);

      await press('ArrowDown');
      expect(item(10)).toHaveFocus();
    });

    it('leaves keys it does not use, and combinations, alone', async () => {
      await renderGrid();
      item(0).focus();

      expect(fireEvent.keyDown(item(0), { key: 'a' })).toBe(true);
      expect(
        fireEvent.keyDown(item(0), { key: 'ArrowRight', altKey: true }),
      ).toBe(true);
      expect(fireEvent.keyDown(item(0), { key: 'ArrowRight' })).toBe(false);
    });

    it('scrolls to a target that was not drawn yet and focuses it', async () => {
      const { element, press } = await renderGrid();
      item(0).focus();

      await press('PageDown', 'PageDown', 'PageDown');

      expect(item(270)).toHaveFocus();
      expect(element.scrollTop).toBe(31 * CELL - HEIGHT);

      await press('PageUp', 'PageUp', 'PageUp');
      expect(item(0)).toHaveFocus();
      expect(element.scrollTop).toBe(0);
    });

    it('goes to the last item with Ctrl+End and to the first with Ctrl+Home', async () => {
      const { element, settle } = await renderGrid();
      item(3).focus();

      expect(fireEvent.keyDown(item(3), { key: 'End', ctrlKey: true })).toBe(
        false,
      );
      await settle();
      expect(item(1899)).toHaveFocus();
      expect(tabStops()).toEqual([item(1899)]);
      expect(element.scrollTop).toBe(212 * CELL - HEIGHT);

      expect(
        fireEvent.keyDown(item(1899), { key: 'Home', ctrlKey: true }),
      ).toBe(false);
      await settle();
      expect(item(0)).toHaveFocus();
      expect(element.scrollTop).toBe(0);

      expect(
        fireEvent.keyDown(item(0), { key: 'ArrowRight', ctrlKey: true }),
      ).toBe(true);
    });

    it('keeps the Tab stop drawn when it is scrolled away', async () => {
      const { scrollTo: scroll } = await renderGrid();
      item(3).focus();

      await scroll(4000);

      expect(item(3)).toHaveFocus();
      expect(tabStops()).toEqual([item(3)]);
    });

    // Up to 54 scroll steps, each redrawn: a second here, several on a busy CI machine.
    it.each([100, 200, 300, 400])(
      'keeps focus while its section scrolls by in steps of %i',
      async (step) => {
        const { scrollTo: scroll } = await renderGrid([
          { id: 'a', title: 'A', items: numbers(0, 180) },
          { id: 'b', title: 'B', items: numbers(180, 360) },
          { id: 'c', title: 'C', items: numbers(360, 900) },
        ]);
        item(0).focus();
        await scroll(700);
        item(200).focus();

        for (let top = 700; top <= 3000; top += step) {
          await scroll(top);
          expect(item(200)).toHaveFocus();
        }
        for (let top = 3000; top >= 0; top -= step) {
          await scroll(top);
          expect(item(200)).toHaveFocus();
        }
      },
      30_000,
    );

    it('keeps focus when a jump passes the focused item', async () => {
      const { host, scrollTo: scroll } = await renderGrid();
      await scroll(4000);
      item(900).focus();
      await scroll(0);

      await scroll(7000);

      expect(item(900)).toHaveFocus();
      expect(host.active).toBe(900);
    });

    it('takes no focus while it scrolls', async () => {
      const { scrollTo: scroll } = await renderGrid();
      await scroll(4000);
      item(900).focus();
      const before = screen.getByRole('button', { name: 'before' });
      before.focus();

      await scroll(0);
      await scroll(7000);

      expect(before).toHaveFocus();
    });

    it('shows the heading again when the first row is reached', async () => {
      const {
        element,
        press,
        scrollTo: scroll,
      } = await renderGrid([
        { id: 'a', title: 'A', items: numbers(0, 180) },
        { id: 'b', title: 'B', items: numbers(180, 900) },
      ]);
      item(9).focus();
      await scroll(60);
      await press('ArrowUp');
      expect(item(0)).toHaveFocus();
      expect(element.scrollTop).toBe(0);

      await scroll(900);
      item(189).focus();
      await press('ArrowUp');
      expect(item(180)).toHaveFocus();
      expect(element.scrollTop).toBe(HEADING + 20 * CELL);
    });

    it('scrolls a row clear of the title that stays in view', async () => {
      const {
        element,
        press,
        scrollTo: scroll,
      } = await renderGrid([{ id: 'a', title: 'A', items: numbers(0, 180) }]);
      await scroll(10 * CELL);
      item(99).focus();

      await press('ArrowUp');

      expect(item(90)).toHaveFocus();
      expect(element.scrollTop).toBe(10 * CELL);

      await press('ArrowUp');
      expect(element.scrollTop).toBe(9 * CELL);
    });

    it('leaves no row unseen under that title when it pages', async () => {
      const {
        element,
        press,
        scrollTo: scroll,
      } = await renderGrid([{ id: 'a', title: 'A', items: numbers(0, 900) }]);
      await scroll(HEADING + 10 * CELL);
      item(171).focus(); // Ends at the bottom edge.
      const seenUntil = element.scrollTop + HEIGHT;

      await press('PageDown');

      expect(element.scrollTop + HEADING).toBeLessThanOrEqual(seenUntil);
    });

    it('shows the credit when the last row is reached', async () => {
      const credit = { text: 'By Someone', height: 50 };
      const {
        element,
        press,
        scrollTo: scroll,
      } = await renderGrid([
        { id: 'a', title: 'A', items: numbers(0, 180), credit },
      ]);
      await scroll(300);
      item(162).focus();

      await press('ArrowDown');

      expect(item(171)).toHaveFocus();
      expect(element.scrollTop).toBe(HEADING + 20 * CELL + 50 - HEIGHT);
    });

    it('picks with a native button, so a click, Enter and Space all work', async () => {
      const { host } = await renderGrid();
      expect(item(4)).toHaveAttribute('type', 'button');

      expect(fireEvent.keyDown(item(4), { key: 'Enter' })).toBe(true);
      expect(fireEvent.keyDown(item(4), { key: ' ' })).toBe(true);
      fireEvent.click(item(4));

      expect(host.picks).toEqual([4]);
    });

    it('reaches the trailing cell, whose control takes the Tab stop', async () => {
      const { host, press } = await renderGrid([
        { id: 'mine', title: 'Mine', items: [0, 1], trailing: true },
      ]);
      const add = screen.getByRole('button', { name: 'Add' });
      expect(add.tabIndex).toBe(-1);

      item(1).focus();
      await press('ArrowRight');

      expect(add).toHaveFocus();
      expect(tabStops()).toEqual([add]);
      expect(host.active).toBeNull();
      expect(add.parentElement?.closest('button')).toBeNull();

      await press('ArrowLeft');
      expect(item(1)).toHaveFocus();
    });

    it('starts at the top when it is asked to take focus', async () => {
      const { host, element, scrollTo: scroll, settle } = await renderGrid();
      item(5).focus();
      await scroll(4000);

      host.grid().focusFirst();
      await settle();

      expect(item(0)).toHaveFocus();
      expect(element.scrollTop).toBe(0);
    });

    it('returns to the top and the first item on reset, without taking focus', async () => {
      const { host, element, scrollTo: scroll, settle } = await renderGrid();
      item(5).focus();
      screen.getByRole('button', { name: 'before' }).focus();
      await scroll(4000);

      host.grid().reset();
      await settle();

      expect(element.scrollTop).toBe(0);
      expect(tabStops()).toEqual([item(0)]);
      expect(screen.getByRole('button', { name: 'before' })).toHaveFocus();
    });
  });

  describe('when it is sent elsewhere with focus on a far item', () => {
    it('moves focus to the first item on reset', async () => {
      const { host, scrollTo: scroll, settle } = await renderGrid();
      await scroll(4000);
      item(900).focus();

      host.grid().reset();
      await settle();

      expect(item(0)).toHaveFocus();
    });

    it('moves focus to the first item of the section', async () => {
      const {
        host,
        scrollTo: scroll,
        settle,
      } = await renderGrid([
        { id: 'a', title: 'A', items: numbers(0, 900) },
        { id: 'b', title: 'B', items: numbers(900, 1900) },
      ]);
      await scroll(2000);
      item(450).focus();

      host.grid().scrollToSection('b');
      await settle();

      expect(item(900)).toHaveFocus();
    });
  });

  describe('a control beside the cell', () => {
    const touch = { pointerType: 'touch', clientX: 10, clientY: 10 };
    const star = (n: number) =>
      screen.getByRole('button', { name: `star ${n}` });

    async function renderWithStars() {
      const grid = await renderGrid(list(numbers(0, 20)));
      grid.host.withStar.set(true);
      await grid.settle();
      return grid;
    }

    it('follows the button instead of being inside it', async () => {
      await renderWithStars();

      expect(item(2).nextElementSibling).toBe(star(2));
      expect(tabStops()).toEqual([item(0)]);
    });

    it('keeps the cell highlighted', async () => {
      const { host, settle } = await renderWithStars();
      fireEvent.pointerMove(item(2));
      await settle();

      fireEvent.pointerOut(item(2), { relatedTarget: star(2) });
      await settle();
      expect(host.active).toBe(2);

      fireEvent.pointerMove(star(2));
      await settle();
      expect(host.active).toBe(2);

      fireEvent.pointerOut(star(2), { relatedTarget: document.body });
      await settle();
      expect(host.active).toBeNull();
    });

    it('neither picks nor opens the menu when it is pressed', async () => {
      const { host } = await renderWithStars();
      vi.useFakeTimers(TIMERS);

      fireEvent.pointerDown(star(2), touch);
      vi.advanceTimersByTime(1000);
      fireEvent.contextMenu(star(2));
      fireEvent.pointerUp(star(2), touch);
      fireEvent.click(star(2));

      expect(host.stars).toEqual([2]);
      expect(host.picks).toEqual([]);
      expect(host.menus).toEqual([]);
    });

    it('keeps focus when its cell moves, and gives it to a cell when that goes', async () => {
      const { show } = await renderWithStars();
      await show(list([0, 1, 2]));
      star(2).focus();

      await show(list([2, 1, 0]));
      expect(star(2)).toHaveFocus();
      await show(list([0, 1, 2]));
      expect(star(2)).toHaveFocus();

      await show(list([0, 1]));
      expect(item(1)).toHaveFocus();
    });

    it('gives the arrow keys back to the cells', async () => {
      const { press } = await renderWithStars();
      star(2).focus();

      await press('ArrowRight');

      expect(item(3)).toHaveFocus();
    });
  });

  describe('when the items change', () => {
    it('keeps focus on the same item when items are added before it', async () => {
      const { show } = await renderGrid(list(numbers(0, 50)));
      item(5).focus();

      await show(list([99, ...numbers(0, 50)]));

      expect(item(5)).toHaveFocus();
      expect(tabStops()).toEqual([item(5)]);
    });

    it('tells the same item in two sections apart', async () => {
      const recent = { id: 'recent', title: 'Recent' };
      const all = { id: 'all', title: 'All', items: numbers(0, 20) };
      const { show } = await renderGrid([{ ...recent, items: [7] }, all]);
      const [, second] = screen.getAllByRole('button', { name: 'item 7' });
      second.focus();

      await show([{ ...recent, items: [8, 7] }, all]);

      expect(second).toHaveFocus();
      expect(tabStops()).toEqual([second]);
    });

    it('moves focus to the nearest item when the focused one goes', async () => {
      const { show } = await renderGrid(list(numbers(0, 6)));
      item(5).focus();

      await show(list(numbers(0, 5)));

      expect(item(4)).toHaveFocus();
      expect(tabStops()).toEqual([item(4)]);
    });

    it('moves only the Tab stop when focus is elsewhere', async () => {
      const { show } = await renderGrid(list(numbers(0, 6)));
      item(2).focus();
      screen.getByRole('button', { name: 'before' }).focus();

      await show(list([0, 1, 3, 4]));

      expect(tabStops()).toEqual([item(3)]);
      expect(screen.getByRole('button', { name: 'before' })).toHaveFocus();
    });

    it('keeps the first item as Tab stop until the grid is used', async () => {
      const { show } = await renderGrid(list(numbers(1, 50)));

      await show(list(numbers(0, 50)));

      expect(tabStops()).toEqual([item(0)]);
    });
  });

  describe('the highlighted item', () => {
    it('follows the pointer and falls back to focus', async () => {
      const { host, settle } = await renderGrid();

      fireEvent.pointerMove(item(3));
      await settle();
      expect(host.active).toBe(3);

      fireEvent.pointerOut(item(3));
      await settle();
      expect(host.active).toBeNull();

      item(1).focus();
      await settle();
      fireEvent.pointerMove(item(3));
      await settle();
      expect(host.active).toBe(3);
      fireEvent.pointerOut(item(3));
      await settle();
      expect(host.active).toBe(1);

      item(1).blur();
      await settle();
      expect(host.active).toBeNull();
    });

    it('draws nothing again while the pointer moves within a cell', async () => {
      const { host, settle } = await renderGrid();
      fireEvent.pointerMove(item(3));
      await settle();
      host.labelOf.mockClear();

      fireEvent.pointerMove(item(3), { clientX: 1 });
      await settle();

      expect(host.active).toBe(3);
      expect(host.labelOf).not.toHaveBeenCalled();
    });

    it('is nothing once the item is gone', async () => {
      const { host, show, settle } = await renderGrid(list([1, 2]));
      fireEvent.pointerMove(item(2));
      await settle();
      expect(host.active).toBe(2);

      await show(list([1]));

      expect(host.active).toBeNull();
    });
  });

  describe('the menu', () => {
    const touch = { pointerType: 'touch', clientX: 10, clientY: 10 };

    it('comes from a right click, each time', async () => {
      const { host } = await renderGrid();

      fireEvent.pointerDown(item(2), { button: 2 });
      expect(fireEvent.contextMenu(item(2))).toBe(false);
      fireEvent.pointerDown(item(2), { button: 2 });
      fireEvent.contextMenu(item(2));

      expect(host.menus.map((menu) => menu.item)).toEqual([2, 2]);
      expect(host.menus[0].button).toBe(item(2));
      expect(host.picks).toEqual([]);
    });

    it.each([{ key: 'ContextMenu' }, { key: 'F10', shiftKey: true }])(
      'comes once from the keyboard: $key',
      async (key) => {
        const { host } = await renderGrid();
        item(2).focus();

        expect(fireEvent.keyDown(item(2), key)).toBe(false);
        fireEvent.keyDown(item(2), { ...key, repeat: true });
        fireEvent.contextMenu(item(2));

        expect(host.menus.map((menu) => menu.item)).toEqual([2]);
      },
    );

    it('comes once from a long press, which does not pick', async () => {
      const { host } = await renderGrid();
      vi.useFakeTimers(TIMERS);

      fireEvent.pointerDown(item(2), touch);
      vi.advanceTimersByTime(449);
      expect(host.menus).toEqual([]);
      vi.advanceTimersByTime(1);
      fireEvent.contextMenu(item(2));
      fireEvent.pointerUp(item(2), touch);
      fireEvent.click(item(2));

      expect(host.menus.map((menu) => menu.item)).toEqual([2]);
      expect(host.picks).toEqual([]);

      fireEvent.pointerDown(item(2), touch);
      fireEvent.pointerUp(item(2), touch);
      fireEvent.click(item(2));
      expect(host.picks).toEqual([2]);
    });

    it('comes once when the system notices the long press first', async () => {
      const { host } = await renderGrid();
      vi.useFakeTimers(TIMERS);

      fireEvent.pointerDown(item(2), touch);
      vi.advanceTimersByTime(300);
      fireEvent.contextMenu(item(2));
      vi.advanceTimersByTime(1000);
      fireEvent.pointerUp(item(2), touch);
      fireEvent.click(item(2));

      expect(host.menus).toHaveLength(1);
      expect(host.picks).toEqual([]);
    });

    it('lets Enter pick after a long press that no click followed', async () => {
      const { host } = await renderGrid();
      fireEvent.pointerDown(item(2), touch);
      fireEvent.contextMenu(item(2));

      fireEvent.keyDown(item(2), { key: 'Enter' });
      fireEvent.click(item(2));

      expect(host.picks).toEqual([2]);
    });

    it.each([
      [
        'moves',
        () => fireEvent.pointerMove(item(2), { ...touch, clientY: 21 }),
      ],
      ['lifts', () => fireEvent.pointerUp(item(2), touch)],
      ['starts to scroll', () => fireEvent.pointerCancel(item(2), touch)],
      [
        'is joined by another',
        () => fireEvent.pointerDown(item(3), { ...touch, isPrimary: false }),
      ],
    ])('stays away when the finger %s', async (_, interrupt) => {
      const { host } = await renderGrid();
      vi.useFakeTimers(TIMERS);

      fireEvent.pointerDown(item(2), touch);
      fireEvent.pointerMove(item(2), { ...touch, clientY: 20 });
      interrupt();
      vi.advanceTimersByTime(1000);

      expect(host.menus).toEqual([]);
    });

    it('takes a right click or a click after the key as a new gesture', async () => {
      const { host } = await renderGrid();

      fireEvent.keyDown(item(2), { key: 'ContextMenu' });
      fireEvent.pointerDown(item(3), { button: 2 });
      fireEvent.contextMenu(item(3));
      expect(host.menus.map((menu) => menu.item)).toEqual([2, 3]);

      // A screen reader clicks without a pointer or a key.
      fireEvent.keyDown(item(2), { key: 'ContextMenu' });
      fireEvent.click(item(2));
      expect(host.picks).toEqual([2]);
    });

    it('stays away when the grid is gone before the press is long enough', async () => {
      const { fixture } = await render(HostComponent);
      await fixture.whenStable();
      vi.useFakeTimers(TIMERS);
      fireEvent.pointerDown(item(2), touch);

      // Angular warns about an output that emits after its component is destroyed.
      const warn = vi.spyOn(console, 'warn').mockReturnValue();

      fixture.destroy();
      vi.advanceTimersByTime(1000);

      expect(warn).not.toHaveBeenCalled();
    });

    it('leaves a slow tap on an item without one to pick it', async () => {
      const { host } = await renderGrid();
      vi.useFakeTimers(TIMERS);

      fireEvent.pointerDown(item(7), touch);
      vi.advanceTimersByTime(1000);
      // The browser's own menu stays away too.
      expect(fireEvent.contextMenu(item(7))).toBe(false);
      fireEvent.pointerUp(item(7), touch);
      fireEvent.click(item(7));

      expect(host.menus).toEqual([]);
      expect(host.picks).toEqual([7]);
    });

    it('is for the pressed item, wherever a new layout puts it', async () => {
      const { host, show } = await renderGrid(list([1, 2, 3]));
      const pressed = item(3);
      fireEvent.pointerDown(pressed, touch);

      await show(list([3, 1, 2]));

      await expect
        .poll(() => host.menus)
        .toEqual([{ item: 3, button: pressed }]);
    });

    it('stays away when the pressed item is gone', async () => {
      const { host, show } = await renderGrid(list([1, 2, 3]));
      fireEvent.pointerDown(item(2), touch);

      await show(list([1, 3]));
      await new Promise((resolve) => setTimeout(resolve, 500));

      expect(host.menus).toEqual([]);
    });

    it('ignores a mouse button held down', async () => {
      const { host } = await renderGrid();
      vi.useFakeTimers(TIMERS);

      fireEvent.pointerDown(item(2));
      vi.advanceTimersByTime(1000);

      expect(host.menus).toEqual([]);
    });

    it('is left to the browser on the trailing cell', async () => {
      const { host } = await renderGrid([
        { id: 'mine', title: '', items: [], trailing: true },
      ]);
      const add = screen.getByRole('button', { name: 'Add' });

      expect(fireEvent.contextMenu(add)).toBe(true);
      expect(fireEvent.keyDown(add, { key: 'ContextMenu' })).toBe(true);
      expect(host.menus).toEqual([]);
    });
  });

  describe('the end', () => {
    it('is reported once per layout', async () => {
      const { host, scrollTo: scroll, show } = await renderGrid();
      const height = host.layout().height;
      await scroll(height - HEIGHT - 401);
      expect(host.nearEnds).toBe(0);

      await scroll(height - HEIGHT - 400);
      await scroll(0);
      await scroll(height);
      expect(host.nearEnds).toBe(1);

      await show(list(numbers(0, 1901)));
      expect(host.nearEnds).toBe(2);
    });

    it('is reported when the content is shorter than the grid', async () => {
      const { host } = await renderGrid(list([1, 2, 3]));

      expect(host.nearEnds).toBe(1);
    });

    it('is not reported while there is nothing to show', async () => {
      const { host } = await renderGrid([]);

      expect(host.nearEnds).toBe(0);
    });
  });

  describe('sections', () => {
    const sections = [
      { id: 'recent', title: 'Recent', items: numbers(0, 18) },
      { id: 'people', title: 'People', items: numbers(18, 900) },
      { id: 'flags', title: 'Flags', items: numbers(900, 1900) },
    ];
    const peopleTop = HEADING + 2 * CELL;

    it('reports the one at the top, on change only', async () => {
      const { host, scrollTo: scroll } = await renderGrid(sections);
      host.shownSections.length = 0;

      await scroll(peopleTop - 2);
      expect(host.shownSections).toEqual([]);

      await scroll(peopleTop);
      await scroll(peopleTop + 300);
      await scroll(0);
      expect(host.shownSections).toEqual(['people', 'recent']);
    });

    it.each([
      [false, 'smooth'],
      [true, 'auto'],
    ])(
      'scrolls to a heading (reduced motion: %s)',
      async (reduced, behavior) => {
        const { host, settle } = await renderGrid(sections);
        globalThis.matchMedia = (query) => ({
          ...realMatchMedia(query),
          matches: reduced,
        });

        host.grid().scrollToSection('people');
        await settle();

        expect(scrollTo).toHaveBeenCalledWith({ top: peopleTop, behavior });
        expect(tabStops()).toEqual([item(18)]);
      },
    );

    it('ignores a section that is not there', async () => {
      const { host } = await renderGrid(sections);

      host.grid().scrollToSection('objects');

      expect(scrollTo).not.toHaveBeenCalled();
    });
  });
});
