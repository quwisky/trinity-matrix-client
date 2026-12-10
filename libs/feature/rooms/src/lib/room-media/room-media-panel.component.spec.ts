import { signal } from '@angular/core';
import { MediaPipeline } from '@trinity/data-access/media';
import {
  ConversationRuntime,
  type AttachmentItem,
  type AttachmentsState,
} from '@trinity/data-access/timeline';
import { fireEvent, render } from '@trinity/testing';
import { EMPTY, NEVER, of, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TestIntersectionObserver,
  stubIntersectionObserver,
} from '../testing/intersection-observer.stub';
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

async function renderPanel(
  options: {
    items?: AttachmentItem[];
    state?: AttachmentsState;
    unreadable?: number;
    resolveMedia?: (media: unknown, variant: string) => Observable<string>;
  } = {},
) {
  const attachments = {
    items: signal(options.items ?? []).asReadonly(),
    state: signal(options.state ?? 'done').asReadonly(),
    unreadable: signal(options.unreadable ?? 0).asReadonly(),
    open: vi.fn(),
    loadMore: vi.fn(),
  };
  const focused = signal<object | null>({});
  const selected: string[] = [];
  const threads: { rootEventId: string; eventId: string }[] = [];
  const drop = vi.fn();
  const view = await render(RoomMediaPanelComponent, {
    on: {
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
  return { ...view, attachments, focused, selected, threads, drop };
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
  afterEach(() => vi.unstubAllGlobals());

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
});
