import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  type TemplateRef,
  computed,
  effect,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TrnIconComponent } from '@trinity/components/foundations';
import { commonTranslator } from '@trinity/runtime/i18n';
import {
  ReplaySubject,
  Subject,
  Subscription,
  catchError,
  delayWhen,
  of,
  take,
  takeUntil,
  tap,
  timer,
} from 'rxjs';
import { layoutColumns } from '../grid/grid-layout';
import { PickerGridComponent } from '../grid/picker-grid.component';
import type {
  TrnGif,
  TrnGifCategory,
  TrnGifList,
  TrnGifSource,
  TrnPick,
} from '../trn-picker.model';
import { GifFeed } from './gif-feed';
import { gridSizeFor } from './grid-size';
import { LoadFailedComponent } from './load-failed.component';
import type { PickerTabContent } from './picker-tab-content';
import { SearchOutcomeComponent } from './search-outcome.component';

const COLUMNS = 2;
const GAP = 6;
/** In px at the default text size, which it grows with. */
const CATEGORY_HEIGHT = 58;
const SEARCH_DELAY_MS = 350;
/** How long the trending GIFs wait for the categories above them, which would move them. */
const CATEGORIES_WAIT_MS = 2000;

const CHIPS = ['trending', 'favourites', 'recent'] as const;
type Chip = (typeof CHIPS)[number];

/**
 * The ring of a focused or marked picture, drawn over it, as the picture would cover one of the
 * element's own. Two lines, the ring's colour and the panel's: one stands out on any picture. On
 * touch the app draws no focus ring, so the second line goes as well.
 */
const PICTURE_RING =
  'relative after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:outline-offset-[calc(-1*var(--trinity-focus-ring-width))] [&:is(:focus-visible,[data-marked=true])]:after:outline-[length:var(--trinity-focus-ring-width)] after:outline-[color:var(--trinity-focus-ring)] [&:is(:focus-visible,[data-marked=true])]:after:shadow-[inset_0_0_0_calc(2*var(--trinity-focus-ring-width))_var(--trinity-surface-overlay)] pointer-coarse:focus-visible:after:shadow-none! pointer-coarse:in-focus-visible:after:shadow-none!';

@Component({
  selector: 'trn-gif-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    LoadFailedComponent,
    NgTemplateOutlet,
    PickerGridComponent,
    SearchOutcomeComponent,
    TrnIconComponent,
  ],
  templateUrl: './gif-tab.component.html',
  host: { class: 'flex flex-col' },
})
export class GifTabComponent<G extends TrnGif> implements PickerTabContent {
  private readonly grid = viewChild.required(PickerGridComponent<G>);
  private readonly gridSize = signal(gridSizeFor(0));
  private readonly categories = signal<readonly TrnGifCategory[]>([]);
  /** Emits once the trending GIFs need not wait for the categories any more. */
  private trendingMayShow = new ReplaySubject<unknown>(1);
  private categoriesRequest = Subscription.EMPTY;
  /** The GIFs or the message that they failed are about to show. */
  private readonly trendingAnswered = new Subject<void>();
  /** Not for a text that was there when the tab opened, nor for a chosen category. */
  private isNextSearchTyped = false;

  protected readonly t = commonTranslator();
  protected readonly chips = CHIPS;
  protected readonly gap = GAP;
  protected readonly pictureRing = PICTURE_RING;
  protected readonly active = signal<G | null>(null);
  /** Counted, so that saving two GIFs in a row is said twice. */
  protected readonly announcement = signal({ id: 0, text: '' });
  protected readonly feed = new GifFeed<G>();

  readonly source = input.required<TrnGifSource<G>>();
  readonly query = input.required<string>();
  readonly layout = input.required<'panel' | 'sheet'>();
  /** A change opens the tab afresh. */
  readonly shown = input.required<number>();
  /** Takes no pick meanwhile. */
  readonly busy = input.required<boolean>();
  readonly gifTemplate =
    input<TemplateRef<{ $implicit: string; alt: string }>>();

  readonly picked = output<TrnPick<never, G>>();
  /** A word for the search field. */
  readonly searchFor = output<string>();
  /** The button that was pressed goes away with its message, and focus with it. */
  readonly retried = output<void>();

  private readonly term = computed(() => this.query().trim());
  protected readonly isSearching = computed(() => this.term() !== '');
  /** Trending again with each opening and after a search. */
  protected readonly chip = linkedSignal<Chip>(() => {
    this.shown();
    this.isSearching();
    return 'trending';
  });
  private readonly list = computed<TrnGifList>(() =>
    this.isSearching()
      ? { kind: 'search', query: this.term() }
      : { kind: this.chip() },
  );

  protected readonly shownCategories = computed(() =>
    this.list().kind === 'trending' ? this.categories() : [],
  );
  protected readonly categoryHeight = computed(
    () => CATEGORY_HEIGHT * this.gridSize().textScale,
  );
  protected readonly headingHeight = computed(() => this.gridSize().heading);
  private readonly topHeight = computed(() => {
    const rows = Math.ceil(this.shownCategories().length / COLUMNS);
    return rows && rows * (this.categoryHeight() + GAP) + this.headingHeight();
  });

  protected readonly gridLayout = computed(() =>
    layoutColumns(this.feed.items(), ratioOf, {
      width: this.gridSize().width,
      columns: COLUMNS,
      gap: GAP,
      top: this.topHeight(),
    }),
  );

  /** What Enter picks, marked until another GIF is highlighted. */
  protected readonly enterTarget = computed(() =>
    this.isSearching() && !this.active()
      ? (this.feed.items()[0] ?? null)
      : null,
  );

  protected readonly emptyText = computed(() => {
    switch (this.list().kind) {
      case 'favourites':
        return this.t('components.picker.gif.noFavourites');
      case 'recent':
        return this.t('components.picker.gif.noRecent');
      default:
        return this.t('components.picker.gif.empty');
    }
  });
  protected readonly resultCount = computed(() => {
    const count = this.feed.items().length;
    return this.feed.isEmpty() || (this.isSearching() && count) ? count : null;
  });

  constructor() {
    effect((onCleanup) => {
      this.shown();
      const source = this.source();
      untracked(() => this.loadCategories(source));
      onCleanup(() => this.categoriesRequest.unsubscribe());
    });
    effect(() => {
      this.shown();
      const source = this.source();
      const list = this.list();
      untracked(() => this.openList(source, list));
    });
  }

  reset(): void {
    this.grid().reset();
  }

  pickFirstResult(): void {
    const first = this.feed.items().at(0);
    if (this.isSearching() && first) {
      this.pick(first);
    }
  }

  focusGrid(): void {
    this.grid().focusFirst();
  }

  protected readonly keyOf = (gif: G): string => gif.id;
  protected readonly labelOf = (gif: G): string => gif.description;
  protected readonly hasMenu = (): boolean => true;

  protected chooseChip(chip: Chip): void {
    this.chip.set(chip);
    this.reset();
  }

  protected chooseCategory({ term }: TrnGifCategory): void {
    this.isNextSearchTyped = false;
    this.searchFor.emit(term);
  }

  protected pick(gif: G): void {
    if (!this.busy()) {
      this.picked.emit({ kind: 'gif', gif });
    }
  }

  protected toggleFavourite(gif: G): void {
    const source = this.source();
    const wasSaved = source.favouriteIds().has(gif.id);
    source.toggleFavourite(gif);
    this.announcement.update(({ id }) => ({
      id: id + 1,
      text: wasSaved
        ? this.t('components.picker.gif.removed')
        : this.t('components.picker.gif.saved'),
    }));
  }

  protected retry(): void {
    if (this.feed.status() !== 'failed') {
      return; // A second press, before the button is gone.
    }
    const isFirstTrendingPage =
      this.list().kind === 'trending' && !this.feed.items().length;
    if (isFirstTrendingPage && !this.categories().length) {
      this.loadCategories(this.source());
    }
    this.feed.retry();
    this.retried.emit();
  }

  protected onWidth(width: number): void {
    this.gridSize.set(gridSizeFor(width));
  }

  /** Waits for the typing to rest. */
  private openList(source: TrnGifSource<G>, list: TrnGifList): void {
    const waitsForTyping = this.isNextSearchTyped && list.kind === 'search';
    this.isNextSearchTyped = true;
    this.feed.open(
      (cursor) => {
        const page = source.page(list, cursor);
        return list.kind === 'trending'
          ? page.pipe(
              delayWhen(() => this.trendingMayShow),
              tap({
                // An empty page shows nothing that late categories would move.
                next: ({ items }) =>
                  items.length && this.trendingAnswered.next(),
                error: () => this.trendingAnswered.next(),
              }),
            )
          : page;
      },
      waitsForTyping ? SEARCH_DELAY_MS : 0,
    );
  }

  /** The tab works without them, and takes none that would move what is already shown. */
  private loadCategories(source: TrnGifSource<G>): void {
    this.categoriesRequest.unsubscribe();
    this.categories.set([]);
    const mayShow = new ReplaySubject<unknown>(1);
    this.trendingMayShow = mayShow;
    const request = new Subscription();
    this.categoriesRequest = request;
    request.add(timer(CATEGORIES_WAIT_MS).subscribe(mayShow));
    request.add(
      source
        .categories()
        .pipe(
          take(1),
          catchError(() => of([])),
          takeUntil(this.trendingAnswered),
        )
        .subscribe({
          next: (categories) => this.categories.set(categories),
          complete: () => mayShow.next(null),
        }),
    );
  }
}

/** Zero, which is drawn as a square, without a usable size. */
function ratioOf({ previewWidth, previewHeight }: TrnGif): number {
  return previewHeight > 0 ? previewWidth / previewHeight : 0;
}
