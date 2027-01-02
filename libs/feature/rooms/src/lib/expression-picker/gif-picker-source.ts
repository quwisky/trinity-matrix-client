import {
  DestroyRef,
  EnvironmentInjector,
  Injectable,
  computed,
  effect,
  inject,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type {
  TrnGifCategory,
  TrnGifList,
  TrnGifPage,
  TrnGifSource,
} from '@trinity/components/controls';
import { TrnAnchoredOverlayDirective } from '@trinity/components/overlay';
import {
  FavouriteGifsService,
  GIF_PROVIDERS,
  GifService,
  GifSettingsService,
  RecentGifsPreference,
  type GifResult,
} from '@trinity/data-access/gif';
import {
  EMPTY,
  Subject,
  defer,
  map,
  switchMap,
  takeUntil,
  type Observable,
} from 'rxjs';
import { roomsTranslator } from '../shared/rooms-translator';
import { FavouriteGifFailureNotifier } from './favourite-gif-failure.notifier';

const FAVOURITES_PER_PAGE = 24;

/**
 * The picker's GIFs: the active service's, the account's favourites and the ones sent from
 * this device. Provide it with the panel, whose lifetime it has.
 */
@Injectable()
export class GifPickerSource implements TrnGifSource<GifResult> {
  private readonly gifs = inject(GifService);
  private readonly settings = inject(GifSettingsService);
  private readonly favourites = inject(FavouriteGifsService);
  private readonly recent = inject(RecentGifsPreference);
  /** Keeps the panel while it is closed; a sheet has no such layer, and ends with its panel. */
  private readonly layer = inject(TrnAnchoredOverlayDirective, {
    optional: true,
  });
  private readonly closed = new Subject<void>();
  private readonly translate = roomsTranslator('composer');

  private readonly service = computed(() =>
    GIF_PROVIDERS.find(({ id }) => id === this.settings.provider()),
  );
  /** As they were when the list was opened, so that removing one shifts no page. */
  private openedFavourites: readonly string[] = [];

  readonly searchLabel = computed(() =>
    this.translate()('composer.gif.search', { service: this.service()?.label }),
  );
  readonly attribution = computed(() => this.service()?.attribution ?? '');
  readonly favouriteIds = this.favourites.ids;

  constructor() {
    this.favourites.run().pipe(takeUntilDestroyed()).subscribe();
    inject(FavouriteGifFailureNotifier);
    // Of the root, because a closed panel is not checked: its own effects and inputs stand still.
    const watch = effect(
      () => {
        if (this.isClosed()) {
          untracked(() => this.closed.next());
        }
      },
      { injector: inject(EnvironmentInjector) },
    );
    inject(DestroyRef).onDestroy(() => watch.destroy());
  }

  page(
    list: TrnGifList,
    cursor: string | null,
  ): Observable<TrnGifPage<GifResult>> {
    return this.whileOpen(this.pageOf(list, cursor)).pipe(
      map(({ items, next }) => ({
        items: items.map((gif) => this.named(gif)),
        next,
      })),
    );
  }

  categories(): Observable<readonly TrnGifCategory[]> {
    return this.whileOpen(this.gifs.categories());
  }

  toggleFavourite({ id }: GifResult): void {
    this.favourites.toggle(id);
  }

  private isClosed(): boolean {
    return this.layer?.open() === false;
  }

  /** Asks nothing while the panel is closed, and drops a request when it closes. */
  private whileOpen<T>(request: Observable<T>): Observable<T> {
    return defer(() =>
      this.isClosed() ? EMPTY : request.pipe(takeUntil(this.closed)),
    );
  }

  private pageOf(
    list: TrnGifList,
    cursor: string | null,
  ): Observable<TrnGifPage<GifResult>> {
    switch (list.kind) {
      case 'trending':
        return this.gifs.page(null, cursor);
      case 'search':
        return this.gifs.page(list.query, cursor);
      case 'favourites':
        return this.favouritesPage(cursor);
      case 'recent':
        return this.recentPage();
    }
  }

  /** The cursor is the position of its first favourite. */
  private favouritesPage(
    cursor: string | null,
  ): Observable<TrnGifPage<GifResult>> {
    return defer(() => {
      if (cursor === null) {
        this.openedFavourites = [...this.favouriteIds()];
      }
      const start = Number(cursor ?? 0);
      const end = start + FAVOURITES_PER_PAGE;
      const next = end < this.openedFavourites.length ? `${end}` : null;
      return this.gifs
        .byIds(this.openedFavourites.slice(start, end))
        .pipe(map((items) => ({ items, next })));
    });
  }

  private recentPage(): Observable<TrnGifPage<GifResult>> {
    return this.recent.restore().pipe(
      switchMap(() => this.gifs.byIds(this.recent.ids())),
      map((items) => ({ items, next: null })),
    );
  }

  private named(gif: GifResult): GifResult {
    return gif.description
      ? gif
      : { ...gif, description: this.translate()('composer.gif.unnamed') };
  }
}
