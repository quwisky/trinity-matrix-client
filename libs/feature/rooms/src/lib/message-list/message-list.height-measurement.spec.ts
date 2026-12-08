import { afterNextRender } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { render } from '@trinity/testing';
import { MockComponent } from 'ng-mocks';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import {
  ConversationRuntime,
  type MessageView,
} from '@trinity/data-access/timeline';
import { MessageComposerComponent } from '../message-composer/message-composer.component';
import { MessageListComponent } from './message-list.component';
import {
  ConversationComposeStub,
  ConversationMessagesStub,
} from '../testing/conversation-timeline.stub';
import { setScrollGeometry } from '../testing/scroll-geometry.stub';
import { provideRoomMessageListCommands } from './message-list-commands';
import { compileMessageListBeforeTests } from '../testing/test-bed';
import {
  EST,
  many,
  msg,
  notAtBottom,
  rect,
  renderList,
  resizeEntry,
  rowObserver,
} from './message-list.spec-harness';

describe('MessageListComponent', () => {
  compileMessageListBeforeTests();

  beforeEach(() => {
    const compose = new ConversationComposeStub();
    TestBed.overrideProvider(ConversationRuntime, {
      useValue: {
        compose,
        messages: new ConversationMessagesStub(compose),
      },
    });
    TestBed.configureTestingModule({
      providers: [provideRoomMessageListCommands()],
    });
    // Suppress the anchoring effect's async scroll writes (they'd assign
    // el.scrollTop, fighting the geometry these tests define); windowing is driven by
    // the scrollTop signal set via onScroll, not the real rAF. The rAF-deferred paths
    // get their own describe below that runs rAF synchronously.
    vi.stubGlobal('requestAnimationFrame', () => 0);
    // Fresh ResizeObserver registry per test (the controllable stub is cumulative).
    (ResizeObserver as unknown as { instances: unknown[] }).instances.length =
      0;
  });

  afterEach(() => vi.unstubAllGlobals());

  // Fire the (controllable) ResizeObserver so onRowsResized actually runs.
  describe('height measurement (ResizeObserver fires)', () => {
    it('measures a row and re-sticks to the bottom while pinned', async () => {
      const { container } = await renderList({ messages: many(200) });

      const scroll = container.querySelector('.scroll') as HTMLElement;
      let st = 0;
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => st,
          set: (v: number) => (st = v),
        },
        scrollHeight: 12_800,
      });
      const row = scroll.querySelector('[data-mid]') as Element;

      // Pinned by default → a measurement re-sticks to the bottom (scrollHeight).
      rowObserver().emit([resizeEntry(row, 120)]);
      expect(st).toBe(12_800);
    });

    it('looks measured rows up by index map instead of scanning the id list', async () => {
      const { container } = await renderList({ messages: many(200) });
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const rows = [...scroll.querySelectorAll('[data-mid]')];
      const scans = vi.spyOn(Array.prototype, 'indexOf');
      try {
        rowObserver().emit(rows.map((row) => resizeEntry(row, 120)));
        const idListScans = scans.mock.instances.filter(
          (list) => (list as unknown[]).length >= 200,
        ).length;
        expect(idListScans).toBe(0);
      } finally {
        scans.mockRestore();
      }
    });

    /**
     * A room just past full, pinned near the top: its pin's scroll event, reported after the next
     * message rendered, has paged history in as a fill, and the reader is pinned with it in flight.
     */
    async function pastFullFill() {
      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
        frames.push(frame);
        return frames.length;
      });
      const runFrames = () => {
        for (const frame of frames.splice(0)) frame(0);
      };
      const { fixture, container } = await renderList({
        messages: many(3),
        canLoadOlder: true,
      });
      const cmp = fixture.componentInstance;
      const scroll = container.querySelector('.scroll') as HTMLElement;
      // `strip` and `older` (the `$older` row) are heights counted only while rendered.
      const view = { st: 0, sh: 605, strip: 0, older: 0 };
      const height = () =>
        view.sh +
        (scroll.querySelector('.load-older') ? view.strip : 0) +
        (scroll.querySelector('[data-mid="$older"]') ? view.older : 0);
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => view.st,
          set: (value: number) =>
            (view.st = Math.max(0, Math.min(value, height() - 498))),
        },
        scrollHeight: height,
        clientHeight: 498,
      });
      runFrames();
      const loadOlder = vi.fn();
      cmp.loadOlder.subscribe(loadOlder);
      const atBottom = () => view.st === view.sh - 498;
      let messages = many(3);
      const arrive = async (message: MessageView, height: number) => {
        messages = [...messages, message];
        view.sh += height;
        fixture.componentRef.setInput('messages', messages);
        fixture.detectChanges();
        await fixture.whenStable();
      };
      const land = async (page: MessageView[], height: number) => {
        messages = [...page, ...messages];
        view.sh += height;
        fixture.componentRef.setInput('loadingOlder', false);
        fixture.componentRef.setInput('messages', messages);
        fixture.detectChanges();
        await fixture.whenStable();
      };

      const newest = scroll.querySelector('[data-mid="$2"]') as Element;
      rowObserver().emit([resizeEntry(newest, 314)]);
      expect(view.st).toBe(107); // pinned, near the top
      await arrive(msg('$3', '@b:hs', 'B', 900_000), 314);
      cmp.onScroll();
      expect(loadOlder).toHaveBeenCalledOnce();
      expect(notAtBottom(cmp)).toBe(false);
      fixture.componentRef.setInput('loadingOlder', true);
      fixture.detectChanges();
      runFrames();
      expect(atBottom()).toBe(true);
      return { fixture, cmp, view, runFrames, atBottom, arrive, land };
    }

    it('keeps a reader pinned while its own pin pages history into a room just past full', async () => {
      const { cmp, runFrames, atBottom, arrive, land } = await pastFullFill();

      cmp.onScroll();
      await arrive(msg('$4', '@b:hs', 'B', 910_000), 314);
      runFrames();
      expect(atBottom()).toBe(true);

      cmp.onScroll();
      await land([msg('$older', '@a:hs', 'A', 1)], EST);
      runFrames();
      expect(atBottom()).toBe(true);
      expect(notAtBottom(cmp)).toBe(false);
    });

    it('leaves a reader who scrolls up during that fill where they are', async () => {
      const { cmp, view, runFrames, atBottom, arrive, land } =
        await pastFullFill();

      view.st = 200;
      cmp.onScroll();
      expect(notAtBottom(cmp)).toBe(true);
      await arrive(msg('$4', '@b:hs', 'B', 910_000), 314);
      runFrames();
      // Held by the history anchor (jsdom has no row geometry, so by distance from the end).
      expect(atBottom()).toBe(false);

      await land([msg('$older', '@a:hs', 'A', 1)], EST);
      runFrames();
      expect(atBottom()).toBe(false);
      expect(notAtBottom(cmp)).toBe(true);
    });

    // The strip renders between the reader's move and its scroll event: it must not push the rows
    // down, and the pin it would have queued for the fill must not undo the move.
    it('leaves a reader who scrolls up as the loading strip appears where they are', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { fixture, cmp, view, runFrames } = await pastFullFill();
      view.strip = 38;

      view.st = 200;
      vi.runOnlyPendingTimers(); // the strip's delay
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.load-older')).not.toBeNull();
      cmp.onScroll();
      runFrames();

      expect(view.st).toBe(238);
      expect(notAtBottom(cmp)).toBe(true);
    });

    // The pin is queued while the reader is still pinned; their scroll is reported before it runs.
    it('drops a pin queued for the fill once the reader has scrolled up', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { fixture, cmp, view, runFrames, atBottom } = await pastFullFill();
      view.strip = 38;
      vi.runOnlyPendingTimers(); // the strip's delay
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.load-older')).not.toBeNull();

      view.st = 200;
      cmp.onScroll();
      runFrames();

      expect(atBottom()).toBe(false);
      expect(view.st).toBe(200);
    });

    // A fast page lands with no strip, ahead of the scroll event of a reader who just moved.
    it('leaves a reader who scrolls up as the fill page lands where they are', async () => {
      const { cmp, view, runFrames, land } = await pastFullFill();
      view.older = EST; // the landing effect runs before the page renders

      view.st = 200;
      await land([msg('$older', '@a:hs', 'A', 1)], 0);
      cmp.onScroll();
      runFrames();

      // Held by the history anchor (jsdom has no row geometry, so by distance from the end).
      expect(view.st).toBe(200 + EST);
      expect(notAtBottom(cmp)).toBe(true);
    });

    it('opens the next room at its bottom when the list moves there during a fill', async () => {
      const { fixture, cmp, view, runFrames, atBottom } = await pastFullFill();

      // The old room's page is still in flight: `loadingOlder` is shared across rooms.
      view.sh = 1200;
      fixture.componentRef.setInput('roomId', '!other:hs');
      fixture.componentRef.setInput('messages', [
        msg('$n0', '@a:hs', 'A', 1),
        msg('$n1', '@a:hs', 'A', 2),
      ]);
      fixture.detectChanges();
      await fixture.whenStable();
      runFrames();

      expect(atBottom()).toBe(true);
      expect(notAtBottom(cmp)).toBe(false);
    });

    // On iOS a correction under a finger is held as a margin; the reader's late scroll event then
    // moves the anchor with them. Counting the move the fill already handed over again shifts it.
    it('counts a move once on iOS when the fill page lands before its scroll event', async () => {
      const ua = vi
        .spyOn(navigator, 'userAgent', 'get')
        .mockReturnValue(
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)',
        );
      onTestFinished(() => ua.mockRestore());
      const { fixture, cmp, view, land } = await pastFullFill();
      const scroll = fixture.nativeElement.querySelector(
        '.scroll',
      ) as HTMLElement;
      const held = () =>
        Number.parseFloat(
          scroll.style.getPropertyValue('--scroll-hold') || '0',
        );
      // The row under the reader: 450px into the rows, below the page once it has rendered.
      const anchorTop = () =>
        450 +
        (scroll.querySelector('[data-mid="$older"]') ? EST : 0) +
        held() -
        view.st;
      const row = scroll.querySelector('[data-mid="$2"]') as HTMLElement;
      row.getBoundingClientRect = () => rect(anchorTop(), anchorTop() + 314);
      const touch = new Event('touchstart', { bubbles: true });
      Object.defineProperty(touch, 'touches', { value: { length: 1 } });
      row.dispatchEvent(touch);

      view.older = EST;
      view.st = 200; // the reader moved; its scroll event is still to come
      const before = anchorTop();
      await land([msg('$older', '@a:hs', 'A', 1)], 0);
      cmp.onScroll();
      expect(held()).toBe(-EST);
      const older = scroll.querySelector('[data-mid="$older"]') as Element;
      rowObserver().emit([resizeEntry(older, 40)]); // drew at its real height: nothing moved

      expect(held()).toBe(-EST);
      expect(anchorTop()).toBe(before);
    });

    it('leaves a reader who scrolls up after an empty fill page where they are', async () => {
      const { fixture, cmp, view, runFrames, arrive } = await pastFullFill();
      // The page brought nothing to show: the messages, and so the effect, stay as they were.
      fixture.componentRef.setInput('loadingOlder', false);
      fixture.detectChanges();
      runFrames();

      view.st = 200;
      cmp.onScroll();
      await arrive(msg('$4', '@b:hs', 'B', 910_000), 314);
      runFrames();
      expect(view.st).toBe(200);
      expect(notAtBottom(cmp)).toBe(true);
    });

    /**
     * A short room the reader is at the bottom of, near enough the top to ask for older
     * history, after one page of 110px has landed above and its anchor restore has been
     * acknowledged. The history anchor is still active (it lasts until the reader scrolls).
     * `below` is extra height the page adds under the anchored row, so the restore leaves the
     * reader that far above the bottom.
     */
    // A thread's root always leads, and its older replies land BELOW it: anchoring on the root
    // would hold it and push the reply being read down by the whole page.
    it('anchors history on the row after a leading row, which history lands below', async () => {
      const lead = msg('$lead', '@a:hs', 'A', 0);
      const { fixture, container } = await render(MessageListComponent, {
        inputs: {
          messages: [lead, ...many(30)],
          canLoadOlder: true,
          leadingRowId: '$lead',
        },
        imports: [MockComponent(MessageComposerComponent)],
      });
      const cmp = fixture.componentInstance;
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const view = { st: 0, sh: 650, prepended: 0 };
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => view.st,
          set: (value: number) =>
            (view.st = Math.max(0, Math.min(value, view.sh - 600))),
        },
        scrollHeight: () => view.sh,
        clientHeight: 600,
      });
      scroll.getBoundingClientRect = () => rect(0);
      // The lead reaches into the viewport first; $0 sits right below it, and the page lands between.
      (
        scroll.querySelector('[data-mid="$lead"]') as HTMLElement
      ).getBoundingClientRect = () => rect(20 - view.st, 20 + EST - view.st);
      const replyTop = () => 20 + EST + view.prepended - view.st;
      (
        scroll.querySelector('[data-mid="$0"]') as HTMLElement
      ).getBoundingClientRect = () => rect(replyTop(), replyTop() + EST);
      view.st = 50; // the bottom, so the pin below moves nothing
      rowObserver().emit([
        resizeEntry(scroll.querySelector('[data-mid="$29"]') as Element, 100),
      ]);
      cmp.onScroll(); // near the top: anchors and asks for history
      fixture.componentRef.setInput('loadingOlder', true);
      fixture.detectChanges();
      const before = replyTop();

      view.prepended = 110;
      view.sh += 110;
      fixture.componentRef.setInput('loadingOlder', false);
      fixture.componentRef.setInput('messages', [
        lead,
        ...['$p0', '$p1', '$p2', '$p3', '$p4'].map((id, i) =>
          msg(id, '@a:hs', 'A', 1 + i),
        ),
        ...many(30),
      ]);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(replyTop()).toBe(before);
    });

    // A programmatic jump to the top (Home, a screen reader) fires its scroll event before the
    // window re-renders, so the rendered rows still sit where the reader was, far below.
    it('anchors history on a row on screen after a long jump to the top', async () => {
      const { fixture, container } = await renderList({
        messages: many(30),
        canLoadOlder: true,
      });
      const cmp = fixture.componentInstance;
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const view = { st: 0, sh: 3700, prepended: 0, stale: 3000 };
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => view.st,
          set: (value: number) =>
            (view.st = Math.max(0, Math.min(value, view.sh - 600))),
        },
        scrollHeight: () => view.sh,
        clientHeight: 600,
      });
      scroll.getBoundingClientRect = () => rect(0);
      const rowTop = (i: number) =>
        40 + i * EST + view.prepended + view.stale - view.st;
      scroll.querySelectorAll('[data-mid]').forEach((row, i) => {
        (row as HTMLElement).getBoundingClientRect = () =>
          rect(rowTop(i), rowTop(i) + EST);
      });
      cmp.onScroll(); // the jump's scroll event, at the top: asks for history
      view.stale = 0; // the window renders the rows of the new position
      fixture.componentRef.setInput('loadingOlder', true);
      fixture.detectChanges();
      await fixture.whenStable();
      const before = rowTop(0);

      view.prepended = 110;
      view.sh += 110;
      fixture.componentRef.setInput('loadingOlder', false);
      fixture.componentRef.setInput('messages', [
        ...['$p0', '$p1', '$p2', '$p3', '$p4'].map((id, i) =>
          msg(id, '@a:hs', 'A', 1 + i),
        ),
        ...many(30),
      ]);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(rowTop(0)).toBe(before);
    });

    // The anchoring effect recaptures when the list moved with no scroll event yet, which it first
    // sees as the page lands: a jump made while history loads. The window still holds the rows of
    // the old position, so the anchor is the row on screen once that render is done.
    it('anchors a row on screen when a jump made while history loads lands with the page', async () => {
      const { fixture, container } = await renderList({
        messages: many(30),
        canLoadOlder: true,
      });
      const cmp = fixture.componentInstance;
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const view = { st: 100, sh: 3700, prepended: 0, stale: 0 };
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => view.st,
          set: (value: number) =>
            (view.st = Math.max(0, Math.min(value, view.sh - 600))),
        },
        scrollHeight: () => view.sh,
        clientHeight: 600,
      });
      scroll.getBoundingClientRect = () => rect(0);
      const rowTop = (i: number) =>
        40 + i * EST + view.prepended + view.stale - view.st;
      scroll.querySelectorAll('[data-mid]').forEach((row, i) => {
        (row as HTMLElement).getBoundingClientRect = () =>
          rect(rowTop(i), rowTop(i) + EST);
      });
      cmp.onScroll(); // near the top: anchors and asks for history
      fixture.componentRef.setInput('loadingOlder', true);
      fixture.detectChanges();
      await fixture.whenStable();

      // The jump, its scroll event still to come, and the page lands in the same frame.
      view.st = 0;
      view.stale = 3000;
      afterNextRender(() => (view.stale = 0), {
        injector: fixture.componentRef.injector,
      });
      view.prepended = 110;
      view.sh += 110;
      fixture.componentRef.setInput('loadingOlder', false);
      fixture.componentRef.setInput('messages', [
        ...['$p0', '$p1', '$p2', '$p3', '$p4'].map((id, i) =>
          msg(id, '@a:hs', 'A', 1 + i),
        ),
        ...many(30),
      ]);
      fixture.detectChanges();
      await fixture.whenStable();

      const anchor = cmp as unknown as {
        prependAnchorId: string;
        prependAnchorOffset: number;
      };
      expect(anchor.prependAnchorId).toBe('$0');
      expect(anchor.prependAnchorOffset).toBe(rowTop(0));
    });

    async function afterHistoryPage(below = 0) {
      const { fixture, container } = await renderList({
        messages: many(30),
        canLoadOlder: true,
      });
      const cmp = fixture.componentInstance;
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const view = { st: 0, sh: 700, prepended: 0 };
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => view.st,
          set: (value: number) =>
            (view.st = Math.max(0, Math.min(value, view.sh - 600))),
        },
        scrollHeight: () => view.sh,
        clientHeight: 600,
      });
      scroll.getBoundingClientRect = () => rect(0);
      // $0 is the first row reaching into the viewport: 40px below its top at scrollTop 100.
      const anchorTop = () => 140 + view.prepended - view.st;
      (
        scroll.querySelector('[data-mid="$0"]') as HTMLElement
      ).getBoundingClientRect = () => rect(anchorTop(), anchorTop() + EST);
      const newest = scroll.querySelector('[data-mid="$29"]') as Element;
      view.st = 100; // already at the bottom, so the pin below moves nothing
      rowObserver().emit([resizeEntry(newest, 100)]); // pinned: scrollTop 100
      cmp.onScroll(); // near the top: anchors $0 and asks for history
      fixture.componentRef.setInput('loadingOlder', true);
      fixture.detectChanges();

      view.prepended = 110;
      view.sh += 110 + below;
      fixture.componentRef.setInput('loadingOlder', false);
      fixture.componentRef.setInput('messages', [
        ...['$p0', '$p1', '$p2', '$p3', '$p4'].map((id, i) =>
          msg(id, '@a:hs', 'A', 1 + i),
        ),
        ...many(30),
      ]);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(view.st).toBe(210); // the anchor restore kept $0 40px below the top
      cmp.onScroll(); // the browser's scroll event for that restore

      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
        frames.push(frame);
        return frames.length;
      });
      const runFrames = () => {
        for (const frame of frames.splice(0)) frame(0);
      };
      return { fixture, cmp, scroll, view, newest, runFrames };
    }

    // The anchor outlives its restore until the reader scrolls. A reader at the very bottom
    // whose newest message grows (Show more, a late image) stays at the bottom instead.
    it('keeps a reader at the bottom pinned when a row grows under a history anchor', async () => {
      const { cmp, view, newest, runFrames } = await afterHistoryPage();

      view.sh += 1000; // the newest message expands
      rowObserver().emit([resizeEntry(newest, 1100)]);
      runFrames();

      expect(view.st).toBe(view.sh - 600);
      expect(notAtBottom(cmp)).toBe(false);
    });

    // Near the bottom is not at it: a reader a little above the bottom keeps the anchored row
    // where it was.
    it('keeps the history anchor for a reader just above the bottom', async () => {
      const { cmp, view, newest, runFrames } = await afterHistoryPage(50);
      expect(notAtBottom(cmp)).toBe(false); // within the near-bottom threshold

      view.sh += 200; // a row below the anchored one grows
      rowObserver().emit([resizeEntry(newest, 300)]);
      runFrames();

      expect(view.st).toBe(210);
    });

    // A live message pins the reader in a frame; the anchor restore its measurement queues lands
    // a frame later and must not nudge the newest message back up.
    it('leaves a reader at the bottom when a live message arrives under a history anchor', async () => {
      const { fixture, scroll, view, runFrames } = await afterHistoryPage();

      view.sh += EST;
      fixture.componentRef.setInput('messages', [
        ...['$p0', '$p1', '$p2', '$p3', '$p4'].map((id, i) =>
          msg(id, '@a:hs', 'A', 1 + i),
        ),
        ...many(30),
        msg('$live', '@b:hs', 'B', 999_999_999),
      ]);
      fixture.detectChanges();
      await fixture.whenStable();
      const live = scroll.querySelector('[data-mid="$live"]') as Element;
      rowObserver().emit([resizeEntry(live, EST)]);
      runFrames();

      expect(view.st).toBe(view.sh - 600);
    });

    // Tab into a collapsed body expands it; the list's own correction for the taller row comes
    // first, then the focused control is brought into view.
    it('brings keyboard focus in a grown row into view after pinning to the bottom', async () => {
      const { container } = await renderList({ messages: many(30) });
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const view = { st: 0, sh: 3000 };
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => view.st,
          set: (value: number) =>
            (view.st = Math.max(0, Math.min(value, view.sh - 600))),
        },
        scrollHeight: () => view.sh,
        clientHeight: 600,
      });
      const newest = scroll.querySelector('[data-mid="$29"]') as HTMLElement;
      rowObserver().emit([resizeEntry(newest, 100)]);
      const link = document.createElement('a');
      link.href = 'https://example.org/';
      // Collapsed when focus arrives: the growth is the expansion focus caused.
      newest
        .querySelector('.msg__clamp')
        ?.classList.add('msg__clamp--collapsed');
      newest.querySelector('.msg__text')?.append(link);
      const scrolledAt: number[] = [];
      link.scrollIntoView = vi.fn(() => scrolledAt.push(view.st));
      // Keyboard focus; jsdom's own :focus-visible depends on earlier tests' input.
      const matches = link.matches.bind(link);
      vi.spyOn(link, 'matches').mockImplementation((selector) =>
        selector === ':focus-visible' ? true : matches(selector),
      );
      link.focus();

      view.sh += 1000;
      rowObserver().emit([resizeEntry(newest, 1100)]);

      expect(link.scrollIntoView).toHaveBeenCalledWith(
        expect.objectContaining({ block: 'nearest' }),
      );
      expect(scrolledAt).toEqual([view.sh - 600]); // after the pin, not before it
    });

    /** A control focused by keyboard inside `parent`, recording each scroll to it. */
    function keyboardFocused<T extends HTMLElement>(
      parent: Element | null,
      control: T,
    ): T {
      parent?.append(control);
      control.scrollIntoView = vi.fn();
      const element: HTMLElement = control;
      const matches = element.matches.bind(element);
      vi.spyOn(element, 'matches').mockImplementation((selector) =>
        selector === ':focus-visible' ? true : matches(selector),
      );
      control.focus();
      return control;
    }

    // Enter on Show more grows the row with focus on the button, after the body. Following the
    // button would skip the text it revealed (and on Show less fight the row-top reveal).
    it('leaves keyboard focus on Show more where the list put it', async () => {
      const { container } = await renderList({ messages: many(30) });
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const newest = scroll.querySelector('[data-mid="$29"]') as HTMLElement;
      rowObserver().emit([resizeEntry(newest, 100)]);
      const button = keyboardFocused(
        newest.querySelector('.msg__clamp')?.parentElement ?? null,
        document.createElement('button'),
      );
      expect(button.closest('.msg__clamp')).toBeNull();

      rowObserver().emit([resizeEntry(newest, 1100)]);

      expect(button.scrollIntoView).not.toHaveBeenCalled();
    });

    // A body shown whole (capped, never collapsed) that grows under focus, as when an image in
    // it loads: focus did not expand anything, so the list must not move the reader to it.
    it('leaves keyboard focus in a reply that was not collapsed alone', async () => {
      const { container } = await renderList({ messages: many(30) });
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const newest = scroll.querySelector('[data-mid="$29"]') as HTMLElement;
      rowObserver().emit([resizeEntry(newest, 100)]);
      const clamp = document.createElement('div');
      clamp.className = 'msg__clamp msg__clamp--capped';
      newest.append(clamp);
      const link = keyboardFocused(
        clamp,
        Object.assign(document.createElement('a'), {
          href: 'https://example.org/',
        }),
      );

      rowObserver().emit([resizeEntry(newest, 1100)]);

      expect(link.scrollIntoView).not.toHaveBeenCalled();
    });

    it('leaves keyboard focus in a row that did not change alone', async () => {
      const { container } = await renderList({ messages: many(30) });
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const newest = scroll.querySelector('[data-mid="$29"]') as HTMLElement;
      rowObserver().emit([resizeEntry(newest, 100)]);
      const link = keyboardFocused(
        scroll.querySelector('[data-mid="$5"] .msg__text'),
        Object.assign(document.createElement('a'), {
          href: 'https://example.org/',
        }),
      );

      rowObserver().emit([resizeEntry(newest, 1100)]);

      expect(link.scrollIntoView).not.toHaveBeenCalled();
    });

    it('brings keyboard focus into view after the history anchor is restored', async () => {
      const { scroll, view, newest, runFrames } = await afterHistoryPage(50);
      newest
        .querySelector('.msg__clamp')
        ?.classList.add('msg__clamp--collapsed');
      const link = keyboardFocused(
        newest.querySelector('.msg__text'),
        Object.assign(document.createElement('a'), {
          href: 'https://example.org/',
        }),
      );
      const scrolledAt: number[] = [];
      vi.mocked(link.scrollIntoView).mockImplementation(() => {
        scrolledAt.push(view.st);
      });
      expect(scroll.contains(link)).toBe(true);

      view.sh += 200;
      rowObserver().emit([resizeEntry(newest, 300)]);
      expect(link.scrollIntoView).not.toHaveBeenCalled(); // the restore has not run yet
      runFrames();

      expect(scrolledAt).toEqual([210]); // after the restore held the reader's place
    });

    it('leaves pointer focus in a grown row where the list put it', async () => {
      const { container } = await renderList({ messages: many(30) });
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const newest = scroll.querySelector('[data-mid="$29"]') as HTMLElement;
      rowObserver().emit([resizeEntry(newest, 100)]);
      const link = document.createElement('a');
      link.href = 'https://example.org/';
      newest.querySelector('.msg__text')?.append(link);
      link.scrollIntoView = vi.fn();
      const matches = link.matches.bind(link);
      vi.spyOn(link, 'matches').mockImplementation((selector) =>
        selector === ':focus-visible' ? false : matches(selector),
      );
      link.focus();

      rowObserver().emit([resizeEntry(newest, 1100)]);

      expect(link.scrollIntoView).not.toHaveBeenCalled();
    });

    it('compensates scroll when an above-the-fold row grows (scrolled up)', async () => {
      const { fixture, container } = await renderList({ messages: many(200) });
      const cmp = fixture.componentInstance;

      const scroll = container.querySelector('.scroll') as HTMLElement;
      let st = 5000;
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => st,
          set: (v: number) => (st = v),
        },
        clientHeight: 600,
        scrollHeight: 200 * EST,
      });
      // Make rowsRegionTop resolve to 0 (jsdom has no layout): container top 0 and the
      // first .vpad tracks -scrollTop, so (-st) - 0 + st === 0.
      scroll.getBoundingClientRect = () => rect(0);
      cmp.onScroll(); // not pinned; window shifts to the middle
      fixture.detectChanges();
      (scroll.querySelector('.vpad') as HTMLElement).getBoundingClientRect =
        () => rect(-st);

      const row = scroll.querySelector('[data-mid]') as Element; // first rendered
      const idx = Number((row.getAttribute('data-mid') ?? '$0').slice(1));
      expect((idx + 1) * EST).toBeLessThanOrEqual(5000); // sanity: above the fold

      rowObserver().emit([resizeEntry(row, EST + 100)]); // grow by 100
      expect(st).toBe(5100); // read position held
    });

    it('re-sticks to the bottom as a row is measured with windowing off', async () => {
      const { container } = await renderList({
        messages: many(200),
        windowed: false,
      });
      const scroll = container.querySelector('.scroll') as HTMLElement;
      let st = 0;
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => st,
          set: (v: number) => (st = v),
        },
        scrollHeight: 12_800,
      });
      expect(scroll.querySelectorAll('.msg')).toHaveLength(200);

      rowObserver().emit([
        resizeEntry(scroll.querySelector('[data-mid="$199"]') as Element, 120),
      ]);
      expect(st).toBe(12_800);
    });

    it('compensates an above-the-fold row in a long room with windowing off', async () => {
      const { fixture, container } = await renderList({
        messages: many(200),
        windowed: false,
      });
      const cmp = fixture.componentInstance;
      const scroll = container.querySelector('.scroll') as HTMLElement;
      let st = 5000;
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => st,
          set: (v: number) => (st = v),
        },
        clientHeight: 600,
        scrollHeight: 200 * EST,
      });
      scroll.getBoundingClientRect = () => rect(0);
      cmp.onScroll(); // scrolled up: not pinned
      fixture.detectChanges();
      (scroll.querySelector('.vpad') as HTMLElement).getBoundingClientRect =
        () => rect(-st);
      expect(scroll.querySelectorAll('.msg')).toHaveLength(200);

      // An image above the fold finishes loading and the row grows by 100px.
      rowObserver().emit([
        resizeEntry(
          scroll.querySelector('[data-mid="$3"]') as Element,
          EST + 100,
        ),
      ]);
      expect(st).toBe(5100);
    });
  });
});
