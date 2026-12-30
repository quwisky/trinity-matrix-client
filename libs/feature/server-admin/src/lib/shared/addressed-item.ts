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
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import { reportMatrixRequestFailure } from '@trinity/util/matrix';
import {
  EMPTY,
  Observable,
  Subject,
  Subscription,
  catchError,
  defer,
  filter,
  map,
  mergeMap,
  of,
  takeUntil,
  tap,
} from 'rxjs';
import { LeftChanges, type AcceptedChange } from './left-changes';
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
export class AddressedItem<
  A extends { readonly accountId: string },
  T extends object,
> {
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = serverAdminTranslator();
  private readonly reportFailure = loadFailureReporter();
  private readonly answer = signal<{
    readonly address: A;
    readonly view: ItemView<T>;
    /** Whether the view holds a change that no reading has confirmed yet. */
    readonly isChanged: boolean;
  } | null>(null);
  private request = Subscription.EMPTY;
  /** Ends a reload under way, whose answer may be older than the next one's. */
  private readonly newerRead$ = new Subject<void>();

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
      /** What it is, such as `server room`, for a diagnostic, so without any ID. */
      readonly name: string;
      /** Says that the item could not load. */
      readonly fallbackKey: string;
      /** For a user or a room, which an admin can change from this page or another. */
      readonly changeable?: {
        readonly idOf: (address: A) => string;
        /** The item with what the server accepted about it. */
        readonly apply: (shown: T, change: AcceptedChange) => T;
      };
    },
  ) {
    effect(() => {
      options.address();
      untracked(() => this.load());
    });
    inject(LeftChanges)
      .made$.pipe(
        filter(({ accountId, id }) => this.isShown(accountId, id)),
        mergeMap(({ change }) => this.readAnew(change)),
        takeUntilDestroyed(),
      )
      .subscribe();
  }

  /** Keeps what is shown until the answer, so Try again keeps focus. */
  load(): void {
    this.request.unsubscribe();
    this.newerRead$.next();
    const address = this.options.address();
    if (address === null) return;
    const { name, fallbackKey } = this.options;
    this.loading.set(true);
    this.request = this.read(address)
      .pipe(
        catchError((error: unknown) =>
          of<ItemView<T>>({
            kind: 'failed',
            text: this.reportFailure(error, `load a ${name}`, fallbackKey),
          }),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((view) => {
        this.loading.set(false);
        this.answer.set({ address, view, isChanged: false });
      });
  }

  /**
   * Show a change the server accepted and read the item again. Never fails: it says that the item
   * is outdated instead. A null `change` is for one the server may not have accepted: the item
   * then stays as it is until the answer. Completes early when a newer reading starts.
   */
  reload(change: AcceptedChange | null): Observable<unknown> {
    const address = this.options.address();
    if (address === null || this.view().kind !== 'loaded') return EMPTY;
    return defer(() => {
      this.newerRead$.next();
      if (change !== null) this.apply(address, change);
      return this.read(address).pipe(takeUntil(this.newerRead$));
    }).pipe(
      tap((view) => {
        // The answer may come after another item's.
        if (address === this.options.address()) {
          this.answer.set({ address, view, isChanged: false });
        }
      }),
      catchError((error: unknown) => {
        reportMatrixRequestFailure(`reload a ${this.options.name}`, error);
        this.markOutdated(address);
        return of(null);
      }),
    );
  }

  private apply(address: A, change: AcceptedChange): void {
    this.answer.update((answer) => {
      if (answer?.address !== address || answer.view.kind !== 'loaded') {
        return answer;
      }
      const { view } = answer;
      const changed = this.options.changeable?.apply(view, change);
      return { address, view: { ...view, ...changed }, isChanged: true };
    });
  }

  /** Without an accepted change the item is as the server last gave it, so there is nothing to say. */
  private markOutdated(address: A): void {
    const outdated = this.translate()('serverAdmin.reloadFailed');
    this.answer.update((answer) =>
      answer?.address === address &&
      answer.isChanged &&
      answer.view.kind === 'loaded'
        ? { ...answer, view: { ...answer.view, outdated } }
        : answer,
    );
  }

  /** Whether `id` names this item for `accountId`. Another server has its own copy of a room. */
  private isShown(accountId: string, id: string): boolean {
    const address = this.options.address();
    return (
      address !== null &&
      this.options.changeable?.idOf(address) === id &&
      serverNameOfUserId(accountId) === serverNameOfUserId(address.accountId)
    );
  }

  /** Also when the item is still being read, because that answer may be from before the change. */
  private readAnew(change: AcceptedChange | null): Observable<unknown> {
    if (this.view().kind === 'loaded' && !this.loading()) {
      return this.reload(change);
    }
    this.load();
    return EMPTY;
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
