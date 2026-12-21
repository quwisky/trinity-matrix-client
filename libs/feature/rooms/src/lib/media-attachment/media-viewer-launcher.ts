import {
  Injectable,
  Injector,
  OnDestroy,
  computed,
  effect,
  inject,
  signal,
  untracked,
  type EffectRef,
  type Signal,
} from '@angular/core';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import {
  TrnSurfaceService,
  type TrnDialogRef,
} from '@trinity/components/overlay';
import {
  MediaPipeline,
  type PresentedMediaReference,
} from '@trinity/data-access/media';
import { type AttachmentsState } from '@trinity/data-access/timeline';
import { Observable, Subscription, finalize, take } from 'rxjs';
import {
  LightboxComponent,
  type LightboxSequence,
  type LightboxStep,
} from './lightbox/lightbox.component';

/** How a request to view an image ended. */
export type MediaViewerOutcome = 'opened' | 'busy' | 'failed';

export interface MediaViewerSequenceItem {
  readonly eventId: string;
  readonly media: PresentedMediaReference;
}

/**
 * The images a viewer opened from a list steps through, in the order the list shows them:
 * Next moves towards the end, and reads further when the end is only the end so far.
 */
export interface MediaViewerSequence {
  readonly items: Signal<readonly MediaViewerSequenceItem[]>;
  readonly state: Signal<AttachmentsState>;
  loadMore(): void;
}

/** The full-resolution image the viewer shows or is loading: whose it is, its URL once resolved, the resolve. */
interface OpenRendition {
  readonly media: PresentedMediaReference;
  url: string | null;
  sub: Subscription;
}

/**
 * Opens one image at full resolution in the lightbox, shared by message attachments and the
 * inline images of formatted bodies. Provide it per consumer (`providers: [MediaViewerLauncher]`):
 * the overlay outlives the element that opened it, so the launcher closes its dialog when that
 * consumer is destroyed, or cancels the full image if it is still loading.
 *
 * The full image is pinned while the viewer is open and dropped from the media cache as
 * soon as it closes, without waiting for the LRU.
 *
 * A viewer that steps through a list belongs to the list's owner, not to a tile in it: the
 * list re-renders its tiles as it grows, and the viewer has to stay open through that.
 */
@Injectable()
export class MediaViewerLauncher implements OnDestroy {
  private readonly pipeline = inject(MediaPipeline);
  private readonly dialogs = inject(TrnSurfaceService);
  private readonly translate = injectRoomsTranslate();
  private readonly injector = inject(Injector);
  /**
   * The image the viewer shows or is loading; at most one. The guard is load-bearing:
   * `resolveMedia` hands every caller the SAME in-flight observable, so a second tap while
   * the bytes arrive would open a second dialog, and closing it would drop a URL the first
   * still displays, leaving the cache free to revoke it under a visible image.
   */
  private lightbox: OpenRendition | null = null;
  private ref: TrnDialogRef<void> | null = null;
  /** The image a step is loading, until it takes the place of {@link lightbox}. */
  private pending: OpenRendition | null = null;
  /** Carries a Next on to the image a further read of the list brings. */
  private continuing: EffectRef | null = null;

  /**
   * Resolve the full image and open the lightbox: one outcome, then complete. Unsubscribing
   * before the viewer opens cancels the resolve; a close or destroy in that window ends the
   * request without an outcome. With a `sequence`, the viewer steps through its images.
   */
  open(
    media: PresentedMediaReference,
    sequence?: MediaViewerSequence,
  ): Observable<MediaViewerOutcome> {
    return new Observable<MediaViewerOutcome>((subscriber) => {
      if (this.lightbox) {
        // A list's tiles share this launcher: another of them tapped while the first's image
        // is still on its way takes its place. A launcher of its own never passes a sequence.
        const superseded =
          !!sequence && !this.ref && this.lightbox.media !== media;
        if (!superseded) {
          subscriber.next('busy');
          subscriber.complete();
          return undefined;
        }
        this.dropLightbox();
      }
      const lightbox: OpenRendition = {
        media,
        url: null,
        sub: Subscription.EMPTY,
      };
      this.lightbox = lightbox;
      const settle = (outcome: MediaViewerOutcome): void => {
        subscriber.next(outcome);
        subscriber.complete();
      };
      const failed = (): void => {
        if (this.lightbox === lightbox) this.lightbox = null;
        settle('failed');
      };
      lightbox.sub = this.pipeline
        .resolveMedia(media, 'full')
        .pipe(
          take(1),
          // Cancelled before it resolved: the request ends with it.
          finalize(() => subscriber.complete()),
        )
        .subscribe({
          next: (url) => {
            this.show(lightbox, url, sequence);
            settle('opened');
          },
          error: failed,
          complete: () => {
            if (lightbox.url === null) failed();
          },
        });
      // Abandoned by its caller before the viewer opened: cancel the resolve too.
      return () => {
        if (this.lightbox === lightbox && !this.ref) this.dropLightbox();
      };
    });
  }

  /**
   * Close the lightbox if it is open. Dropping the image is the `closed` subscription's job,
   * so a close the CDK performs on its own (Escape, backdrop click) releases the URL too.
   */
  close(): void {
    this.ref?.close();
  }

  ngOnDestroy(): void {
    // The overlay outlives its owner's element; otherwise the full image stays pinned with
    // nobody left to release it.
    if (this.ref) {
      this.ref.close();
    } else {
      // Nothing to close while the full image is still on its way: cancel that instead.
      this.dropLightbox();
    }
  }

  private show(
    lightbox: OpenRendition,
    url: string,
    sequence?: MediaViewerSequence,
  ): void {
    const { media } = lightbox;
    // Pinned like a thumbnail: cache eviction would otherwise revoke it while on screen.
    this.pipeline.pin(url);
    lightbox.url = url;
    this.ref = this.dialogs.open<void, LightboxComponent>(LightboxComponent, {
      inputs: {
        src: url,
        filename: media.filename,
        media,
        sequence: sequence && this.follow(sequence, media, url),
      },
      // The dialog cannot be renamed as its image changes.
      ariaLabel: sequence
        ? this.translate('timeline.media.photos')
        : media.filename,
      kind: this.dialogs.prefersSheet() ? 'fullscreen' : 'auto',
      // The viewer container is the initial focus target; the close button stays keyboard reachable.
      autoFocus: 'dialog',
    });
    this.ref.closed.subscribe(() => {
      this.ref = null;
      this.dropLightbox();
    });
  }

  /** What the open viewer needs to step through `sequence`, starting at `media`. */
  private follow(
    sequence: MediaViewerSequence,
    media: PresentedMediaReference,
    url: string,
  ): LightboxSequence {
    const { items, state } = sequence;
    const shown = signal({ src: url, media });
    const opened =
      items().find((item) => item.media === media) ??
      items().find((item) => this.pipeline.sameMedia(item.media, media));
    let shownId = opened?.eventId ?? null;
    // The image shown or on its way, by event: the list grows at both ends and re-projects
    // its items, so neither an index nor a reference stays put.
    const at = signal(shownId);
    const index = computed(() =>
      items().findIndex((item) => item.eventId === at()),
    );
    const older = computed(() =>
      index() < 0 ? undefined : items().at(index() + 1),
    );
    const awaitingMore = signal(false);
    const stepping = signal<LightboxStep | null>(null);
    const failed = signal(false);
    // A failed read can be tried again, as the list's own "Try again" does.
    const canReadOn = (): boolean => state() === 'more' || state() === 'failed';

    const go = (item: MediaViewerSequenceItem, to: LightboxStep): void => {
      at.set(item.eventId);
      stepping.set(to);
      const next: OpenRendition = {
        media: item.media,
        url: null,
        sub: Subscription.EMPTY,
      };
      this.pending = next;
      const fail = (): void => {
        if (this.pending !== next) return;
        this.pending = null;
        at.set(shownId);
        stepping.set(null);
        failed.set(true);
      };
      next.sub = this.pipeline
        .resolveMedia(item.media, 'full')
        .pipe(take(1))
        .subscribe({
          next: (full) => {
            // Pinned before the previous image is dropped: two messages can carry one file.
            this.pipeline.pin(full);
            next.url = full;
            this.pending = null;
            stepping.set(null);
            const previous = this.lightbox;
            this.lightbox = next;
            shownId = item.eventId;
            shown.set({ src: full, media: item.media });
            this.release(previous);
          },
          error: fail,
          complete: () => {
            if (next.url === null) fail();
          },
        });
    };

    this.continuing = effect(
      () => {
        if (!awaitingMore()) return;
        const next = older();
        const reading = state() === 'loading';
        untracked(() => {
          if (next) go(next, 'next');
          // A read can end without an image: the button then says what the list can still do.
          if (next || !reading) awaitingMore.set(false);
        });
      },
      { injector: this.injector },
    );

    return {
      shown: shown.asReadonly(),
      previous: computed(() => index() > 0),
      next: computed(() => {
        if (older()) return 'ready';
        if (index() < 0) return 'none';
        if (awaitingMore() || state() === 'loading') return 'loading';
        return canReadOn() ? 'ready' : 'none';
      }),
      pending: computed(() => stepping() ?? (awaitingMore() ? 'next' : null)),
      failed: failed.asReadonly(),
      step: (to) => {
        const loading = stepping();
        if (loading === to) return;
        failed.set(false);
        if (loading) {
          // The other way while an image is on its way: back to the one still shown.
          this.release(this.pending);
          this.pending = null;
          stepping.set(null);
          at.set(shownId);
          return;
        }
        awaitingMore.set(false);
        const target = to === 'next' ? older() : items()[index() - 1];
        if (target) {
          go(target, to);
        } else if (to === 'next' && index() >= 0 && canReadOn()) {
          awaitingMore.set(true);
          sequence.loadMore();
        }
      },
    };
  }

  /** Drop the full-resolution image, or cancel it while it is still loading. */
  private dropLightbox(): void {
    const lightbox = this.lightbox;
    if (!lightbox) return;
    this.lightbox = null;
    this.release(lightbox);
    this.continuing?.destroy();
    this.continuing = null;
    this.release(this.pending);
    this.pending = null;
  }

  private release(rendition: OpenRendition | null): void {
    if (!rendition) return;
    // Unsubscribe first: a drop cancels a resolve only once nobody waits for it.
    rendition.sub.unsubscribe();
    this.pipeline.drop(rendition.media, 'full', rendition.url);
  }
}
