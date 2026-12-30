import {
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { reportMatrixRequestFailure } from '@trinity/util/matrix';
import {
  EMPTY,
  Observable,
  Subscription,
  catchError,
  map,
  of,
  tap,
} from 'rxjs';
import { isNotFound, loadFailureReporter } from './server-admin-failure';
import { serverAdminTranslator } from './server-admin-translator';

/** What a page shows of the item in its address. */
export type ItemView<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'failed'; readonly text: string }
  | ({
      readonly kind: 'loaded';
      /** Said when a change was made but the item could not be read again. */
      readonly outdated: string | null;
    } & T);

/**
 * The item a page's address names. Each answer is kept with its address, so one item is never
 * shown, or acted on, under another's. Build it in an injection context, whose end stops its
 * request.
 */
export class AddressedItem<A extends object, T extends object> {
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = serverAdminTranslator();
  private readonly reportFailure = loadFailureReporter();
  private readonly answer = signal<{
    readonly address: A;
    readonly view: ItemView<T>;
  } | null>(null);
  private request = Subscription.EMPTY;

  readonly loading = signal(false);
  readonly view = computed<ItemView<T>>(() => {
    const answer = this.answer();
    return answer !== null && answer.address === this.options.address()
      ? answer.view
      : { kind: 'loading' };
  });

  constructor(
    private readonly options: {
      /** Must be a new object only for another item. */
      readonly address: Signal<A | null>;
      readonly read: (address: A) => Observable<T>;
      /** Names the request in a diagnostic, so without any ID. */
      readonly operation: string;
      /** Says that the item could not load. */
      readonly fallbackKey: string;
    },
  ) {
    effect(() => {
      options.address();
      untracked(() => this.load());
    });
  }

  /** Keeps what is shown until the answer, so Try again keeps focus. */
  load(): void {
    this.request.unsubscribe();
    const address = this.options.address();
    if (address === null) return;
    const { operation, fallbackKey } = this.options;
    this.loading.set(true);
    this.request = this.read(address)
      .pipe(
        catchError((error: unknown) =>
          of<ItemView<T>>({
            kind: 'failed',
            text: this.reportFailure(error, operation, fallbackKey),
          }),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((view) => {
        this.loading.set(false);
        this.answer.set({ address, view });
      });
  }

  /**
   * Read the item again after a change the server accepted. Never fails: it keeps the item, with
   * what `change` makes of it, and says so instead. A null `change` is for one the server may not
   * have accepted: the item then stays as it is. `operation` names it in a diagnostic.
   */
  reload(
    operation: string,
    change: ((shown: T) => T) | null,
  ): Observable<unknown> {
    const address = this.options.address();
    const shown = this.view();
    if (address === null || shown.kind !== 'loaded') return EMPTY;
    return this.read(address).pipe(
      catchError((error: unknown) => {
        reportMatrixRequestFailure(operation, error);
        if (change === null) return of(shown);
        return of<ItemView<T>>({
          ...change(shown),
          kind: 'loaded',
          outdated: this.translate()('serverAdmin.reloadFailed'),
        });
      }),
      tap((view) => {
        // The answer may come after another item's.
        if (address === this.options.address()) {
          this.answer.set({ address, view });
        }
      }),
    );
  }

  private read(address: A): Observable<ItemView<T>> {
    return this.options.read(address).pipe(
      map((item): ItemView<T> => ({ ...item, kind: 'loaded', outdated: null })),
      catchError((error: unknown) => {
        if (isNotFound(error)) return of<ItemView<T>>({ kind: 'not-found' });
        throw error;
      }),
    );
  }
}
