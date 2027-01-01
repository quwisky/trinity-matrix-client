import { DestroyRef, computed, inject, signal } from '@angular/core';
import { Observable, Subscription, of, switchMap, take, timer } from 'rxjs';
import type { TrnGif, TrnGifPage } from '../trn-picker.model';

/** How many further pages are asked for in a row when one brings nothing new. */
const PAGES_TO_SKIP = 3;

type AskForPage<G extends TrnGif> = (
  cursor: string | null,
) => Observable<TrnGifPage<G>>;

/** One list of GIFs at a time, page by page, each GIF once. Create it in an injection context. */
export class GifFeed<G extends TrnGif> {
  private readonly loaded = signal<readonly G[]>([]);
  private readonly state = signal<'loading' | 'idle' | 'failed'>('loading');
  private askForPage: AskForPage<G> = () => of({ items: [], next: null });
  private cursor: string | null = null;
  private request = Subscription.EMPTY;

  readonly items = this.loaded.asReadonly();
  readonly status = this.state.asReadonly();
  readonly isEmpty = computed(
    () => this.state() === 'idle' && this.loaded().length === 0,
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => this.request.unsubscribe());
  }

  /** Starts another list at once, and asks for it after `delay`; the old one's answer is dropped. */
  open(askForPage: AskForPage<G>, delay: number): void {
    this.askForPage = askForPage;
    this.cursor = null;
    this.loaded.set([]);
    this.load(delay);
  }

  loadMore(): void {
    if (this.state() === 'idle' && this.cursor !== null) {
      this.load();
    }
  }

  /** Asks again for the page that failed. */
  retry(): void {
    if (this.state() === 'failed') {
      this.load();
    }
  }

  private load(delay = 0): void {
    this.request.unsubscribe();
    this.state.set('loading');
    const page = this.nextPageWithNews(this.cursor, PAGES_TO_SKIP);
    this.request = (
      delay ? timer(delay).pipe(switchMap(() => page)) : page
    ).subscribe({
      next: ({ items, next }) => {
        this.cursor = next;
        if (items.length) {
          this.loaded.update((loaded) => [...loaded, ...items]);
        }
        this.state.set('idle');
      },
      error: () => this.state.set('failed'),
    });
  }

  private nextPageWithNews(
    cursor: string | null,
    pagesToSkip: number,
  ): Observable<TrnGifPage<G>> {
    return this.askForPage(cursor).pipe(
      take(1),
      switchMap((page) => {
        const items = this.notLoadedYet(page.items);
        return items.length || page.next === null || pagesToSkip === 0
          ? of({ items, next: page.next })
          : this.nextPageWithNews(page.next, pagesToSkip - 1);
      }),
    );
  }

  private notLoadedYet(items: readonly G[]): readonly G[] {
    const seen = new Set(this.loaded().map(({ id }) => id));
    return items.filter(({ id }) => !seen.has(id) && !!seen.add(id));
  }
}
