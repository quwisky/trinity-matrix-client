import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnSurfaceService } from '@trinity/components/overlay';
import {
  MediaPipeline,
  type PresentedMediaReference,
} from '@trinity/data-access/media';
import { EMPTY, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LightboxComponent,
  type LightboxSequence,
} from './lightbox/lightbox.component';
import {
  MediaViewerLauncher,
  type MediaViewerSequenceItem,
} from './media-viewer-launcher';
import { type AttachmentsState } from '@trinity/data-access/timeline';

const image = {
  id: 'presented-media-image',
  kind: 'image',
  filename: 'pic.png',
  mimeType: 'image/png',
} as PresentedMediaReference;

describe('MediaViewerLauncher', () => {
  let closed: Subject<void>;
  const pipeline = {
    resolveMedia: vi.fn(),
    sameMedia: vi.fn(() => false),
    pin: vi.fn(),
    unpin: vi.fn(),
    drop: vi.fn(),
  };
  const dialogs = { open: vi.fn(), prefersSheet: vi.fn(() => false) };
  const ref = {
    close: vi.fn(() => closed.next()),
    get closed() {
      return closed;
    },
  };

  beforeEach(() => {
    closed = new Subject<void>();
    pipeline.resolveMedia.mockReset().mockReturnValue(of('blob:full'));
    pipeline.pin.mockReset();
    pipeline.unpin.mockReset();
    pipeline.drop.mockReset();
    dialogs.open.mockReset().mockReturnValue(ref);
    dialogs.prefersSheet.mockReturnValue(false);
    ref.close.mockClear();
    TestBed.configureTestingModule({
      providers: [
        MediaViewerLauncher,
        { provide: MediaPipeline, useValue: pipeline },
        { provide: TrnSurfaceService, useValue: dialogs },
      ],
    });
  });

  it('opens the full image in the lightbox and pins it while open', async () => {
    const launcher = TestBed.inject(MediaViewerLauncher);

    expect(await firstValueFrom(launcher.open(image))).toBe('opened');

    expect(pipeline.resolveMedia).toHaveBeenCalledWith(image, 'full');
    expect(dialogs.open).toHaveBeenCalledWith(
      LightboxComponent,
      expect.objectContaining({
        inputs: { src: 'blob:full', filename: 'pic.png', media: image },
        ariaLabel: 'pic.png',
        kind: 'auto',
        autoFocus: 'dialog',
      }),
    );
    expect(pipeline.pin).toHaveBeenCalledWith('blob:full');
    expect(pipeline.drop).not.toHaveBeenCalled();
  });

  it('fills the screen where a sheet would clip the image', async () => {
    dialogs.prefersSheet.mockReturnValue(true);

    await firstValueFrom(TestBed.inject(MediaViewerLauncher).open(image));

    expect(dialogs.open).toHaveBeenCalledWith(
      LightboxComponent,
      expect.objectContaining({ kind: 'fullscreen' }),
    );
  });

  it('opens one viewer however often it is asked while one is open', async () => {
    const launcher = TestBed.inject(MediaViewerLauncher);

    await firstValueFrom(launcher.open(image));
    expect(await firstValueFrom(launcher.open(image))).toBe('busy');

    expect(dialogs.open).toHaveBeenCalledTimes(1);
  });

  it('drops the full image when the viewer closes, and can open again', async () => {
    const launcher = TestBed.inject(MediaViewerLauncher);
    await firstValueFrom(launcher.open(image));

    launcher.close();

    // Dropped, not merely unpinned: the full-size blob leaves the cache with the viewer.
    expect(pipeline.drop).toHaveBeenCalledExactlyOnceWith(
      image,
      'full',
      'blob:full',
    );
    expect(pipeline.unpin).not.toHaveBeenCalled();
    expect(await firstValueFrom(launcher.open(image))).toBe('opened');
  });

  it('reports a failure and lets the next request try again', async () => {
    pipeline.resolveMedia.mockReturnValueOnce(
      throwError(() => new Error('offline')),
    );
    const launcher = TestBed.inject(MediaViewerLauncher);

    expect(await firstValueFrom(launcher.open(image))).toBe('failed');
    expect(dialogs.open).not.toHaveBeenCalled();
    expect(await firstValueFrom(launcher.open(image))).toBe('opened');
  });

  it('reports a resolve that ends without a URL as failed, and lets a retry open', async () => {
    pipeline.resolveMedia.mockReturnValueOnce(EMPTY);
    const launcher = TestBed.inject(MediaViewerLauncher);

    expect(await firstValueFrom(launcher.open(image))).toBe('failed');
    expect(dialogs.open).not.toHaveBeenCalled();
    expect(await firstValueFrom(launcher.open(image))).toBe('opened');
    expect(dialogs.open).toHaveBeenCalledTimes(1);
  });

  it('answers busy while the full image is still loading, and resolves it once', () => {
    const full = new Subject<string>();
    pipeline.resolveMedia.mockReturnValue(full.asObservable());
    const launcher = TestBed.inject(MediaViewerLauncher);
    const first: string[] = [];
    const second: string[] = [];

    launcher.open(image).subscribe((outcome) => first.push(outcome));
    launcher.open(image).subscribe((outcome) => second.push(outcome));

    expect(second).toEqual(['busy']);
    expect(pipeline.resolveMedia).toHaveBeenCalledTimes(1);
    expect(first).toEqual([]);

    full.next('blob:full');

    expect(first).toEqual(['opened']);
    expect(dialogs.open).toHaveBeenCalledTimes(1);
  });

  it('closes the viewer when its owner goes away', async () => {
    const launcher = TestBed.inject(MediaViewerLauncher);
    await firstValueFrom(launcher.open(image));

    launcher.ngOnDestroy();

    expect(ref.close).toHaveBeenCalled();
    expect(pipeline.drop).toHaveBeenCalledExactlyOnceWith(
      image,
      'full',
      'blob:full',
    );
  });

  it('cancels a full image still loading when its owner goes away', () => {
    const full = new Subject<string>();
    pipeline.resolveMedia.mockReturnValue(full.asObservable());
    const launcher = TestBed.inject(MediaViewerLauncher);
    const request = launcher.open(image).subscribe();

    launcher.ngOnDestroy();

    expect(full.observed).toBe(false);
    expect(pipeline.drop).toHaveBeenCalledExactlyOnceWith(image, 'full', null);
    expect(dialogs.open).not.toHaveBeenCalled();
    // The request ends without an outcome rather than hanging.
    expect(request.closed).toBe(true);
  });

  it('cancels a full image still loading when its request is abandoned', () => {
    const full = new Subject<string>();
    pipeline.resolveMedia.mockReturnValue(full.asObservable());
    const launcher = TestBed.inject(MediaViewerLauncher);

    launcher.open(image).subscribe().unsubscribe();

    expect(full.observed).toBe(false);
    expect(pipeline.drop).toHaveBeenCalledExactlyOnceWith(image, 'full', null);
    launcher.ngOnDestroy();
    expect(pipeline.drop).toHaveBeenCalledTimes(1);
  });

  describe('through a list', () => {
    const photo = (name: string): MediaViewerSequenceItem => ({
      eventId: `$${name}`,
      media: { ...image, id: name, filename: `${name}.png` },
    });
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(photo);

    /** Open `from` out of a list, newest first, and hand back what the viewer was given. */
    async function openFrom(
      from: MediaViewerSequenceItem,
      list: MediaViewerSequenceItem[],
      initial: AttachmentsState = 'done',
    ) {
      const items = signal<readonly MediaViewerSequenceItem[]>(list);
      const state = signal(initial);
      const loadMore = vi.fn(() => state.set('loading'));
      pipeline.resolveMedia.mockImplementation(
        (media: PresentedMediaReference) => of(`blob:${media.id}`),
      );
      await firstValueFrom(
        TestBed.inject(MediaViewerLauncher).open(from.media, {
          items,
          state,
          loadMore,
        }),
      );
      const viewer = dialogs.open.mock.calls[0][1].inputs
        .sequence as LightboxSequence;
      return { viewer, items, state, loadMore };
    }

    it('steps to the older and the newer image, pinning the one shown and dropping the one left', async () => {
      const { viewer } = await openFrom(b, [a, b, c]);
      expect(viewer.shown()).toEqual({ src: 'blob:b', media: b.media });

      viewer.step('next');

      expect(viewer.shown()).toEqual({ src: 'blob:c', media: c.media });
      expect(pipeline.pin).toHaveBeenLastCalledWith('blob:c');
      expect(pipeline.drop).toHaveBeenCalledExactlyOnceWith(
        b.media,
        'full',
        'blob:b',
      );

      viewer.step('previous');
      viewer.step('previous');

      expect(viewer.shown().media).toBe(a.media);
      expect(dialogs.open).toHaveBeenCalledTimes(1);

      TestBed.inject(MediaViewerLauncher).close();
      expect(pipeline.drop).toHaveBeenLastCalledWith(a.media, 'full', 'blob:a');
    });

    it('has no Previous at the newest image and no Next at the oldest of a list read to its end', async () => {
      const { viewer } = await openFrom(a, [a, b]);
      expect(viewer.previous()).toBe(false);
      expect(viewer.next()).toBe('ready');

      viewer.step('previous');
      expect(viewer.shown().media).toBe(a.media);

      viewer.step('next');
      expect(viewer.previous()).toBe(true);
      expect(viewer.next()).toBe('none');

      viewer.step('next');
      expect(viewer.shown().media).toBe(b.media);
    });

    it('reads further back for Next at the oldest image and goes on when one arrives', async () => {
      const { viewer, items, state, loadMore } = await openFrom(
        c,
        [a, b, c],
        'more',
      );
      expect(viewer.next()).toBe('ready');

      viewer.step('next');
      TestBed.tick();

      expect(loadMore).toHaveBeenCalledOnce();
      expect(viewer.next()).toBe('loading');
      expect(viewer.shown().media).toBe(c.media);

      items.update((list) => [...list, d]);
      state.set('more');
      TestBed.tick();

      expect(viewer.shown()).toEqual({ src: 'blob:d', media: d.media });
      expect(viewer.next()).toBe('ready');
    });

    it('offers Next again after a read that brought no image, without stepping later', async () => {
      const { viewer, items, state, loadMore } = await openFrom(
        c,
        [a, b, c],
        'more',
      );

      viewer.step('next');
      TestBed.tick();
      state.set('more');
      TestBed.tick();

      expect(viewer.next()).toBe('ready');

      // An image that arrives once the reader is no longer waiting is theirs to step to.
      items.update((list) => [...list, d]);
      TestBed.tick();
      expect(viewer.shown().media).toBe(c.media);
      expect(loadMore).toHaveBeenCalledOnce();

      state.set('done');
      items.set([a, b, c]);
      expect(viewer.next()).toBe('none');
    });

    it('says which step is loading and ignores another the same way, so no image is skipped', async () => {
      const { viewer } = await openFrom(a, [a, b, c]);
      const full = new Subject<string>();
      pipeline.resolveMedia.mockReturnValue(full);
      pipeline.resolveMedia.mockClear();

      viewer.step('next');
      viewer.step('next');

      expect(viewer.pending()).toBe('next');
      expect(pipeline.resolveMedia).toHaveBeenCalledExactlyOnceWith(
        b.media,
        'full',
      );
      expect(viewer.shown().media).toBe(a.media);

      full.next('blob:b');

      expect(viewer.pending()).toBeNull();
      expect(viewer.shown()).toEqual({ src: 'blob:b', media: b.media });
    });

    it('goes back to the image shown when stepped the other way while one loads', async () => {
      const { viewer } = await openFrom(a, [a, b, c]);
      const full = new Subject<string>();
      pipeline.resolveMedia.mockReturnValue(full);

      viewer.step('next');
      viewer.step('previous');

      expect(full.observed).toBe(false);
      expect(pipeline.drop).toHaveBeenCalledExactlyOnceWith(
        b.media,
        'full',
        null,
      );
      expect(viewer.pending()).toBeNull();
      expect(viewer.shown().media).toBe(a.media);
      expect(viewer.previous()).toBe(false);
    });

    it('stays at its image when one that cannot be loaded is stepped to', async () => {
      const { viewer } = await openFrom(a, [a, b]);
      pipeline.resolveMedia.mockReturnValue(
        throwError(() => new Error('offline')),
      );

      viewer.step('next');

      expect(viewer.failed()).toBe(true);
      expect(viewer.pending()).toBeNull();
      expect(viewer.shown().media).toBe(a.media);
      expect(viewer.previous()).toBe(false);
      expect(viewer.next()).toBe('ready');

      pipeline.resolveMedia.mockReturnValue(of('blob:b'));
      viewer.step('next');

      expect(viewer.failed()).toBe(false);
      expect(viewer.shown().media).toBe(b.media);
    });

    it('reads again for Next at the oldest image after a read that failed', async () => {
      const { viewer, loadMore } = await openFrom(b, [a, b], 'failed');
      expect(viewer.next()).toBe('ready');

      viewer.step('next');

      expect(loadMore).toHaveBeenCalledOnce();
      expect(viewer.pending()).toBe('next');
    });

    it('opens the tile tapped last while an earlier one is still loading, and lets that one go', async () => {
      const full = { a: new Subject<string>(), b: new Subject<string>() };
      pipeline.resolveMedia.mockImplementation(
        (media: PresentedMediaReference) => full[media.id as 'a' | 'b'],
      );
      const launcher = TestBed.inject(MediaViewerLauncher);
      const list = {
        items: signal([a, b]),
        state: signal<AttachmentsState>('done'),
        loadMore: vi.fn(),
      };
      const first: string[] = [];
      const second: string[] = [];

      const request = launcher
        .open(a.media, list)
        .subscribe((outcome) => first.push(outcome));
      launcher.open(b.media, list).subscribe((outcome) => second.push(outcome));

      expect(full.a.observed).toBe(false);
      expect(request.closed).toBe(true);
      expect(pipeline.drop).toHaveBeenCalledExactlyOnceWith(
        a.media,
        'full',
        null,
      );

      full.a.next('blob:a');
      full.b.next('blob:b');

      expect(first).toEqual([]);
      expect(second).toEqual(['opened']);
      expect(dialogs.open).toHaveBeenCalledTimes(1);
      expect(dialogs.open.mock.calls[0][1].inputs.src).toBe('blob:b');
      expect(pipeline.pin).toHaveBeenCalledExactlyOnceWith('blob:b');

      // The same tile tapped twice is still one request.
      expect(await firstValueFrom(launcher.open(b.media, list))).toBe('busy');
    });

    it('keeps its image and its place when the list changes under it', async () => {
      const { viewer, items } = await openFrom(b, [a, b, c]);
      const newest = photo('newest');

      // A new attachment at the top, and every item projected again.
      items.set([newest, ...[a, b, c].map((item) => ({ ...item }))]);
      items.update((list) =>
        list.map((item) => ({ ...item, media: { ...item.media } })),
      );

      expect(viewer.shown()).toEqual({ src: 'blob:b', media: b.media });
      expect(ref.close).not.toHaveBeenCalled();

      viewer.step('previous');
      expect(viewer.shown().media.filename).toBe('a.png');
      viewer.step('previous');
      expect(viewer.shown().media.filename).toBe('newest.png');
      expect(viewer.previous()).toBe(false);
    });

    it('cancels a step still loading when the viewer closes', async () => {
      const { viewer } = await openFrom(a, [a, b]);
      const full = new Subject<string>();
      pipeline.resolveMedia.mockReturnValue(full);

      viewer.step('next');
      TestBed.inject(MediaViewerLauncher).close();

      expect(full.observed).toBe(false);
      expect(pipeline.drop).toHaveBeenCalledWith(b.media, 'full', null);
      expect(pipeline.drop).toHaveBeenCalledWith(a.media, 'full', 'blob:a');
    });
  });
});
