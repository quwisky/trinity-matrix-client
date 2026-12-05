import { Component, afterNextRender, signal } from '@angular/core';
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
import { DayBoundaryService } from './day-boundary.service';
import { MessageListComponent } from './message-list.component';
import { TimelineScrollActivity } from '../shared/timeline-scroll-activity';
import {
  ConversationComposeStub,
  ConversationMessagesStub,
} from '../testing/conversation-timeline.stub';
import { setScrollGeometry } from '../testing/scroll-geometry.stub';
import { messageView } from '../testing/message-view.fixture';
import { provideRoomMessageListCommands } from './message-list-commands';
import { compileMessageListBeforeTests } from '../testing/test-bed';

function msg(
  id: string,
  senderId: string,
  senderName: string,
  ts: number,
): MessageView {
  return messageView({
    id,
    senderId,
    senderName,
    senderInitial: senderName[0],
    body: `body ${id}`,
    timestamp: ts,
  });
}

// Row height defaults to the 64px estimate here — the ResizeObserver stub in
// test-setup measures nothing, so every row is estimated. With ~800px overscan and
// jsdom's 0-height viewport, the window is a handful of rows regardless.
const EST = 64;

/** `notAtBottom` drives the jump pill and is protected (template-only); read it
 * through a narrow view rather than widening the component's API for a test. */
const notAtBottom = (cmp: MessageListComponent): boolean =>
  (cmp as unknown as { notAtBottom: () => boolean }).notAtBottom();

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

  // Render the windowed list with the heavy composer child mocked away; the
  // MessageRowComponent stays real because the tests assert its rendered DOM
  // (`.msg`, `data-mid`, the flash class).
  function renderList(
    inputs: Partial<{
      messages: MessageView[];
      roomId: string;
      jumpToId: string;
      jumpToNonce: number;
      canLoadOlder: boolean;
      windowed: boolean;
      introShown: boolean;
    }> = {},
  ) {
    return render(MessageListComponent, {
      inputs,
      imports: [MockComponent(MessageComposerComponent)],
    });
  }

  function many(n: number) {
    return Array.from({ length: n }, (_, i) =>
      msg(`$${i}`, '@a:hs', 'A', 1000 + i * 10_000),
    );
  }

  // Reach the controllable ResizeObserver from test-setup so tests can fire resizes.
  interface TestRO {
    observed: Set<Element>;
    emit(entries: ResizeObserverEntry[]): void;
  }
  function rowObserver(): TestRO {
    const ro = (
      ResizeObserver as unknown as { instances: TestRO[] }
    ).instances.find((o) => [...o.observed].some((el) => el.matches?.('.msg')));
    if (!ro) {
      throw new Error('row ResizeObserver not found');
    }
    return ro;
  }
  function resizeEntry(target: Element, height: number): ResizeObserverEntry {
    return {
      target,
      borderBoxSize: [{ blockSize: height, inlineSize: 0 }],
      contentRect: { height } as DOMRectReadOnly,
    } as unknown as ResizeObserverEntry;
  }
  const rect = (top: number, bottom = top): DOMRect =>
    ({ top, bottom }) as unknown as DOMRect;

  describe('day separators', () => {
    const TODAY = new Date(2026, 6, 24).getTime();
    const PER_DAY = 40;

    /** 120 rows over three local days — past SMALL_LIST_ROWS, so windowing really engages. */
    function acrossThreeDays(): MessageView[] {
      return [-2, -1, 0].flatMap((dayOffset, day) =>
        Array.from({ length: PER_DAY }, (_, i) =>
          msg(
            `$${day}-${i}`,
            '@a:hs',
            'A',
            new Date(2026, 6, 24 + dayOffset, 9, i).getTime(),
          ),
        ),
      );
    }

    function renderDays() {
      return render(MessageListComponent, {
        inputs: { messages: acrossThreeDays() },
        imports: [MockComponent(MessageComposerComponent)],
        providers: [
          {
            provide: DayBoundaryService,
            useValue: { todayStart: signal(TODAY) },
          },
        ],
      });
    }

    /** Scroll geometry that lands the window's top edge mid-day, not on a day boundary. */
    function scrollTo(container: Element, scrollTop: number): HTMLElement {
      const scroll = container.querySelector('.scroll') as HTMLElement;
      let st = scrollTop;
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => st,
          set: (v: number) => (st = v),
        },
        clientHeight: 600,
        scrollHeight: 3 * PER_DAY * EST,
      });
      return scroll;
    }

    // The reason the derivation lives on the full list rather than the template: the answer
    // must not depend on which slice happens to be rendered.
    it('marks the same rows whatever the scroll position', async () => {
      const { fixture, container } = await renderDays();
      const cmp = fixture.componentInstance;
      const marked = () =>
        cmp
          .rows()
          .filter((r) => r.daySeparator)
          .map((r) => `${r.id}:${r.daySeparator}`);

      expect(marked()).toEqual(['$1-0:Yesterday', '$2-0:Today']);

      scrollTo(container, 4320);
      cmp.onScroll();
      fixture.detectChanges();
      expect(marked()).toEqual(['$1-0:Yesterday', '$2-0:Today']);

      scrollTo(container, 0);
      cmp.onScroll();
      fixture.detectChanges();
      expect(marked()).toEqual(['$1-0:Yesterday', '$2-0:Today']);
    });

    // Deriving from "the previous rendered row" would put a separator on the first row of
    // every window — a date appearing out of nowhere mid-conversation each time you scroll.
    it('renders no separator at the top edge of a window that opens mid-day', async () => {
      const { fixture, container } = await renderDays();
      const cmp = fixture.componentInstance;

      scrollTo(container, 4320);
      cmp.onScroll();
      fixture.detectChanges();

      const window = cmp.windowedRows();
      // Guard against a vacuous pass: the window has to be a real slice that opens partway
      // into one day and runs past a boundary into the next.
      expect(window.length).toBeLessThan(cmp.rows().length);
      expect(window[0].id).not.toBe('$0-0');
      expect(window.filter((r) => r.daySeparator).length).toBeGreaterThan(0);

      expect(window[0].daySeparator).toBeNull();
      expect(
        container.querySelectorAll('[data-testid=day-separator]').length,
      ).toBe(window.filter((r) => r.daySeparator).length);
    });

    // Documents an accepted limitation rather than asserting a goal: separators sit outside
    // the prefix-sum height model (as the unread divider already does), so the window maths
    // must stay internally consistent even though the rendered content is slightly taller.
    it('leaves the window height model undisturbed', async () => {
      const { fixture, container } = await renderDays();
      const cmp = fixture.componentInstance;

      scrollTo(container, 4320);
      cmp.onScroll();
      fixture.detectChanges();

      const visible = cmp.windowedRows().length * EST;
      expect(cmp.topPad() + visible + cmp.bottomPad()).toBe(3 * PER_DAY * EST);
    });
  });

  it('renders rows and groups consecutive senders (shared base logic)', async () => {
    const { container } = await renderList({
      messages: [
        msg('$1', '@a:hs', 'Alice', 1000),
        msg('$2', '@a:hs', 'Alice', 2000), // same sender → continuation
        msg('$3', '@b:hs', 'Bob', 3000),
      ],
    });

    expect(container.querySelectorAll('.msg').length).toBe(3);
    expect(container.querySelectorAll('.msg--cont').length).toBe(1);
  });

  it('renders the whole list (no spacers) for a short room', async () => {
    const { fixture, container } = await renderList({ messages: many(10) });
    const cmp = fixture.componentInstance;

    expect(cmp.windowedRows().length).toBe(10);
    expect(cmp.topPad()).toBe(0);
    expect(cmp.bottomPad()).toBe(0);
    expect(container.querySelectorAll('.msg').length).toBe(10);
  });

  it('renders only a window of a long room, pinned to the newest', async () => {
    const { fixture, container } = await renderList({ messages: many(200) });
    const cmp = fixture.componentInstance;

    expect(cmp.rows().length).toBe(200);
    expect(cmp.windowedRows().length).toBeGreaterThan(0);
    expect(cmp.windowedRows().length).toBeLessThan(200);
    // Opens pinned to the bottom: newest rows rendered (no bottom spacer), the top
    // spacer stands in for the older history.
    expect(cmp.bottomPad()).toBe(0);
    expect(cmp.topPad()).toBeGreaterThan(0);
    expect(cmp.windowedRows().at(-1)?.id).toBe('$199');
    expect(container.querySelectorAll('.msg').length).toBe(
      cmp.windowedRows().length,
    );
  });

  it('keeps topPad + visible + bottomPad equal to the full height when scrolled up', async () => {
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
    cmp.onScroll();
    fixture.detectChanges();

    expect(cmp.topPad()).toBeGreaterThan(0);
    expect(cmp.bottomPad()).toBeGreaterThan(0);
    const visible = cmp.windowedRows().length * EST;
    expect(cmp.topPad() + visible + cmp.bottomPad()).toBe(200 * EST);
  });

  it('shows the readers of the newest message only while the newest rows are rendered', async () => {
    const messages = many(200);
    messages[199] = messageView({
      ...messages[199],
      readReceipts: [
        { userId: '@r:hs', name: 'Rita', initial: 'R', avatarMxc: null },
      ],
    });
    const { fixture, container } = await renderList({ messages });
    const cmp = fixture.componentInstance;
    const strip = () =>
      container.querySelector('[data-testid=read-receipts]') !== null;

    expect(cmp.bottomPad()).toBe(0);
    expect(strip()).toBe(true);

    const scroll = container.querySelector('.scroll') as HTMLElement;
    setScrollGeometry(scroll, {
      scrollTop: { get: () => 5000, set: () => undefined },
      clientHeight: 600,
      scrollHeight: 200 * EST,
    });
    cmp.onScroll();
    fixture.detectChanges();

    expect(cmp.bottomPad()).toBeGreaterThan(0);
    expect(strip()).toBe(false);
  });

  it('shows the jump-to-latest pill when scrolled up and returns to the bottom', async () => {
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

    // Scrolled far from the bottom: the list offers the jump pill.
    cmp.onScroll();
    fixture.detectChanges();
    expect(notAtBottom(cmp)).toBe(true);
    const pill = container.querySelector<HTMLButtonElement>(
      '[data-testid=jump-to-latest]',
    );
    expect(pill).not.toBeNull();

    // Jumping re-pins to the bottom and hides the pill.
    pill!.click();
    fixture.detectChanges();
    expect(notAtBottom(cmp)).toBe(false);
    expect(container.querySelector('[data-testid=jump-to-latest]')).toBeNull();
  });

  it('scrollToLatest re-pins the physical scroll to the newest message', async () => {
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

    // scrollToLatest defers its scroll write to rAF (a no-op stub in beforeEach); run
    // it synchronously so the write executes, and assert it landed on the bottom.
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    cmp.scrollToLatest();

    expect(scroll.scrollTop).toBe(200 * EST);
  });

  it('stays pinned to the bottom as the loading skeleton above the rows comes and goes', async () => {
    vi.useFakeTimers();
    // Queue frames and flush them by hand: running them inside the effect re-enters change detection.
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return 0;
    });
    const flush = () => frames.splice(0).forEach((cb) => cb(0));
    const { fixture, container } = await renderList({ messages: many(30) });
    const scroll = container.querySelector('.scroll') as HTMLElement;
    const SKELETON_PX = 80;
    const clientHeight = 600;
    const hasSkeleton = () =>
      !!container.querySelector('[data-testid="timeline-skeleton"]');
    // A browser-like scroller: the skeleton adds height, and scrollTop is clamped.
    const scrollHeight = () => 30 * EST + (hasSkeleton() ? SKELETON_PX : 0);
    let top = scrollHeight() - clientHeight;
    Object.defineProperties(scroll, {
      clientHeight: { value: clientHeight, configurable: true },
      scrollHeight: { get: scrollHeight, configurable: true },
      scrollTop: {
        get: () => Math.min(top, scrollHeight() - clientHeight),
        set: (v: number) => {
          top = Math.max(0, Math.min(v, scrollHeight() - clientHeight));
        },
        configurable: true,
      },
    });
    scroll.dispatchEvent(new Event('scroll'));
    flush();
    const atBottom = () => scroll.scrollTop === scrollHeight() - clientHeight;
    expect(atBottom()).toBe(true);

    fixture.componentRef.setInput('loadState', {
      kind: 'loading',
      reason: 'backfill',
      partial: true,
    });
    TestBed.tick();
    vi.advanceTimersByTime(200);
    TestBed.tick();
    flush();
    expect(hasSkeleton()).toBe(true);
    expect(atBottom()).toBe(true);

    fixture.componentRef.setInput('loadState', { kind: 'ready' });
    TestBed.tick();
    flush();
    expect(hasSkeleton()).toBe(false);
    expect(atBottom()).toBe(true);
    vi.useRealTimers();
  });

  it('keeps a latest-message jump when an older-history correction is queued', async () => {
    const { fixture, container } = await renderList({
      messages: many(30),
      canLoadOlder: true,
    });
    const cmp = fixture.componentInstance;
    const scroll = container.querySelector('.scroll') as HTMLElement;
    let st = 100;
    let anchorTop = 120;
    Object.defineProperties(scroll, {
      scrollTop: { get: () => st, set: (value: number) => (st = value) },
      scrollHeight: { value: 3000 },
      clientHeight: { value: 600 },
    });
    scroll.getBoundingClientRect = () => rect(0);
    const anchor = scroll.querySelector('[data-mid="$0"]') as HTMLElement;
    anchor.getBoundingClientRect = () =>
      rect(anchorTop - st, anchorTop - st + EST);

    cmp.onScroll();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
      frames.push(frame);
      return frames.length;
    });
    anchorTop = 620;
    fixture.componentRef.setInput('messages', [
      msg('$older', '@a:hs', 'A', 0),
      ...many(30),
    ]);
    fixture.detectChanges();

    // The user chooses the latest message before the history restore frame runs.
    // A subsequent measurement must not queue another correction to the old anchor.
    cmp.scrollToLatest();
    rowObserver().emit([resizeEntry(anchor, EST + 1)]);
    for (const frame of frames.splice(0)) frame(0);

    expect(st).toBe(3000);
    expect(notAtBottom(cmp)).toBe(false);
  });

  // A jump near the top of the loaded history asks for older history; the restore that keeps
  // the anchored row in place must not leave the jump target where the new page pushed it.
  it('re-aims a recent jump after a history page lands', async () => {
    const { fixture, container } = await renderList({
      messages: many(30),
      canLoadOlder: true,
    });
    const cmp = fixture.componentInstance;
    const scroll = container.querySelector('.scroll') as HTMLElement;
    let st = 0;
    Object.defineProperties(scroll, {
      scrollTop: { get: () => st, set: (value: number) => (st = value) },
      scrollHeight: { value: 3000 },
      clientHeight: { value: 600 },
    });
    scroll.getBoundingClientRect = () => rect(0);
    // Content offsets: the page above (`prepended`) pushes both rows down, and rows between
    // them settle `between` taller, so holding $0 in place moves $3.
    let prepended = 0;
    let between = 0;
    const top0 = () => 20 + prepended;
    const top3 = () => 100 + prepended + between;
    const first = scroll.querySelector('[data-mid="$0"]') as HTMLElement;
    first.getBoundingClientRect = () => rect(top0() - st, top0() - st + 100);
    const target = scroll.querySelector('[data-mid="$3"]') as HTMLElement;
    target.getBoundingClientRect = () => rect(top3() - st, top3() - st + 100);
    const scrollIntoView = vi.fn(function (this: Element) {
      if (this === target) st = top3(); // aligned by its top
    });
    const ownScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = ownScrollIntoView;
    });

    cmp.jumpTo('$3');
    expect(st).toBe(100);
    cmp.onScroll(); // near the top: anchors $0 and asks for older history

    prepended = 500;
    between = 50;
    fixture.componentRef.setInput('messages', [
      msg('$older', '@a:hs', 'A', 0),
      ...many(30),
    ]);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(st).toBe(top3());
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(target);
  });

  it('keeps a message jump when an older-history correction is queued', async () => {
    const { fixture, container } = await renderList({
      messages: many(30),
      canLoadOlder: true,
    });
    const cmp = fixture.componentInstance;
    const scroll = container.querySelector('.scroll') as HTMLElement;
    let st = 100;
    let anchorTop = 120;
    Object.defineProperties(scroll, {
      scrollTop: { get: () => st, set: (value: number) => (st = value) },
      scrollHeight: { value: 3000 },
      clientHeight: { value: 600 },
    });
    scroll.getBoundingClientRect = () => rect(0);
    const anchor = scroll.querySelector('[data-mid="$0"]') as HTMLElement;
    anchor.getBoundingClientRect = () =>
      rect(anchorTop - st, anchorTop - st + EST);

    cmp.onScroll();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
      frames.push(frame);
      return frames.length;
    });
    anchorTop = 620;
    fixture.componentRef.setInput('messages', [
      msg('$older', '@a:hs', 'A', 0),
      ...many(30),
    ]);
    fixture.detectChanges();

    // A date jump lands right after its last history page: a measurement of that page
    // queues a correction to the old reading anchor, then the jump scrolls to its row.
    rowObserver().emit([resizeEntry(anchor, EST + 1)]);
    const JUMPED = 40;
    Element.prototype.scrollIntoView = vi.fn(() => (st = JUMPED));
    cmp.jumpTo('$older');
    rowObserver().emit([resizeEntry(anchor, EST + 2)]);
    for (const frame of frames.splice(0)) frame(0);

    expect(st).toBe(JUMPED);
  });

  it('keeps a jump made as a loaded room opens, over the pin to its newest message', async () => {
    const { fixture, container } = await renderList({
      messages: many(30),
      roomId: '!a:hs',
    });
    const scroll = container.querySelector('.scroll') as HTMLElement;
    let st = 0;
    Object.defineProperties(scroll, {
      scrollTop: { get: () => st, set: (value: number) => (st = value) },
      scrollHeight: { value: 3000 },
      clientHeight: { value: 600 },
    });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
      frames.push(frame);
      return frames.length;
    });
    const JUMPED = 40;
    Element.prototype.scrollIntoView = vi.fn(() => (st = JUMPED));

    fixture.componentRef.setInput('roomId', '!b:hs');
    fixture.componentRef.setInput(
      'messages',
      Array.from({ length: 30 }, (_, i) =>
        msg(`$b${i}`, '@a:hs', 'A', 1000 + i * 10_000),
      ),
    );
    fixture.componentRef.setInput('jumpToId', '$b25');
    fixture.detectChanges();
    for (const frame of frames.splice(0)) frame(0);

    expect(st).toBe(JUMPED);
  });

  it('lets a re-aim pass without cancelling the pin for a message just sent', async () => {
    const { fixture, container } = await renderList({ messages: many(30) });
    const cmp = fixture.componentInstance;
    const scroll = container.querySelector('.scroll') as HTMLElement;
    let st = 0;
    Object.defineProperties(scroll, {
      scrollTop: { get: () => st, set: (value: number) => (st = value) },
      scrollHeight: { value: 3000 },
      clientHeight: { value: 600 },
    });
    Element.prototype.scrollIntoView = vi.fn();
    cmp.jumpTo('$5');
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
      frames.push(frame);
      return frames.length;
    });

    fixture.componentRef.setInput('messages', [
      ...many(30),
      messageView({
        id: '$sent',
        senderId: '@me:hs',
        senderName: 'Me',
        senderInitial: 'M',
        body: 'sent',
        timestamp: 999_000,
        isOwn: true,
      }),
    ]);
    fixture.detectChanges();
    (cmp as unknown as { reapplyRecentJump(): void }).reapplyRecentJump();
    for (const frame of frames.splice(0)) frame(0);

    expect(st).toBe(3000);
  });

  it('jumping to a system event hidden in a run expands the run and targets its row', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const event = (id: string, ts: number): MessageView => ({
      ...msg(id, '@a:hs', 'A', ts),
      kind: 'event',
      summary: `line ${id}`,
    });
    const { fixture, container } = await renderList({
      messages: [
        msg('$m1', '@a:hs', 'A', 1000),
        event('$e1', 2000),
        event('$e2', 3000),
        event('$e3', 4000),
        msg('$m2', '@b:hs', 'B', 5000),
      ],
    });
    const cmp = fixture.componentInstance;

    cmp.jumpTo('$e2');
    fixture.detectChanges();

    expect(cmp.expandedRuns().has('group:$e3')).toBe(true);
    expect(container.querySelector('[data-mid="group:$e3"]')).not.toBeNull();
  });

  it('brings a windowed-out row into the DOM when jumped to', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const { fixture, container } = await renderList({ messages: many(200) });
    const cmp = fixture.componentInstance;

    const scroll = container.querySelector('.scroll') as HTMLElement;
    let st = 0;
    setScrollGeometry(scroll, {
      scrollTop: {
        get: () => st,
        set: (v: number) => (st = v),
      },
    });

    const target = '$150';
    expect(scroll.querySelector(`[data-mid="${target}"]`)).toBeNull(); // windowed out

    cmp.jumpTo(target);
    fixture.detectChanges();

    expect(cmp.windowedRows().some((r) => r.id === target)).toBe(true);
    const row = scroll.querySelector(`[data-mid="${target}"]`);
    expect(row).not.toBeNull();
    // Flashed by the deferred afterNextRender path, once the row is on-screen.
    expect(row?.classList.contains('msg--flash')).toBe(true);
  });

  it('pre-positions a jump whose row is rendered only from a window the list has left', async () => {
    const { fixture, container } = await renderList({ messages: many(200) });
    const cmp = fixture.componentInstance;
    const scroll = container.querySelector('.scroll') as HTMLElement;
    let st = 0;
    Object.defineProperties(scroll, {
      scrollTop: { get: () => st, set: (value: number) => (st = value) },
      scrollHeight: { value: 200 * EST },
      clientHeight: { value: 600 },
    });
    scroll.getBoundingClientRect = () => rect(0);
    (scroll.querySelector('.vpad') as HTMLElement).getBoundingClientRect = () =>
      rect(-st);
    cmp.onScroll();
    fixture.detectChanges();
    const target = '$1';
    expect(scroll.querySelector(`[data-mid="${target}"]`)).not.toBeNull();

    // A history restore moves the reader far down right before a date jump lands: the
    // window has moved on, but the DOM still holds the old rows until the next render.
    st = 120 * EST;
    cmp.onScroll();
    const smooth = vi.fn();
    Element.prototype.scrollIntoView = smooth;
    cmp.jumpTo(target);

    // A smooth scroll aimed at that stale row would chase an element the next render
    // removes; the jump must instead bring the row's own window in first.
    expect(smooth).not.toHaveBeenCalled();
    expect(st).toBeLessThan(10 * EST);
    fixture.detectChanges();
    expect(smooth).toHaveBeenCalled();
  });

  it('does not re-jump when the timeline changes after a jump', async () => {
    // jumpTo reads ids()/prefix(); the jump effect must run it untracked so a later
    // messages() change does not re-invoke jumpTo and yank the viewport back.
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const { fixture } = await renderList({
      messages: [
        msg('$1', '@a:hs', 'Alice', 1000),
        msg('$2', '@b:hs', 'Bob', 2000),
      ],
    });

    fixture.componentRef.setInput('jumpToId', '$2');
    fixture.detectChanges();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    fixture.componentRef.setInput('messages', [
      msg('$1', '@a:hs', 'Alice', 1000),
      msg('$2', '@b:hs', 'Bob', 2000),
      msg('$3', '@a:hs', 'Alice', 3000),
    ]);
    fixture.detectChanges();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('handles an empty timeline', async () => {
    const { fixture, container } = await renderList({ messages: [] });
    const cmp = fixture.componentInstance;

    expect(cmp.windowedRows()).toEqual([]);
    expect(cmp.topPad()).toBe(0);
    expect(cmp.bottomPad()).toBe(0);
    expect(container.textContent).toContain('No messages yet.');
  });

  it('adds no empty line while the room shows its own empty-room prompt', async () => {
    const { container } = await renderList({ messages: [], introShown: true });

    expect(container.textContent).not.toContain('No messages yet.');
  });

  it('projects the room intro into the timeline column, ahead of the list', async () => {
    // A column-wide prompt above the chat row pushed an open side panel down with it, so the
    // prompt has to live inside the list host, beside the timeline.
    @Component({
      imports: [MessageListComponent],
      template: `
        <trn-message-list [introShown]="shown()">
          @if (shown()) {
            <p trnMessageListIntro data-testid="intro">Just you</p>
          }
        </trn-message-list>
      `,
    })
    class IntroHostComponent {
      readonly shown = signal(true);
    }

    const { container, fixture } = await render(IntroHostComponent);

    const host = container.querySelector('trn-message-list');
    const intro = container.querySelector('[data-testid="intro"]');
    expect(intro?.parentElement).toBe(host);
    expect(intro?.closest('.scroll')).toBeNull();

    fixture.componentInstance.shown.set(false);
    fixture.detectChanges();
    expect(container.querySelector('[data-testid="intro"]')).toBeNull();
  });

  it('jumps synchronously to an already-rendered row', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const { fixture } = await renderList({ messages: many(10) }); // short → all rendered

    fixture.componentInstance.jumpTo('$5');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('re-jumps to the same id when jumpToNonce is bumped', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const { fixture } = await renderList({
      messages: many(10), // short → all rendered
      jumpToId: '$5',
      jumpToNonce: 1,
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    // Repeat request to the same id (next nonce) must re-fire the jump effect.
    fixture.componentRef.setInput('jumpToNonce', 2);
    fixture.detectChanges();
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it('flashes an already-rendered row on jump (in-window path)', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const { fixture, container } = await renderList({ messages: many(10) }); // short → all rendered

    fixture.componentInstance.jumpTo('$5');

    const row = container.querySelector('[data-mid="$5"]');
    expect(row?.classList.contains('msg--flash')).toBe(true);
  });

  it('is a no-op when jumping to an unloaded event', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const { fixture } = await renderList({ messages: many(10) });

    fixture.componentInstance.jumpTo('$nope');
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('re-pins to the newest message after a room switch', async () => {
    const { fixture, container } = await renderList({
      roomId: '!a:hs',
      messages: many(200),
    });
    const cmp = fixture.componentInstance;

    // Scroll up in room A → not pinned (bottom spacer appears).
    const scroll = container.querySelector('.scroll') as HTMLElement;
    let st = 2000;
    setScrollGeometry(scroll, {
      scrollTop: {
        get: () => st,
        set: (v: number) => (st = v),
      },
      clientHeight: 600,
      scrollHeight: 200 * EST,
    });
    cmp.onScroll();
    fixture.detectChanges();
    expect(cmp.bottomPad()).toBeGreaterThan(0);

    // Switch rooms → the reset re-pins to the bottom.
    fixture.componentRef.setInput('roomId', '!b:hs');
    fixture.componentRef.setInput('messages', many(200));
    fixture.detectChanges();
    expect(cmp.bottomPad()).toBe(0);
    expect(cmp.windowedRows().at(-1)?.id).toBe('$199');
  });

  it('tracks at-bottom vs scrolled-up from the scroll position', async () => {
    const { fixture, container } = await renderList({ messages: many(200) });
    const cmp = fixture.componentInstance;

    const scroll = container.querySelector('.scroll') as HTMLElement;
    let st = 0;
    setScrollGeometry(scroll, {
      scrollTop: {
        get: () => st,
        set: (v: number) => (st = v),
      },
      clientHeight: 600,
      scrollHeight: 200 * EST,
    });

    // Scrolled up → not pinned → a bottom spacer stands in for the rest.
    st = 1000;
    cmp.onScroll();
    fixture.detectChanges();
    expect(cmp.bottomPad()).toBeGreaterThan(0);

    // Near the bottom → pinned → no bottom spacer.
    st = 200 * EST - 600;
    cmp.onScroll();
    fixture.detectChanges();
    expect(cmp.bottomPad()).toBe(0);
  });

  describe('a room trimmed while the window is hidden (#1366)', () => {
    /** Geometry from the rendered DOM, as a browser would lay it out: spacers plus rows. */
    function laidOut(scroll: HTMLElement, at: { st: number }) {
      const height = () =>
        [...scroll.querySelectorAll<HTMLElement>('.vpad')].reduce(
          (sum, pad) => sum + (parseFloat(pad.style.height) || 0),
          0,
        ) +
        scroll.querySelectorAll('.msg').length * EST;
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => at.st,
          set: (v: number) => (at.st = v),
        },
        clientHeight: 600,
        scrollHeight: height,
      });
      return height;
    }

    /** A 600 px viewport from the first render, as a browser lays the scroller out. */
    function tallViewport(): void {
      const spy = vi
        .spyOn(Element.prototype, 'clientHeight', 'get')
        .mockReturnValue(600);
      onTestFinished(() => spy.mockRestore());
    }

    async function renderReporting(messages: MessageView[]) {
      const liveView = vi.fn();
      const result = await render(MessageListComponent, {
        inputs: { messages },
        on: { liveView },
        imports: [MockComponent(MessageComposerComponent)],
      });
      await result.fixture.whenStable();
      return { ...result, liveView };
    }

    /** Taller, unmeasured rows: reactions under each body. */
    const reacted = (n: number) =>
      many(n).map((m) => ({
        ...m,
        reactions: [{ key: '👍', count: 2, reacted: false, reactors: [] }],
      }));

    it('counts rows it has not measured at the shortest row height, so it never names too few', async () => {
      tallViewport();
      const { liveView } = await renderReporting(reacted(200));

      // 600 px viewport + 800 px overscan at 16 px a row: 88 rows, though they would
      // render far taller.
      expect(liveView).toHaveBeenLastCalledWith('$112');
    });

    it('counts measured rows at their height', async () => {
      tallViewport();
      const { fixture, container, liveView } = await renderReporting(many(200));
      rowObserver().emit(
        [...container.querySelectorAll('.msg')].map((row) =>
          resizeEntry(row, 100),
        ),
      );
      fixture.detectChanges();
      await fixture.whenStable();

      // The 22 rendered rows now measure 100 px each: 14 of them cover 1,400 px.
      expect(liveView).toHaveBeenLastCalledWith('$186');
    });

    it('reports nothing while its viewport has no height', async () => {
      const { liveView } = await renderReporting(many(200));

      expect(liveView).toHaveBeenLastCalledWith(null);
      expect(liveView).not.toHaveBeenCalledWith(expect.any(String));
    });

    it('reports nothing while older history loads', async () => {
      tallViewport();
      const { fixture, liveView } = await renderReporting(many(200));
      expect(liveView).toHaveBeenLastCalledWith('$112');

      fixture.componentRef.setInput('loadingOlder', true);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(liveView).toHaveBeenLastCalledWith(null);
    });

    it('reports nothing while scrolled back, and again once back at the bottom', async () => {
      tallViewport();
      const { fixture, container, liveView } = await renderReporting(many(200));
      const cmp = fixture.componentInstance;
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const at = { st: 1000 };
      laidOut(scroll, at);
      cmp.onScroll();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(liveView).toHaveBeenLastCalledWith(null);

      at.st = scroll.scrollHeight - 600;
      cmp.onScroll();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(liveView).toHaveBeenLastCalledWith('$112');
    });

    it('keeps the reader where they were when older rows are trimmed away above them', async () => {
      const { fixture, container } = await renderList({
        messages: many(200),
      });
      const cmp = fixture.componentInstance;
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const at = { st: 0 };
      const height = laidOut(scroll, at);
      // Near the bottom, but not exactly on it.
      at.st = height() - 600 - 50;
      cmp.onScroll();
      fixture.detectChanges();
      const first = scroll.querySelector('.msg')?.getAttribute('data-mid');

      fixture.componentRef.setInput('messages', many(200).slice(100));
      fixture.detectChanges();
      await fixture.whenStable();

      expect(height() - at.st).toBe(600 + 50);
      expect(scroll.querySelector('.msg')?.getAttribute('data-mid')).toBe(
        first,
      );
      expect(notAtBottom(cmp)).toBe(false);
    });
  });

  it('forgets the heights of rows trimmed away while a new message arrives', async () => {
    const { fixture, container } = await renderList({ messages: many(200) });
    const scroll = container.querySelector('.scroll') as HTMLElement;
    const rows = [...scroll.querySelectorAll('[data-mid]')];
    rowObserver().emit(rows.map((row) => resizeEntry(row, 120)));
    const measured = (
      fixture.componentInstance as unknown as { measured: Map<string, number> }
    ).measured;
    const trimmed = [...measured.keys()].filter(
      (id) => Number(id.slice(1)) < 197,
    );
    expect(trimmed.length).toBeGreaterThan(0);

    fixture.componentRef.setInput('messages', many(201).slice(197));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(trimmed.filter((id) => measured.has(id))).toEqual([]);
  });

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
      Object.defineProperties(scroll, {
        scrollTop: {
          get: () => view.st,
          set: (value: number) =>
            (view.st = Math.max(0, Math.min(value, height() - 498))),
        },
        scrollHeight: { get: height },
        clientHeight: { value: 498 },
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
      Object.defineProperties(scroll, {
        scrollTop: {
          get: () => view.st,
          set: (value: number) =>
            (view.st = Math.max(0, Math.min(value, view.sh - 600))),
        },
        scrollHeight: { get: () => view.sh },
        clientHeight: { value: 600 },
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
      Object.defineProperties(scroll, {
        scrollTop: {
          get: () => view.st,
          set: (value: number) =>
            (view.st = Math.max(0, Math.min(value, view.sh - 600))),
        },
        scrollHeight: { get: () => view.sh },
        clientHeight: { value: 600 },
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
      Object.defineProperties(scroll, {
        scrollTop: {
          get: () => view.st,
          set: (value: number) =>
            (view.st = Math.max(0, Math.min(value, view.sh - 600))),
        },
        scrollHeight: { get: () => view.sh },
        clientHeight: { value: 600 },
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
      Object.defineProperties(scroll, {
        scrollTop: {
          get: () => view.st,
          set: (value: number) =>
            (view.st = Math.max(0, Math.min(value, view.sh - 600))),
        },
        scrollHeight: { get: () => view.sh },
        clientHeight: { value: 600 },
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
      Object.defineProperties(scroll, {
        scrollTop: {
          get: () => view.st,
          set: (value: number) =>
            (view.st = Math.max(0, Math.min(value, view.sh - 600))),
        },
        scrollHeight: { get: () => view.sh },
        clientHeight: { value: 600 },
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

  // Backfill and row-measurement corrections use animation frames; run those
  // synchronously. Prepend restoration runs after the fixture renders.
  describe('anchoring', () => {
    beforeEach(() =>
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        cb(0);
        return 0;
      }),
    );

    // Detached fixture (not renderList/render()) of `messages` with canLoadOlder on and the
    // scroller's geometry stubbed. Container top 0; first .vpad tracks -scrollTop so
    // rowsRegionTop resolves to 0; $0-$4 sit above the viewport top. Each test stubs $5.
    function detachedAnchoringList(
      messages: ReturnType<typeof many>,
      scrollTop: { get: () => number; set: (value: number) => void },
    ) {
      TestBed.overrideComponent(MessageListComponent, {
        remove: { imports: [MessageComposerComponent] },
        add: { imports: [MockComponent(MessageComposerComponent)] },
      });
      const fixture = TestBed.createComponent(MessageListComponent);
      fixture.componentRef.setInput('canLoadOlder', true);
      fixture.componentRef.setInput('messages', messages);
      fixture.detectChanges();
      const cmp = fixture.componentInstance;
      const scroll = (fixture.nativeElement as HTMLElement).querySelector(
        '.scroll',
      ) as HTMLElement;
      setScrollGeometry(scroll, {
        scrollTop,
        clientHeight: 600,
        scrollHeight: messages.length * EST,
      });
      scroll.getBoundingClientRect = () => rect(0);
      (scroll.querySelector('.vpad') as HTMLElement).getBoundingClientRect =
        () => rect(-scrollTop.get());
      for (const id of ['$0', '$1', '$2', '$3', '$4']) {
        (
          scroll.querySelector(`[data-mid="${id}"]`) as HTMLElement
        ).getBoundingClientRect = () => rect(-100, -50);
      }
      return { fixture, cmp, scroll };
    }

    it('backfills an empty projection that still has history behind it', () => {
      const fixture = TestBed.createComponent(MessageListComponent);
      let emits = 0;
      fixture.componentInstance.loadOlder.subscribe(() => emits++);
      fixture.detectChanges();

      fixture.componentRef.setInput('messages', []);
      fixture.componentRef.setInput('canLoadOlder', true);
      fixture.detectChanges();
      // No oldest event known yet: nothing to page back from, so no request. (Pins the null
      // sentinel in lastBackfillOldestId.)
      expect(emits).toBe(0);

      fixture.componentRef.setInput('oldestEventId', '$join');
      fixture.detectChanges();
      expect(emits).toBe(1);

      fixture.componentRef.setInput('oldestEventId', '$older-join');
      fixture.detectChanges();
      expect(emits).toBe(2);
    });

    it('backfills a short room until it fills, then stops (id-based guard)', () => {
      // A detached TestBed fixture (not ATL render()) is deliberate: render()
      // attaches the component to ApplicationRef, so the signal write from the
      // synchronous-rAF backfill re-enters the zoneless scheduler ("cannot
      // synchronously execute watches while scheduling"). A detached fixture only
      // ticks on our explicit fixture.detectChanges().
      const fixture = TestBed.createComponent(MessageListComponent);
      fixture.componentRef.setInput('canLoadOlder', true);
      fixture.detectChanges();

      let emits = 0;
      fixture.componentInstance.loadOlder.subscribe(() => emits++);

      // jsdom has no layout → the viewport always reads "not full" → backfill engages.
      // The guard tracks the oldest RAW event (bound from TimelineService), not the oldest
      // rendered row, so a page of events the projection drops still counts as progress.
      fixture.componentRef.setInput('messages', [
        msg('$b', '@a:hs', 'A', 2000),
        msg('$c', '@a:hs', 'A', 3000),
      ]);
      fixture.componentRef.setInput('oldestEventId', '$b');
      fixture.detectChanges();
      expect(emits).toBe(1);

      // Older $a prepended, $b dropped (same length) → oldest moved → keep going.
      fixture.componentRef.setInput('messages', [
        msg('$a', '@a:hs', 'A', 1000),
        msg('$c', '@a:hs', 'A', 3000),
      ]);
      fixture.componentRef.setInput('oldestEventId', '$a');
      fixture.detectChanges();
      expect(emits).toBe(2);

      // A live message but no prepend (oldest unchanged) → backfill stops.
      fixture.componentRef.setInput('messages', [
        msg('$a', '@a:hs', 'A', 1000),
        msg('$c', '@a:hs', 'A', 3000),
        msg('$d', '@a:hs', 'A', 4000),
      ]);
      fixture.detectChanges();
      expect(emits).toBe(2);
    });

    it('restores from the rendered anchor instead of fresh row-height estimates', () => {
      // Detached fixture (not renderList/render()), like the backfill test above:
      // render() attaches the component to ApplicationRef, so the synchronous-rAF
      // anchor restore re-enters the zoneless scheduler ("cannot synchronously
      // execute watches while scheduling"). A detached fixture only ticks on our
      // explicit fixture.detectChanges().
      // 30 rows is short → all rendered
      let st = 100; // < AUTO_LOAD_THRESHOLD_PX (150) → triggers load-older
      const { fixture, cmp, scroll } = detachedAnchoringList(many(30), {
        get: () => st,
        set: (v: number) => (st = v),
      });
      let prependedHeight = 0;
      (
        scroll.querySelector('[data-mid="$5"]') as HTMLElement
      ).getBoundingClientRect = () =>
        rect(
          40 + prependedHeight - (st - 100),
          40 + prependedHeight - (st - 100) + EST,
        ); // physical row position follows the scroller's scrollTop

      cmp.onScroll(); // captures anchor $5 (offset 40), sets pendingPrepend, emits
      fixture.componentRef.setInput('loadingOlder', true);
      fixture.detectChanges();
      // A second scroll while the request is outstanding chooses a new read position.
      st = 120;
      cmp.onScroll(); // the same row is now 20px below the viewport top
      fixture.componentRef.setInput('loadingOlder', false);

      // Prepend five short rows. Their real 22px DOM heights are available immediately,
      // while the prefix still treats each unmeasured row as EST (64px). Restoring from
      // that prefix would jump to 600; the rendered anchor moved by only 110px.
      prependedHeight = 5 * 22;
      fixture.componentRef.setInput('messages', [
        ...['$p0', '$p1', '$p2', '$p3', '$p4'].map((id, i) =>
          msg(id, '@a:hs', 'A', 1 + i),
        ),
        ...many(30),
      ]);
      fixture.detectChanges(); // render the prepend, then restore the anchor

      // Preserve the new 20px viewport offset: previous 120 + real prepend height 110.
      expect(st).toBe(230);
      // The browser emits a scroll event for the correction itself; acknowledge that
      // expected write before testing a later observer batch.
      cmp.onScroll();

      // A late measurement can move the rendered anchor after the first restore. The
      // active prepend lock must restore it again instead of allowing that reflow to
      // overwrite the reader's position.
      const restoreFrames: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        restoreFrames.push(cb);
        return restoreFrames.length;
      });
      prependedHeight += 407;
      const prependedRow = scroll.querySelector('[data-mid="$p0"]') as Element;
      rowObserver().emit([resizeEntry(prependedRow, 22)]);
      for (const frame of restoreFrames) {
        frame(0);
      }
      expect(st).toBe(637);

      // Queue another correction, then move before its frame runs. A real user movement
      // invalidates the captured generation and the queued callback must do nothing.
      prependedHeight += 10;
      rowObserver().emit([resizeEntry(prependedRow, 23)]);
      st = 250;
      cmp.onScroll();
      for (const frame of restoreFrames.splice(0)) {
        frame(0);
      }
      expect(st).toBe(250);

      // A room switch cancels an already-queued restore, even when no user scroll occurs.
      st = 0;
      const state = cmp as unknown as {
        prependAnchorActive: boolean;
        prependAnchorId: string;
        prependAnchorOffset: number;
      };
      state.prependAnchorActive = true;
      state.prependAnchorId = '$5';
      state.prependAnchorOffset = 40;
      rowObserver().emit([resizeEntry(prependedRow, 24)]);
      fixture.componentRef.setInput('roomId', 'room-after-reset');
      fixture.detectChanges();
      for (const frame of restoreFrames.splice(0)) {
        frame(0);
      }
      expect(st).toBe(0);
    });

    it.each([0, 85])(
      'preserves the row offset when a user scrolls to %d before the queued prepend restore runs',
      (userScrollTop) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          let st = 100;
          const { fixture, cmp, scroll } = detachedAnchoringList(many(30), {
            get: () => st,
            set: (v: number) => (st = v),
          });
          const anchor = scroll.querySelector('[data-mid="$5"]') as HTMLElement;
          anchor.getBoundingClientRect = () =>
            rect(
              40 + (scroll.querySelector('.load-older') ? 36 : 0) - (st - 100),
              40 +
                (scroll.querySelector('.load-older') ? 36 : 0) -
                (st - 100) +
                EST,
            );

          cmp.onScroll();
          fixture.componentRef.setInput('loadingOlder', true);
          fixture.detectChanges();

          // The browser has moved the viewport, but its scroll event has not reached Angular yet.
          st = userScrollTop;
          const offsetBeforeRender = anchor.getBoundingClientRect().top;
          vi.advanceTimersByTime(200);
          fixture.detectChanges();

          expect(scroll.querySelector('.load-older')).not.toBeNull();
          expect(st).toBe(userScrollTop + 36);
          expect(anchor.getBoundingClientRect().top).toBe(offsetBeforeRender);
        } finally {
          vi.useRealTimers();
        }
      },
    );

    // The page lands in the same frame as a scroll whose event has not reached Angular yet
    // (seen in the browser: a jump's smooth scroll near the top asks for history, then the
    // reader scrolls back down before the empty page answers). The restore must anchor on
    // where the reader went, not drag them back to where the request was made.
    it.each([
      ['an empty page', 0],
      ['a page of history', 5],
    ])(
      'keeps a scroll made while %s was loading when it lands',
      (_label, prepended) => {
        let st = 100;
        const { fixture, cmp, scroll } = detachedAnchoringList(many(30), {
          get: () => st,
          set: (v: number) => (st = v),
        });
        // $5 sits 40px below the top at scrollTop 100; each rendered 22px prepended row
        // pushes it down.
        const anchor = scroll.querySelector('[data-mid="$5"]') as HTMLElement;
        const anchorTop = () =>
          40 +
          22 * scroll.querySelectorAll('[data-mid^="$p"]').length -
          (st - 100);
        anchor.getBoundingClientRect = () =>
          rect(anchorTop(), anchorTop() + EST);

        cmp.onScroll(); // near the top: captures $5 at 40px and asks for history
        fixture.componentRef.setInput('loadingOlder', true);
        fixture.detectChanges();

        // The reader moves; the browser has not delivered that scroll event yet.
        st = 130;
        const offsetBeforePage = anchorTop();

        fixture.componentRef.setInput('loadingOlder', false);
        fixture.componentRef.setInput('messages', [
          ...Array.from({ length: prepended }, (_, i) =>
            msg(`$p${i}`, '@a:hs', 'A', 1 + i),
          ),
          ...many(30),
        ]);
        fixture.detectChanges();

        expect(st).toBe(130 + 22 * prepended);
        expect(anchorTop()).toBe(offsetBeforePage);
      },
    );

    it('falls back to prefix offsets when a large prepend windows the anchor out', () => {
      TestBed.overrideComponent(MessageListComponent, {
        remove: { imports: [MessageComposerComponent] },
        add: { imports: [MockComponent(MessageComposerComponent)] },
      });
      const fixture = TestBed.createComponent(MessageListComponent);
      fixture.componentRef.setInput('messages', many(120));
      fixture.detectChanges();
      const container = fixture.nativeElement as HTMLElement;
      const cmp = fixture.componentInstance;
      const scroll = container.querySelector('.scroll') as HTMLElement;
      let st = 100;
      setScrollGeometry(scroll, {
        scrollTop: {
          get: () => st,
          set: (v: number) => (st = v),
        },
        clientHeight: 600,
        scrollHeight: 120 * EST,
      });
      scroll.getBoundingClientRect = () => rect(0);

      // Leave the pinned-bottom window first, without arming a backfill. This renders the
      // top window where the reference row lives.
      cmp.onScroll();
      fixture.detectChanges();
      (scroll.querySelector('.vpad') as HTMLElement).getBoundingClientRect =
        () => rect(-st);
      for (const id of ['$0', '$1', '$2', '$3', '$4']) {
        (
          scroll.querySelector(`[data-mid="${id}"]`) as HTMLElement
        ).getBoundingClientRect = () => rect(-100, -50);
      }
      (
        scroll.querySelector('[data-mid="$5"]') as HTMLElement
      ).getBoundingClientRect = () => rect(40, 40 + EST);

      fixture.componentRef.setInput('canLoadOlder', true);
      fixture.detectChanges();
      cmp.onScroll(); // captures $5, then asks for history
      expect(
        (cmp as unknown as { prependAnchorId: string }).prependAnchorId,
      ).toBe('$5');

      // Thirty estimated rows put old $5 at index 35, beyond the top window's 800px
      // overscan. Its element is gone when the restore runs, so only the prefix fallback
      // can preserve the captured offset.
      fixture.componentRef.setInput('messages', [
        ...Array.from({ length: 30 }, (_, i) =>
          msg(`$p${i}`, '@a:hs', 'A', i + 1),
        ),
        ...many(120),
      ]);
      fixture.detectChanges();
      expect(st).toBe(35 * EST - 40);
    });
  });

  it('offers the jump-to-unread pill while the divider is windowed out, and jumping renders it', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const { fixture, container } = await renderList({ messages: many(200) });
    const cmp = fixture.componentInstance;
    const scroll = container.querySelector('.scroll') as HTMLElement;
    let st = 0;
    setScrollGeometry(scroll, {
      scrollTop: {
        get: () => st,
        set: (v: number) => (st = v),
      },
    });

    fixture.componentRef.setInput('firstUnreadId', '$20');
    fixture.detectChanges();
    // Pinned to the newest rows, so the divider above $20 is not in the DOM.
    expect(
      scroll.querySelector('[data-testid=new-messages-divider]'),
    ).toBeNull();
    // The base schedules this on a frame (stubbed out in this file); run it directly.
    (cmp as unknown as { updateJumpToUnread(): void }).updateJumpToUnread();
    fixture.detectChanges();
    expect(
      container.querySelector('[data-testid=jump-to-unread]'),
    ).not.toBeNull();

    cmp.jumpToUnread();
    fixture.detectChanges();
    expect(
      scroll.querySelector('[data-testid=new-messages-divider]'),
    ).not.toBeNull();
  });

  describe('jump-to-unread pill arrow', () => {
    async function pillText(unreadId: string, scrolledUp: boolean) {
      const { fixture, container } = await renderList({ messages: many(200) });
      const cmp = fixture.componentInstance;
      const scroll = container.querySelector('.scroll') as HTMLElement;
      let st = 100;
      setScrollGeometry(scroll, {
        scrollTop: { get: () => st, set: (v: number) => (st = v) },
        clientHeight: 600,
        scrollHeight: 200 * EST,
      });
      if (scrolledUp) {
        cmp.onScroll();
        fixture.detectChanges();
      }
      fixture.componentRef.setInput('firstUnreadId', unreadId);
      fixture.detectChanges();
      (cmp as unknown as { updateJumpToUnread(): void }).updateJumpToUnread();
      fixture.detectChanges();
      return container
        .querySelector('[data-testid=jump-to-unread]')
        ?.textContent?.trim();
    }

    it('points up when the first unread is above the viewport', async () => {
      // Pinned to the newest rows, so $20 is far above.
      expect(await pillText('$20', false)).toBe('↑ New messages');
    });

    it.each([
      ['below', '$190', '↓ New messages'],
      ['above', '$20', '↑ New messages'],
    ])(
      'points %s the window when the divider is not rendered',
      async (_where, unread, text) => {
        const { fixture, container } = await renderList({
          messages: many(200),
        });
        const cmp = fixture.componentInstance;
        const scroll = container.querySelector('.scroll') as HTMLElement;
        setScrollGeometry(scroll, {
          scrollTop: { get: () => 100 * EST, set: () => undefined },
          clientHeight: 600,
          scrollHeight: 200 * EST,
        });
        cmp.onScroll();
        fixture.detectChanges();
        fixture.componentRef.setInput('firstUnreadId', unread);
        fixture.detectChanges();

        (cmp as unknown as { updateJumpToUnread(): void }).updateJumpToUnread();
        fixture.detectChanges();

        expect(
          container
            .querySelector('[data-testid=jump-to-unread]')
            ?.textContent?.trim(),
        ).toBe(text);
      },
    );

    it('follows a collapsed membership run holding the first unread', async () => {
      // $150–$153 are membership changes folded into one run row, so the first
      // unread ($150) has no row of its own: the pill must follow the run's row.
      const messages = many(200).map((m, i) =>
        i >= 150 && i < 154
          ? { ...m, kind: 'event' as const, summary: `A joined ${m.id}` }
          : m,
      );
      const { fixture, container } = await renderList({ messages });
      const cmp = fixture.componentInstance;
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const view = { st: 100 * EST };
      setScrollGeometry(scroll, {
        scrollTop: { get: () => view.st, set: () => undefined },
        clientHeight: 600,
        scrollHeight: 197 * EST,
      });
      const pillAt = (top: number) => {
        view.st = top;
        cmp.onScroll();
        fixture.detectChanges();
        (cmp as unknown as { updateJumpToUnread(): void }).updateJumpToUnread();
        fixture.detectChanges();
        return container
          .querySelector('[data-testid=jump-to-unread]')
          ?.textContent?.trim();
      };
      cmp.onScroll();
      fixture.detectChanges();
      fixture.componentRef.setInput('firstUnreadId', '$150');
      fixture.detectChanges();
      expect(cmp.unreadRowId()).toBe('group:$153');
      expect(container.querySelector('[data-mid="group:$153"]')).toBeNull();

      expect(pillAt(100 * EST)).toBe('↓ New messages');
      expect(pillAt(190 * EST)).toBe('↑ New messages');

      pillAt(150 * EST - 300);
      const divider = scroll.querySelector(
        '[data-testid=new-messages-divider]',
      ) as HTMLElement;
      expect(divider).not.toBeNull();
      Object.defineProperty(divider, 'offsetTop', { value: 150 * EST });
      expect(pillAt(150 * EST - 299)).toBeUndefined();
    });

    it.each([
      ['below the viewport', 5000, '↓ New messages'],
      ['above the viewport', 10, '↑ New messages'],
    ])('uses the rendered divider when it is %s', async (_where, top, text) => {
      const { fixture, container } = await renderList({ messages: many(10) });
      const cmp = fixture.componentInstance;
      const scroll = container.querySelector('.scroll') as HTMLElement;
      setScrollGeometry(scroll, {
        scrollTop: { get: () => 1000, set: () => undefined },
        clientHeight: 600,
        scrollHeight: 10_000,
      });
      fixture.componentRef.setInput('firstUnreadId', '$5');
      fixture.detectChanges();
      const divider = scroll.querySelector(
        '[data-testid=new-messages-divider]',
      ) as HTMLElement;
      Object.defineProperty(divider, 'offsetTop', { value: top });

      (cmp as unknown as { updateJumpToUnread(): void }).updateJumpToUnread();
      fixture.detectChanges();

      expect(
        container
          .querySelector('[data-testid=jump-to-unread]')
          ?.textContent?.trim(),
      ).toBe(text);
    });

    it('points down when you scrolled up and the first unread is below', async () => {
      // Reading near the top of history, so a message that just arrived is far below.
      expect(await pillText('$190', true)).toBe('↓ New messages');
    });
  });

  describe('scroll events and change detection', () => {
    async function scrolledTo(top: number) {
      const rendered = await renderList({
        messages: many(200),
        canLoadOlder: true,
      });
      const scroll = rendered.container.querySelector('.scroll') as HTMLElement;
      const view = { st: top };
      setScrollGeometry(scroll, {
        scrollTop: { get: () => view.st, set: (v: number) => (view.st = v) },
        clientHeight: 600,
        scrollHeight: 200 * EST,
      });
      const scrollTo = (next: number) => {
        view.st = next;
        scroll.dispatchEvent(new Event('scroll'));
      };
      scrollTo(top);
      rendered.fixture.detectChanges();
      await rendered.fixture.whenStable();
      return { ...rendered, scroll, scrollTo };
    }

    it('keeps the same window and rendered rows for a scroll that stays inside it', async () => {
      const { fixture, scrollTo } = await scrolledTo(5000);
      const cmp = fixture.componentInstance;
      const rows = cmp.windowedRows();

      scrollTo(5001);

      expect(cmp.windowedRows()).toBe(rows);
    });

    it('re-checks no rows for a scroll that stays inside the window', async () => {
      const { fixture, scrollTo } = await scrolledTo(5000);
      // Called per rendered row whenever the template is checked.
      const checked = vi.spyOn(
        fixture.componentInstance as unknown as {
          rowCaps(row: unknown): unknown;
        },
        'rowCaps',
      );

      scrollTo(5001);
      await fixture.whenStable();

      expect(checked).not.toHaveBeenCalled();
      // A scroll that moves the window still renders it.
      scrollTo(9000);
      await fixture.whenStable();
      expect(checked).toHaveBeenCalled();
    });

    it('still asks for older history from a scroll event near the top', async () => {
      const { fixture, scrollTo } = await scrolledTo(5000);
      const loadOlder = vi.fn();
      fixture.componentInstance.loadOlder.subscribe(loadOlder);

      scrollTo(40);

      expect(loadOlder).toHaveBeenCalledOnce();
    });

    it('shows the unread pill from a scroll event and hides it once the divider is on screen', async () => {
      const { fixture, container, scroll, scrollTo } = await scrolledTo(5000);
      fixture.componentRef.setInput('firstUnreadId', '$190');
      fixture.detectChanges();

      scrollTo(5001);
      fixture.detectChanges();
      const pill = () =>
        container
          .querySelector('[data-testid=jump-to-unread]')
          ?.textContent?.trim();
      expect(pill()).toBe('↓ New messages');

      scrollTo(190 * EST - 300);
      fixture.detectChanges();
      const divider = scroll.querySelector(
        '[data-testid=new-messages-divider]',
      ) as HTMLElement;
      Object.defineProperty(divider, 'offsetTop', { value: 190 * EST });
      scrollTo(190 * EST - 299);
      fixture.detectChanges();
      expect(pill()).toBeUndefined();
    });
  });

  describe('windowed input', () => {
    it('renders every row, with empty spacers, when windowing is off', async () => {
      const { fixture, container } = await renderList({
        messages: many(200),
        windowed: false,
      });
      expect(container.querySelectorAll('.msg')).toHaveLength(200);
      expect(
        [...container.querySelectorAll<HTMLElement>('.vpad')].map(
          (p) => p.style.height,
        ),
      ).toEqual(['0px', '0px']);
      expect(fixture.componentInstance.windowedRows()).toHaveLength(200);
    });

    it('re-windows in place, keeping the reader, when windowing is switched off and on', async () => {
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
      cmp.onScroll();
      fixture.detectChanges();
      const reading = `$${Math.floor(5000 / EST)}`; // the row at the viewport top
      expect(scroll.querySelector(`[data-mid="${reading}"]`)).not.toBeNull();
      expect(scroll.querySelectorAll('.msg').length).toBeLessThan(200);

      fixture.componentRef.setInput('windowed', false);
      fixture.detectChanges();
      expect(fixture.componentInstance).toBe(cmp);
      expect(scroll.querySelectorAll('.msg')).toHaveLength(200);
      expect(cmp.topPad()).toBe(0);
      expect(st).toBe(5000);

      fixture.componentRef.setInput('windowed', true);
      fixture.detectChanges();
      expect(scroll.querySelector(`[data-mid="${reading}"]`)).not.toBeNull();
      expect(cmp.topPad()).toBeGreaterThan(0);
      expect(st).toBe(5000);
    });
  });
  describe('hover while scrolling (#1288)', () => {
    afterEach(() => vi.useRealTimers());

    it('holds row hover work while the list scrolls, and settles once it stops', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { fixture, container } = await renderList({ messages: many(10) });
      const scroll = container.querySelector('.scroll') as HTMLElement;
      const activity = fixture.debugElement.injector.get(
        TimelineScrollActivity,
      );
      const hovered = vi.fn();

      scroll.dispatchEvent(new Event('scroll'));
      expect(activity.active).toBe(true);
      activity.defer(hovered);

      // A scroll that keeps going keeps holding it.
      vi.advanceTimersByTime(100);
      scroll.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(100);
      expect(activity.active).toBe(true);
      expect(hovered).not.toHaveBeenCalled();

      vi.advanceTimersByTime(60);
      expect(activity.active).toBe(false);
      expect(hovered).toHaveBeenCalledOnce();
    });

    it('drops a pending restore when the list is destroyed', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { fixture, container } = await renderList({ messages: many(10) });
      const set = vi.spyOn(globalThis, 'setTimeout');
      container.querySelector('.scroll')!.dispatchEvent(new Event('scroll'));
      const idle = set.mock.calls.findIndex(([, ms]) => ms === 150);
      expect(idle).toBeGreaterThanOrEqual(0);
      const handle = set.mock.results[idle].value;
      const clear = vi.spyOn(globalThis, 'clearTimeout');

      fixture.destroy();

      expect(clear).toHaveBeenCalledWith(handle);
    });
  });

  it('asks for no history once destroyed before its fill frame', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const { fixture } = await render(MessageListComponent, {
      inputs: { messages: many(2), canLoadOlder: true, oldestEventId: '$0' },
      imports: [MockComponent(MessageComposerComponent)],
    });

    fixture.destroy();
    for (const frame of frames.splice(0)) frame(0);

    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('NG0953'));
  });

  describe('typing row', () => {
    it('shows the typing row with or without its composer', async () => {
      const { container } = await render(MessageListComponent, {
        inputs: { composerEnabled: false, typingNames: ['Ada'] },
        imports: [MockComponent(MessageComposerComponent)],
      });

      expect(container.querySelector('trn-typing-indicator')).not.toBeNull();
    });

    it('leaves the typing row to a host that turns it off', async () => {
      const { container } = await render(MessageListComponent, {
        inputs: { showTyping: false, typingNames: ['Ada'] },
        imports: [MockComponent(MessageComposerComponent)],
      });

      expect(container.querySelector('trn-typing-indicator')).toBeNull();
    });
  });

  describe('canThread', () => {
    it('passes no thread summaries and offers no thread action when off', async () => {
      const summary = {
        rootEventId: '$0',
        rootPreview: 'root',
        rootSenderName: 'A',
        replyCount: 1,
        latestReplyTs: 1000,
        latestActivityTs: 1000,
        latestReplyPreview: 'reply',
        latestReplySenderName: 'B',
        participants: [],
        rootShield: null,
        latestReplyShield: null,
        unreadCount: 0,
        highlight: false,
      };
      const { fixture, container } = await render(MessageListComponent, {
        inputs: {
          messages: many(2),
          threadSummaries: { $0: summary },
          canThread: false,
        },
        imports: [MockComponent(MessageComposerComponent)],
      });
      const cmp = fixture.componentInstance;

      expect(container.querySelector('trn-message-thread-summary')).toBeNull();
      expect(cmp.threadContinuationIds().size).toBe(0);
      expect(cmp.rowCaps(cmp.rows()[0]).canThread).toBe(false);

      fixture.componentRef.setInput('canThread', true);
      fixture.detectChanges();
      expect(
        container.querySelector('trn-message-thread-summary'),
      ).not.toBeNull();
      expect(cmp.rowCaps(cmp.rows()[0]).canThread).toBe(true);
    });
  });

  describe('readOnly', () => {
    it('offers no row actions, reactions or poll votes', async () => {
      const { fixture, container } = await render(MessageListComponent, {
        inputs: {
          readOnly: true,
          messages: [
            msg('$0', '@a:hs', 'A', 1000),
            {
              ...msg('$1', '@a:hs', 'A', 2000),
              isOwn: true,
              status: 'failed' as const,
              reactions: [
                { key: '👍', count: 1, reacted: false, reactors: ['@b:hs'] },
              ],
            },
            {
              ...msg('$2', '@a:hs', 'A', 3000),
              isOwn: true,
              poll: {
                id: '$2',
                question: 'Best fruit?',
                ended: false,
                totalVotes: 0,
                maxSelections: 1,
                options: [{ id: 'a0', text: 'Apple', votes: 0, chosen: false }],
              },
            },
          ],
        },
        imports: [MockComponent(MessageComposerComponent)],
      });
      const cmp = fixture.componentInstance;

      expect(cmp.rowCaps(cmp.rows()[0]).readOnly).toBe(true);
      expect(container.querySelector('[tabindex="0"].msg')).toBeNull();
      expect(container.textContent).not.toContain('Failed to send');
      const pill = container.querySelector<HTMLButtonElement>('.reaction');
      expect(pill?.disabled).toBe(true);
      const option = [...container.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Apple'),
      );
      expect(option?.disabled).toBe(true);
      expect(container.textContent).not.toContain('End poll');
    });
  });
});
