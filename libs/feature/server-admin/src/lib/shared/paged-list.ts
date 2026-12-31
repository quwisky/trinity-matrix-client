import { DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { PAGE_SIZE, type AdminPage } from '@trinity/data-access/server-admin';
import { Observable, Subscription } from 'rxjs';

/** A page of what the server sent all at once; `from` is the `next` of the page before. */
export function pageOf<T>(
  items: readonly T[],
  from: string | null,
): AdminPage<T> {
  const start = Number(from);
  const end = start + PAGE_SIZE;
  return {
    items: items.slice(start, end),
    next: end < items.length ? String(end) : null,
  };
}

/** A list loaded page by page. Build it in an injection context, whose end stops its request. */
export class PagedList<T> {
  private readonly destroyRef = inject(DestroyRef);
  private readonly _items = signal<readonly T[]>([]);
  private readonly _loading = signal(false);
  private readonly _error = signal<unknown>(null);
  private readonly _isReplacing = signal(false);
  private readonly next = signal<string | null>(null);
  private request = Subscription.EMPTY;

  readonly items = this._items.asReadonly();
  readonly loading = this._loading.asReadonly();
  /** Why the last request failed; null once another has started. */
  readonly error = this._error.asReadonly();
  readonly hasMore = computed(() => this.next() !== null);
  /** Whether the items are old ones, kept until the first page of the reload replaces them. */
  readonly isReplacing = this._isReplacing.asReadonly();

  constructor(
    private readonly fetch: (from: string | null) => Observable<AdminPage<T>>,
    private readonly key: (item: T) => string | number,
  ) {}

  /** Start over from the first page. */
  reload(options: { readonly keepItems?: boolean } = {}): void {
    this.request.unsubscribe();
    if (options.keepItems && this._items().length) this._isReplacing.set(true);
    else this.clear();
    this.load(null);
  }

  loadMore(): void {
    const from = this.next();
    if (from !== null && !this._loading()) this.load(from);
  }

  /** Drop an item that is gone from the server. */
  remove(key: string | number): void {
    const kept = this._items().filter((item) => this.key(item) !== key);
    if (kept.length < this._items().length) {
      this._items.set(kept);
      // The rest moved up by one, so the old position would skip the first of them.
      this.next.update((next) =>
        next !== null && /^[1-9]\d*$/.test(next)
          ? String(Number(next) - 1)
          : next,
      );
    }
    // The answer on its way may be from the old position, or still hold the item.
    if (this._loading()) this.askAgain();
    else if (!kept.length) this.loadMore();
  }

  /** Change an item where it stands; an item that is not listed is not added. */
  update(key: string | number, change: Partial<T>): void {
    this._items.update((items) =>
      items.map((item) =>
        this.key(item) === key ? { ...item, ...change } : item,
      ),
    );
    // The answer on its way may hold the old state.
    if (this._loading()) this.askAgain();
  }

  private clear(): void {
    this._items.set([]);
    this.next.set(null);
    this._isReplacing.set(false);
  }

  private askAgain(): void {
    this.request.unsubscribe();
    this.load(this._isReplacing() ? null : this.next());
  }

  private load(from: string | null): void {
    this._loading.set(true);
    this._error.set(null);
    this.request = this.fetch(from)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (page) => {
          if (this._isReplacing()) this.clear();
          this.append(page.items);
          this.next.set(page.next);
          this._loading.set(false);
        },
        error: (error: unknown) => {
          if (this._isReplacing()) this.clear();
          this._error.set(error);
          this._loading.set(false);
        },
      });
  }

  /** New items on the server push known ones onto the next page. */
  private append(items: readonly T[]): void {
    const known = new Set(this._items().map(this.key));
    this._items.update((current) => [
      ...current,
      ...items.filter((item) => !known.has(this.key(item))),
    ]);
  }
}
