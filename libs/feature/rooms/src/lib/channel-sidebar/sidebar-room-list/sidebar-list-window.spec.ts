import { ElementRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { PendingInvite } from '@trinity/data-access/room-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SidebarListWindow } from './sidebar-list-window';
import type { SidebarItem } from './sidebar-room-list.component';

/** The controllable ResizeObserver from src/test-setup.ts. */
interface TestResizeObserver {
  readonly observed: Set<Element>;
  emit(entries: ResizeObserverEntry[]): void;
}

const ROW_PX = 52;
const VIEWPORT_PX = 520;

function observerOf(element: Element): TestResizeObserver {
  const found = (
    ResizeObserver as unknown as { instances: TestResizeObserver[] }
  ).instances.find((observer) => observer.observed.has(element));
  if (!found) throw new Error('element is not observed');
  return found;
}

function rooms(count: number): SidebarItem[] {
  return Array.from(
    { length: count },
    (_, i) => ({ kind: 'room', key: `room${i}` }) as SidebarItem,
  );
}

/** A rendered line: a room row's host has no box, so its first child is what gets measured. */
function line(key: string, kind: 'room' | 'label' = 'room') {
  const host = document.createElement(
    kind === 'room' ? 'trn-sidebar-room-row' : 'div',
  );
  host.setAttribute('data-sidebar-key', key);
  const box =
    kind === 'room' ? host.appendChild(document.createElement('a')) : host;
  return { host: new ElementRef<Element>(host), box };
}

function resized(box: Element, height: number): ResizeObserverEntry {
  return {
    target: box,
    borderBoxSize: [{ blockSize: height }],
  } as unknown as ResizeObserverEntry;
}

function setup(items: SidebarItem[], viewportPx = VIEWPORT_PX) {
  const element = document.createElement('div');
  Object.defineProperty(element, 'clientHeight', { value: viewportPx });
  const spacer = document.createElement('div');
  const list = signal<readonly SidebarItem[]>(items);
  const scroller = signal<HTMLElement | null>(element);
  const invites = signal<readonly PendingInvite[]>([]);
  const hosts = signal<readonly ElementRef<Element>[]>([]);
  const listWindow = TestBed.runInInjectionContext(
    () =>
      new SidebarListWindow(
        list,
        scroller,
        invites,
        signal(new ElementRef(spacer)),
        hosts,
      ),
  );
  TestBed.tick();
  return {
    listWindow,
    element,
    scroller,
    invites,
    hosts,
    keys: () => listWindow.windowedItems().map((item) => item.key),
    scrollTo: (top: number) => {
      element.scrollTop = top;
      element.dispatchEvent(new Event('scroll'));
    },
    /** Put the windowed lines `px` below the scroller's top, as invites above them do. */
    pushLinesDown: (px: number) => {
      spacer.getBoundingClientRect = () => ({ top: px }) as DOMRect;
    },
    render: (...lines: { host: ElementRef<Element> }[]) => {
      hosts.set(lines.map(({ host }) => host));
      TestBed.tick();
    },
  };
}

describe('SidebarListWindow', () => {
  // As in a browser without scroll anchoring, where the list moves the scroller itself.
  beforeEach(() => {
    vi.spyOn(CSS, 'supports').mockReturnValue(false);
  });
  afterEach(() => vi.restoreAllMocks());

  it('renders every line of a short list', () => {
    const { listWindow } = setup(rooms(80));

    expect(listWindow.windowedItems()).toHaveLength(80);
    expect(listWindow.topPad()).toBe(0);
    expect(listWindow.bottomPad()).toBe(0);
  });

  it('renders every line until there is a scroller with a height', () => {
    const unsized = setup(rooms(200), 0);
    expect(unsized.listWindow.windowedItems()).toHaveLength(200);

    const detached = setup(rooms(200));
    detached.scroller.set(null);
    expect(detached.listWindow.windowedItems()).toHaveLength(200);
  });

  it('renders only the lines near the viewport of a long list, padding the rest', () => {
    const { listWindow, keys } = setup(rooms(200));

    const rendered = keys();
    expect(rendered[0]).toBe('room0');
    expect(rendered.length).toBeGreaterThanOrEqual(VIEWPORT_PX / ROW_PX);
    expect(rendered.length).toBeLessThan(40);
    expect(listWindow.topPad()).toBe(0);
    expect(listWindow.bottomPad()).toBe((200 - rendered.length) * ROW_PX);
  });

  it('follows the scroller', () => {
    const { listWindow, keys, scrollTo } = setup(rooms(200));

    scrollTo(100 * ROW_PX);

    const rendered = keys();
    expect(rendered).toContain('room100');
    expect(rendered).not.toContain('room0');
    expect(
      listWindow.topPad() + listWindow.bottomPad() + rendered.length * ROW_PX,
    ).toBe(200 * ROW_PX);
  });

  it('stops following a scroller it was taken from', () => {
    const { keys, scrollTo, scroller } = setup(rooms(200));
    const second = document.createElement('div');
    Object.defineProperty(second, 'clientHeight', { value: VIEWPORT_PX });
    scroller.set(second);
    TestBed.tick();

    scrollTo(100 * ROW_PX);

    expect(keys()[0]).toBe('room0');
  });

  it('counts the scroll from where the lines start, below the invites', () => {
    const plain = setup(rooms(200));
    plain.scrollTo(100 * ROW_PX);

    const withInvites = setup(rooms(200));
    withInvites.pushLinesDown(300);
    withInvites.invites.set([{} as PendingInvite]);
    TestBed.tick();
    withInvites.scrollTo(100 * ROW_PX + 300);

    expect(withInvites.keys()).toEqual(plain.keys());
  });

  it('sizes the lines not rendered yet like the room rows it measured', () => {
    const { listWindow, render, keys } = setup([
      { kind: 'category', key: 'category:favourites', labelKey: 'favourites' },
      ...rooms(200),
    ]);
    const label = line('category:favourites', 'label');
    const first = line('room0');
    const second = line('room1');
    render(label, first, second);
    observerOf(label.box).emit([resized(label.box, 20)]);
    // A label's height says nothing about the room rows still to render.
    expect(listWindow.bottomPad()).toBe((201 - keys().length) * ROW_PX);

    observerOf(first.box).emit([
      resized(first.box, 2 * ROW_PX),
      resized(second.box, 2 * ROW_PX),
    ]);
    expect(listWindow.bottomPad()).toBe((201 - keys().length) * 2 * ROW_PX);
  });

  it('sizes unrendered lines from rows keyed by a full room id', () => {
    const { listWindow, render, keys } = setup(
      Array.from(
        { length: 200 },
        (_, i) => ({ kind: 'room', key: `!room${i}:hs` }) as SidebarItem,
      ),
    );
    const first = line('!room0:hs');
    render(first);

    observerOf(first.box).emit([resized(first.box, 2 * ROW_PX)]);
    expect(listWindow.bottomPad()).toBe((200 - keys().length) * 2 * ROW_PX);
  });

  it('keeps the visible lines still when a line above them grows', () => {
    const { element, scrollTo, render } = setup(rooms(200));
    scrollTo(100 * ROW_PX);
    const above = line('room95');
    render(above);

    // The lines above not measured yet are now sized like it, and the fold follows them.
    observerOf(above.box).emit([resized(above.box, ROW_PX + 48)]);
    // The scroller only moves once the pads have rendered at their new height.
    expect(element.scrollTop).toBe(100 * ROW_PX);
    TestBed.tick();
    expect(element.scrollTop).toBe(100 * (ROW_PX + 48));

    // The same height again is no change.
    observerOf(above.box).emit([resized(above.box, ROW_PX + 48)]);
    TestBed.tick();
    expect(element.scrollTop).toBe(100 * (ROW_PX + 48));
  });

  it('keeps the line at the fold when a visible line changes the estimate', () => {
    const { element, scrollTo, render, keys } = setup(rooms(200));
    scrollTo(100 * ROW_PX + 10);
    const visible = line('room102');
    render(visible);

    observerOf(visible.box).emit([resized(visible.box, 36)]);
    // The same lines stay rendered before the scroller has moved, and after.
    expect(keys()).toContain('room100');
    TestBed.tick();

    expect(element.scrollTop).toBe(100 * 36 + 10);
    expect(keys()).toContain('room100');
  });

  it('leaves the scroller to a browser that anchors it, keeping the same lines rendered', () => {
    vi.spyOn(CSS, 'supports').mockReturnValue(true);
    const { element, scrollTo, render, keys } = setup(rooms(200));
    scrollTo(100 * ROW_PX + 10);
    const visible = line('room102');
    render(visible);

    observerOf(visible.box).emit([resized(visible.box, 36)]);
    TestBed.tick();

    expect(element.scrollTop).toBe(100 * ROW_PX + 10);
    expect(keys()).toContain('room100');
    expect(keys()).not.toContain('room150');
  });

  it('lands on the last of two measurements made before one render', () => {
    const { element, scrollTo, render } = setup(rooms(200));
    scrollTo(100 * ROW_PX);
    const first = line('room101');
    const second = line('room102');
    render(first, second);

    observerOf(first.box).emit([resized(first.box, 40)]);
    observerOf(second.box).emit([resized(second.box, 32)]);
    TestBed.tick();

    expect(element.scrollTop).toBe(100 * 36);
  });

  it('does not scroll when a label below the fold grows', () => {
    const { element, scrollTo, render } = setup([
      ...rooms(105),
      {
        kind: 'category',
        key: 'category:low-priority',
        labelKey: 'lowPriority',
      },
    ]);
    scrollTo(100 * ROW_PX);
    const below = line('category:low-priority', 'label');
    render(below);

    observerOf(below.box).emit([resized(below.box, ROW_PX + 48)]);

    expect(element.scrollTop).toBe(100 * ROW_PX);
  });

  it('ignores a line reported without a height', () => {
    const { listWindow, render } = setup(rooms(200));
    const first = line('room0');
    render(first);
    const before = listWindow.bottomPad();

    observerOf(first.box).emit([resized(first.box, 0)]);

    expect(listWindow.bottomPad()).toBe(before);
  });

  it('measures only the lines that are rendered', () => {
    const { render } = setup(rooms(200));
    const first = line('room0');
    const second = line('room1');
    const unkeyed = {
      host: new ElementRef<Element>(document.createElement('div')),
    };
    render(first, second, unkeyed);
    const observer = observerOf(first.box);
    expect(observer.observed.has(unkeyed.host.nativeElement)).toBe(false);

    render(second);
    expect([...observer.observed]).toEqual([second.box]);

    TestBed.resetTestingModule();
    expect(observer.observed.size).toBe(0);
  });
});
