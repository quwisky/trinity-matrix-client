import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  MediaPipeline,
  type PresentedMediaReference,
} from '@trinity/data-access/media';
import {
  ConversationRuntime,
  type AttachmentItem,
  type AttachmentsState,
  type LinkItem,
} from '@trinity/data-access/timeline';
import { fireEvent, render } from '@trinity/testing';
import { MockComponent } from 'ng-mocks';
import { EMPTY, NEVER, of, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TestIntersectionObserver,
  stubIntersectionObserver,
} from '../testing/intersection-observer.stub';
import { MessageContextComponent } from '../message-context/message-context.component';
import { RoomMediaPanelComponent } from './room-media-panel.component';

const MARCH = Date.UTC(2026, 2, 10, 12);
const FEBRUARY = Date.UTC(2026, 1, 10, 12);

function item(
  eventId: string,
  kind: AttachmentItem['media']['kind'],
  over: Partial<AttachmentItem> = {},
): AttachmentItem {
  return {
    eventId,
    senderId: '@alice:hs',
    senderName: 'Alice',
    ts: MARCH,
    media: {
      id: eventId,
      kind,
      filename: `${eventId.slice(1)}.bin`,
      mimeType: 'application/octet-stream',
    } as AttachmentItem['media'],
    shield: null,
    threadRootId: null,
    ...over,
  };
}

function link(
  eventId: string,
  urls: string[],
  over: Partial<LinkItem> = {},
): LinkItem {
  return {
    eventId,
    senderId: '@alice:hs',
    senderName: 'Alice',
    ts: MARCH,
    shield: null,
    threadRootId: null,
    urls,
    ...over,
  };
}

async function renderPanel(
  options: {
    items?: AttachmentItem[];
    links?: LinkItem[];
    state?: AttachmentsState;
    linksState?: AttachmentsState;
    unreadable?: number;
    resolveMedia?: (
      media: PresentedMediaReference,
      variant: string,
    ) => Observable<string>;
    farTarget?: string | null;
  } = {},
) {
  const items = signal<readonly AttachmentItem[]>(options.items ?? []);
  const state = signal(options.state ?? 'done');
  const linksState = signal(options.linksState ?? options.state ?? 'done');
  const attachments = {
    items: items.asReadonly(),
    state: state.asReadonly(),
    links: signal<readonly LinkItem[]>(options.links ?? []).asReadonly(),
    linksState: linksState.asReadonly(),
    unreadable: signal(options.unreadable ?? 0).asReadonly(),
    open: vi.fn(),
    loadMore: vi.fn(),
  };
  const focused = signal<object | null>({});
  const selected: string[] = [];
  const threads: { rootEventId: string; eventId: string }[] = [];
  const drop = vi.fn();
  let farTargetClosed = 0;
  // The view has its own spec; here only its inputs and outputs matter.
  TestBed.overrideComponent(RoomMediaPanelComponent, {
    remove: { imports: [MessageContextComponent] },
    add: { imports: [MockComponent(MessageContextComponent)] },
  });
  const view = await render(RoomMediaPanelComponent, {
    inputs: { roomId: '!r:hs', farTarget: options.farTarget ?? null },
    on: {
      farTargetClosed: () => {
        farTargetClosed += 1;
      },
      selected: (eventId: string) => selected.push(eventId),
      selectedThread: (hit: { rootEventId: string; eventId: string }) =>
        threads.push(hit),
    },
    providers: [
      { provide: ConversationRuntime, useValue: { attachments, focused } },
      {
        provide: MediaPipeline,
        useValue: {
          resolveMedia: options.resolveMedia ?? (() => EMPTY),
          sameMedia: () => false,
          pin: () => undefined,
          unpin: () => undefined,
          drop,
        },
      },
    ],
  });
  return {
    ...view,
    attachments,
    items,
    state,
    linksState,
    focused,
    selected,
    threads,
    drop,
    farTargetClosed: () => farTargetClosed,
    contextView: () =>
      view.fixture.debugElement.query(By.directive(MessageContextComponent)),
  };
}

const all = (container: HTMLElement, testId: string) => [
  ...container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
];

/** Report `target` near its scroller (or not) to whichever observer watches it. */
function report(target: Element, near: boolean): void {
  for (const observer of TestIntersectionObserver.instances) {
    observer.report(target, near);
  }
}

describe('RoomMediaPanelComponent', () => {
  // jsdom has none, and a tile waits for one to say it is near the viewport.
  beforeEach(() => stubIntersectionObserver());
  afterEach(() => {
    vi.unstubAllGlobals();
    // The overlay outlives the fixture.
    document
      .querySelectorAll('.cdk-overlay-container')
      .forEach((el) => el.remove());
  });

  describe('a tile and the viewport', () => {
    const tile = (cell: Element) => cell.querySelector('trn-media-attachment');
    const placeholder = (cell: Element) =>
      cell.querySelector('.room-media__placeholder');

    it('shows its attachment only while it is near, over a placeholder in the same cell', async () => {
      const { container, fixture } = await renderPanel({
        items: [item('$photo', 'image'), item('$other', 'image')],
      });
      const [cell, other] = all(container, 'room-media-item');
      expect(tile(cell)).toBeNull();
      expect(placeholder(cell)).not.toBeNull();

      report(cell, true);
      fixture.detectChanges();
      expect(tile(cell)).not.toBeNull();
      expect(placeholder(cell)).toBeNull();
      expect(tile(other)).toBeNull();

      report(cell, false);
      fixture.detectChanges();
      expect(tile(cell)).toBeNull();
      expect(placeholder(cell)).not.toBeNull();
      expect(all(container, 'room-media-item')[0]).toBe(cell);

      report(cell, true);
      fixture.detectChanges();
      expect(tile(cell)).not.toBeNull();
    });

    it('cancels a thumbnail still loading when its tile scrolls away', async () => {
      const photo = item('$photo', 'image');
      const { container, fixture, drop } = await renderPanel({
        items: [photo],
        resolveMedia: () => NEVER,
      });
      const [cell] = all(container, 'room-media-item');
      report(cell, true);
      fixture.detectChanges();
      report(tile(cell)!, true);
      expect(drop).not.toHaveBeenCalled();

      report(cell, false);
      fixture.detectChanges();

      expect(drop).toHaveBeenCalledWith(photo.media, 'thumbnail', null);
    });

    it('keeps a tile whose video was started', async () => {
      const { container, fixture } = await renderPanel({
        items: [item('$clip', 'video')],
        resolveMedia: () => of('blob:clip'),
      });
      const [cell] = all(container, 'room-media-item');
      report(cell, true);
      fixture.detectChanges();
      fireEvent.click(cell.querySelector('.media--poster')!);
      fixture.detectChanges();
      expect(cell.querySelector('video')).not.toBeNull();

      report(cell, false);
      fixture.detectChanges();

      expect(cell.querySelector('video')).not.toBeNull();
    });

    it('lets a tile kept for focus go when focus leaves it', async () => {
      const { container, fixture } = await renderPanel({
        items: [item('$photo', 'image')],
      });
      const [cell] = all(container, 'room-media-item');
      report(cell, true);
      fixture.detectChanges();
      const button = cell.querySelector<HTMLElement>('button.media--image')!;
      button.focus();
      report(cell, false);
      fixture.detectChanges();
      expect(tile(cell)).not.toBeNull();

      button.blur();
      fixture.detectChanges();

      expect(tile(cell)).toBeNull();
    });

    it('lets a tile kept for its video go at the next report after the video ended', async () => {
      const { container, fixture } = await renderPanel({
        items: [item('$clip', 'video'), item('$other', 'image')],
        resolveMedia: () => of('blob:clip'),
      });
      const [cell, other] = all(container, 'room-media-item');
      report(cell, true);
      fixture.detectChanges();
      fireEvent.click(cell.querySelector('.media--poster')!);
      fixture.detectChanges();
      report(cell, false);
      fixture.detectChanges();
      fireEvent(cell.querySelector('video')!, new Event('ended'));
      fixture.detectChanges();
      expect(tile(cell)).not.toBeNull();

      report(other, true);
      fixture.detectChanges();

      expect(tile(cell)).toBeNull();
      expect(tile(other)).not.toBeNull();
    });

    it('renders every tile and loads it where nothing can observe the viewport', async () => {
      vi.stubGlobal('IntersectionObserver', undefined);
      const resolveMedia = vi.fn(() => of('blob:photo'));
      const { container, fixture } = await renderPanel({
        items: [item('$photo', 'image'), item('$other', 'image')],
        resolveMedia,
      });
      fixture.detectChanges();

      const cells = all(container, 'room-media-item');
      expect(cells.map(tile)).not.toContain(null);
      expect(resolveMedia).toHaveBeenCalledTimes(2);
    });
  });

  it('reads the attachments again each time it opens', async () => {
    const { attachments } = await renderPanel();
    expect(attachments.open).toHaveBeenCalledOnce();
  });

  it('reads again when another conversation takes this one’s place', async () => {
    const { attachments, focused, fixture } = await renderPanel();

    focused.set(null);
    fixture.detectChanges();
    focused.set({});
    fixture.detectChanges();

    expect(attachments.open).toHaveBeenCalledTimes(3);
  });

  it('shows images and videos by month, and files under their own tab', async () => {
    const { container, fixture } = await renderPanel({
      items: [
        item('$photo', 'image'),
        item('$clip', 'video'),
        item('$old', 'image', { ts: FEBRUARY }),
        item('$notes', 'file'),
        item('$song', 'audio'),
      ],
    });

    const months = [...container.querySelectorAll('.room-media__month')].map(
      (heading) => heading.textContent?.trim(),
    );
    expect(months).toHaveLength(2);
    expect(months[0]).toContain('2026');
    expect(all(container, 'room-media-item')).toHaveLength(3);

    fireEvent.click(all(container, 'room-media-tab-files')[0]);
    fixture.detectChanges();
    await fixture.whenStable();

    const files = all(container, 'room-media-item');
    expect(files).toHaveLength(2);
    expect(files[0].textContent).toContain('Alice');
  });

  it('shows no context view while nothing is too far back', async () => {
    const { container, contextView } = await renderPanel({
      items: [item('$photo', 'image')],
    });

    expect(contextView()).toBeNull();
    expect(
      container.querySelector<HTMLElement>('trn-side-panel')!.style.display,
    ).toBe('');
  });

  it('shows a message too far back in context, over the hidden list', async () => {
    const { container, contextView } = await renderPanel({
      items: [item('$photo', 'image')],
      farTarget: '$photo',
    });

    const context = contextView().componentInstance;
    expect(context.eventId()).toBe('$photo');
    expect(context.roomId()).toBe('!r:hs');
    expect(context.backLabel()).toBe('Back to media and files');
    expect(context.canOpenInRoom()).toBe(false);
    expect(
      container.querySelector<HTMLElement>('trn-side-panel')!.style.display,
    ).toBe('none');
    expect(all(container, 'room-media-item')).toHaveLength(1);
  });

  it('returns to the list, on the button that was pressed, on back', async () => {
    const { container, fixture, contextView, farTargetClosed } =
      await renderPanel({ items: [item('$photo', 'image')] });
    const [show] = all(container, 'room-media-show');
    fireEvent.click(show);
    fixture.componentRef.setInput('farTarget', '$photo');
    fixture.detectChanges();

    contextView().componentInstance.back.emit();
    fixture.componentRef.setInput('farTarget', null);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(farTargetClosed()).toBe(1);
    expect(contextView()).toBeNull();
    expect(all(container, 'room-media-show')[0]).toBe(show);
    expect(document.activeElement).toBe(show);
  });

  it('shows a message in the chat, or in its thread', async () => {
    const { container, selected, threads } = await renderPanel({
      items: [
        item('$photo', 'image'),
        item('$reply', 'image', { threadRootId: '$root' }),
      ],
    });
    const [first, second] = all(container, 'room-media-show');

    fireEvent.click(first);
    fireEvent.click(second);

    expect(selected).toEqual(['$photo']);
    expect(threads).toEqual([{ rootEventId: '$root', eventId: '$reply' }]);
  });

  it('marks an attachment of doubtful authenticity, on its tile and its file row', async () => {
    const shield = {
      level: 'grey',
      reason: 'Sent from a device its owner hasn’t verified.',
      explanation: 'Only its owner can confirm the device is theirs.',
    } as const;
    const { container, fixture } = await renderPanel({
      items: [
        item('$photo', 'image', { shield }),
        item('$notes', 'file', { shield }),
      ],
    });
    const marked = () =>
      all(container, 'room-media-item').map((row) => [
        row.querySelector('[data-testid="unencrypted-mark-grey"]') !== null,
        row
          .querySelector('[data-testid="room-media-show"]')
          ?.getAttribute('aria-label'),
      ]);
    const expected = (name: string) => [
      [
        true,
        `Show ${name} in chat, sent from a device its owner hasn’t verified.`,
      ],
    ];

    expect(marked()).toEqual(expected('photo.bin'));

    fireEvent.click(all(container, 'room-media-tab-files')[0]);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(marked()).toEqual(expected('notes.bin'));
  });

  it('offers to look further back while the room has more history', async () => {
    const { container, attachments } = await renderPanel({ state: 'more' });

    expect(all(container, 'room-media-empty')[0].textContent).toContain(
      'in the latest messages',
    );
    fireEvent.click(all(container, 'room-media-load-more')[0]);

    expect(attachments.loadMore).toHaveBeenCalledOnce();
  });

  it('says so when the room has none, and counts what it could not read', async () => {
    const { container } = await renderPanel({ unreadable: 2 });

    expect(all(container, 'room-media-empty')[0].textContent).toContain(
      'No images or videos yet',
    );
    expect(all(container, 'room-media-load-more')).toHaveLength(0);
    expect(all(container, 'room-media-unreadable')[0].textContent).toContain(
      '2',
    );
  });

  it('offers another try after a failed read', async () => {
    const { container, attachments } = await renderPanel({ state: 'failed' });

    fireEvent.click(all(container, 'room-media-retry')[0]);

    expect(attachments.loadMore).toHaveBeenCalledOnce();
  });

  const shown = () =>
    document
      .querySelector('.cdk-overlay-container trn-lightbox img')
      ?.getAttribute('src');
  const step = (name: string) =>
    document.querySelector<HTMLButtonElement>(
      `.cdk-overlay-container [data-testid="lightbox-${name}"]`,
    )!;

  /** Render the panel's tiles and open the first photo of the grid. */
  async function openFirstPhoto(
    options: Parameters<typeof renderPanel>[0],
  ): Promise<Awaited<ReturnType<typeof renderPanel>>> {
    const view = await renderPanel({
      resolveMedia: (media) => of(`blob:${media.id}`),
      ...options,
    });
    for (const observer of TestIntersectionObserver.instances) {
      for (const target of [...observer.observed]) {
        observer.report(target, true);
      }
    }
    await view.fixture.whenStable();
    fireEvent.click(view.container.querySelector('button.media--image')!);
    TestBed.tick();
    return view;
  }

  it('steps a photo opened from the grid through the room’s photos, past a video and through a change of the list', async () => {
    const { items } = await openFirstPhoto({
      items: [
        item('$new', 'image'),
        item('$clip', 'video'),
        item('$old', 'image'),
        item('$notes', 'file'),
      ],
    });
    expect(shown()).toBe('blob:$new');
    expect(step('previous').getAttribute('aria-disabled')).toBe('true');

    fireEvent.click(step('next'));
    TestBed.tick();
    expect(shown()).toBe('blob:$old');
    expect(step('next').getAttribute('aria-disabled')).toBe('true');

    // A photo arrives: its month, and the tile the viewer was opened from, render again.
    items.update((list) => [item('$newest', 'image'), ...list]);
    TestBed.tick();
    expect(shown()).toBe('blob:$old');

    fireEvent.click(step('previous'));
    fireEvent.click(step('previous'));
    TestBed.tick();
    expect(shown()).toBe('blob:$newest');
  });

  it('reads further back for Next at the oldest photo, and goes on to the one that arrives', async () => {
    const { attachments, items, state } = await openFirstPhoto({
      items: [item('$only', 'image')],
      state: 'more',
    });
    attachments.loadMore.mockImplementation(() => state.set('loading'));

    fireEvent.click(step('next'));
    TestBed.tick();

    expect(attachments.loadMore).toHaveBeenCalledOnce();
    expect(step('next').getAttribute('aria-busy')).toBe('true');
    expect(shown()).toBe('blob:$only');

    items.update((list) => [...list, item('$older', 'image')]);
    state.set('more');
    TestBed.tick();

    expect(shown()).toBe('blob:$older');
  });

  it('keeps the viewer open, and stepping, when the tile it was opened from is no longer near', async () => {
    const { container, fixture } = await openFirstPhoto({
      items: [item('$new', 'image'), item('$old', 'image')],
    });
    const [cell] = all(container, 'room-media-item');
    expect(shown()).toBe('blob:$new');

    report(cell, false);
    fixture.detectChanges();
    expect(cell.querySelector('trn-media-attachment')).toBeNull();
    expect(shown()).toBe('blob:$new');

    fireEvent.click(step('next'));
    TestBed.tick();
    expect(shown()).toBe('blob:$old');
  });

  it('closes the viewer when the panel goes away', async () => {
    const { fixture } = await openFirstPhoto({
      items: [item('$photo', 'image')],
    });
    expect(shown()).toBe('blob:$photo');

    fixture.destroy();

    expect(document.querySelector('trn-lightbox')).toBeNull();
  });

  describe('the filter', () => {
    const named = (
      eventId: string,
      kind: AttachmentItem['media']['kind'],
      filename: string,
      over: Partial<AttachmentItem> = {},
    ) => {
      const base = item(eventId, kind, over);
      return { ...base, media: { ...base.media, filename } } as AttachmentItem;
    };
    const filter = (container: HTMLElement) =>
      container.querySelector<HTMLInputElement>(
        '[data-testid="room-media-filter"]',
      )!;
    function type(
      view: Awaited<ReturnType<typeof renderPanel>>,
      value: string,
    ): void {
      fireEvent.input(filter(view.container), { target: { value } });
      view.fixture.detectChanges();
    }
    const labels = (container: HTMLElement) =>
      all(container, 'room-media-show').map((button) =>
        button.getAttribute('aria-label'),
      );

    it('has an accessible name', async () => {
      const { container } = await renderPanel();
      expect(filter(container).labels?.[0].textContent).toContain(
        'Filter media and files',
      );
    });

    it('narrows both tabs by filename or sender, whatever the case or accents', async () => {
      const view = await renderPanel({
        items: [
          named('$a', 'image', 'Café-menu.png'),
          named('$b', 'image', 'holiday.png', {
            senderId: '@bob:hs',
            senderName: 'Bob',
            ts: FEBRUARY,
          }),
          named('$c', 'file', 'cafe-prices.pdf'),
          named('$d', 'audio', 'song.ogg', {
            senderId: '@bob:hs',
            senderName: 'Róbert',
          }),
        ],
      });

      type(view, '  CAFE ');
      expect(labels(view.container)).toEqual(['Show Café-menu.png in chat']);
      expect(
        view.container.querySelectorAll('.room-media__month'),
      ).toHaveLength(1);

      type(view, 'bob');
      expect(labels(view.container)).toEqual(['Show holiday.png in chat']);

      fireEvent.click(all(view.container, 'room-media-tab-files')[0]);
      view.fixture.detectChanges();
      await view.fixture.whenStable();
      // By user id: this sender's display name does not contain it.
      expect(labels(view.container)).toEqual(['Show song.ogg in chat']);

      type(view, 'robert');
      expect(labels(view.container)).toEqual(['Show song.ogg in chat']);

      type(view, 'cafe');
      expect(labels(view.container)).toEqual(['Show cafe-prices.pdf in chat']);

      type(view, '');
      expect(all(view.container, 'room-media-item')).toHaveLength(2);
    });

    it('says nothing matches in what was read so far, and still offers to look further back', async () => {
      const view = await renderPanel({
        items: [item('$photo', 'image'), item('$notes', 'file')],
        state: 'more',
      });

      type(view, 'zzz');

      const empty = all(view.container, 'room-media-no-match')[0];
      expect(empty.textContent).toContain('No images or videos match');
      expect(empty.textContent).toContain(
        'Nothing read so far matches “zzz”. Older messages have not been searched.',
      );
      expect(all(view.container, 'room-media-empty')).toHaveLength(0);
      fireEvent.click(all(view.container, 'room-media-load-more')[0]);
      expect(view.attachments.loadMore).toHaveBeenCalledOnce();

      fireEvent.click(all(view.container, 'room-media-tab-files')[0]);
      view.fixture.detectChanges();
      await view.fixture.whenStable();
      expect(
        all(view.container, 'room-media-no-match')[0].textContent,
      ).toContain('No files match');

      view.state.set('done');
      view.fixture.detectChanges();
      expect(
        all(view.container, 'room-media-no-match')[0].textContent,
      ).toContain('Nothing shared in this room matches “zzz”.');

      type(view, '');
      expect(all(view.container, 'room-media-no-match')).toHaveLength(0);
      expect(all(view.container, 'room-media-item')).toHaveLength(1);
    });

    it('claims only what it could read when some messages could not be decrypted', async () => {
      const view = await renderPanel({
        items: [item('$photo', 'image')],
        unreadable: 2,
      });

      type(view, 'zzz');

      expect(
        all(view.container, 'room-media-no-match')[0].textContent,
      ).toContain('Nothing readable in this room matches “zzz”.');
    });

    it('shows only the failure when nothing could be read', async () => {
      const view = await renderPanel({ state: 'failed' });

      type(view, 'zzz');

      expect(all(view.container, 'room-media-no-match')).toHaveLength(0);
      expect(view.container.querySelector('[role="alert"]')).not.toBeNull();

      view.items.set([item('$photo', 'image')]);
      view.fixture.detectChanges();
      expect(all(view.container, 'room-media-no-match')).toHaveLength(1);
    });

    it('keeps a matching tile when the filter takes its month’s first item away', async () => {
      const view = await renderPanel({
        items: [
          named('$a', 'image', 'one.png'),
          named('$b', 'image', 'two.png'),
        ],
      });
      const tile = (cell: Element) =>
        cell.querySelector('trn-media-attachment');
      const match = all(view.container, 'room-media-item')[1];
      report(match, true);
      view.fixture.detectChanges();
      const shown = tile(match);
      expect(shown).not.toBeNull();

      type(view, 'two');
      await view.fixture.whenStable();
      expect(all(view.container, 'room-media-item')).toEqual([match]);
      expect(tile(match)).toBe(shown);

      // The cell that comes back is new and waits its turn; the one that stayed is still watched.
      type(view, '');
      await view.fixture.whenStable();
      const cells = all(view.container, 'room-media-item');
      expect(cells[1]).toBe(match);
      expect(cells.map(tile)).toEqual([null, shown]);
      report(cells[0], true);
      report(match, false);
      view.fixture.detectChanges();
      expect(tile(cells[0])).not.toBeNull();
      expect(tile(match)).toBeNull();
    });

    it('keeps the months apart when a late timestamp repeats one', async () => {
      const view = await renderPanel({
        items: [
          item('$a', 'image'),
          item('$b', 'image', { ts: FEBRUARY }),
          item('$c', 'image'),
        ],
      });

      expect(
        view.container.querySelectorAll('.room-media__month'),
      ).toHaveLength(3);
      type(view, 'c.bin');
      expect(all(view.container, 'room-media-item')).toHaveLength(1);
    });

    it('steps the viewer through the photos the filter shows', async () => {
      const view = await renderPanel({
        resolveMedia: (media) => of(`blob:${media.id}`),
        items: [
          named('$a', 'image', 'trip-1.png'),
          named('$b', 'image', 'receipt.png'),
          named('$c', 'image', 'trip-2.png'),
        ],
      });
      type(view, 'trip');
      await view.fixture.whenStable();
      for (const cell of all(view.container, 'room-media-item')) {
        report(cell, true);
      }
      view.fixture.detectChanges();
      await view.fixture.whenStable();
      fireEvent.click(view.container.querySelector('button.media--image')!);
      TestBed.tick();
      expect(shown()).toBe('blob:$a');

      fireEvent.click(step('next'));
      TestBed.tick();
      expect(shown()).toBe('blob:$c');
      expect(step('next').getAttribute('aria-disabled')).toBe('true');
    });

    it('starts empty for the conversation that takes this one’s place', async () => {
      const view = await renderPanel({ items: [item('$photo', 'image')] });
      type(view, 'zzz');

      view.focused.set({});
      view.fixture.detectChanges();

      expect(filter(view.container).value).toBe('');
      expect(all(view.container, 'room-media-item')).toHaveLength(1);
    });
  });

  describe('the links tab', () => {
    async function renderLinks(
      options: Parameters<typeof renderPanel>[0] = {},
    ) {
      const view = await renderPanel(options);
      fireEvent.click(all(view.container, 'room-media-tab-links')[0]);
      view.fixture.detectChanges();
      await view.fixture.whenStable();
      return view;
    }
    const anchors = (container: HTMLElement) => [
      ...container.querySelectorAll<HTMLAnchorElement>('a.room-media__link'),
    ];
    const LINKS = [
      link('$a', ['https://a.example/one', 'https://a.example/two']),
      link('$b', ['https://b.example/'], {
        senderId: '@bob:hs',
        senderName: 'Bob',
        threadRootId: '$root',
      }),
    ];

    it('lists each link with its sender and date, a message with several on several rows', async () => {
      const { container } = await renderLinks({ links: LINKS });

      expect(anchors(container).map((a) => a.textContent)).toEqual([
        'https://a.example/one',
        'https://a.example/two',
        'https://b.example/',
      ]);
      const rows = all(container, 'room-media-item');
      expect(rows[0].textContent).toContain('Alice ·');
      expect(rows[2].textContent).toContain('Bob ·');
      expect(all(container, 'room-media-show')[2].ariaLabel).toBe(
        'Show the message with https://b.example/ in chat',
      );
    });

    it('opens a link as the timeline does: in a new tab, without an opener or a referrer', async () => {
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      const { container } = await renderLinks({ links: LINKS });
      const [anchor] = anchors(container);
      expect(anchor.target).toBe('_blank');
      expect(anchor.rel).toBe('noopener noreferrer');

      const click = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
      });
      anchor.dispatchEvent(click);

      expect(click.defaultPrevented).toBe(true);
      expect(open).toHaveBeenCalledWith(
        'https://a.example/one',
        '_blank',
        'noopener,noreferrer',
      );
    });

    it('shows a link’s message in the chat, or in its thread', async () => {
      const { container, selected, threads } = await renderLinks({
        links: LINKS,
      });
      const show = all(container, 'room-media-show');

      fireEvent.click(show[1]);
      fireEvent.click(show[2]);

      expect(selected).toEqual(['$a']);
      expect(threads).toEqual([{ rootEventId: '$root', eventId: '$b' }]);
    });

    it('narrows the links by address or sender', async () => {
      const view = await renderLinks({ links: LINKS });
      const type = (value: string) => {
        fireEvent.input(all(view.container, 'room-media-filter')[0], {
          target: { value },
        });
        view.fixture.detectChanges();
      };

      type('example/TWO');
      expect(anchors(view.container).map((a) => a.textContent)).toEqual([
        'https://a.example/two',
      ]);

      type('bob');
      expect(anchors(view.container).map((a) => a.textContent)).toEqual([
        'https://b.example/',
      ]);

      type('zzz');
      const empty = all(view.container, 'room-media-no-match')[0];
      expect(empty.textContent).toContain('No links match');
      expect(empty.textContent).toContain(
        'Nothing shared in this room matches “zzz”.',
      );
    });

    it('says so when the room has no links, or none in what was read', async () => {
      const view = await renderLinks({ linksState: 'more' });
      expect(all(view.container, 'room-media-empty')[0].textContent).toContain(
        'No links in the latest messages',
      );

      fireEvent.click(all(view.container, 'room-media-load-more')[0]);
      expect(view.attachments.loadMore).toHaveBeenCalledWith(true);

      view.linksState.set('done');
      view.fixture.detectChanges();
      expect(all(view.container, 'room-media-empty')[0].textContent).toContain(
        'No links yet',
      );
      expect(all(view.container, 'room-media-load-more')).toHaveLength(0);
    });

    it('reads the links once the tab is looked at, where they are read apart', async () => {
      const view = await renderPanel({ linksState: 'idle' });
      expect(view.attachments.loadMore).not.toHaveBeenCalled();

      fireEvent.click(all(view.container, 'room-media-tab-links')[0]);
      view.fixture.detectChanges();
      await view.fixture.whenStable();

      expect(view.attachments.loadMore).toHaveBeenCalledExactlyOnceWith(true);
      // The other tabs' reading is done; this one's is not, and its tab shows no answer yet.
      expect(all(view.container, 'room-media-empty')).toHaveLength(0);
    });
  });
});
