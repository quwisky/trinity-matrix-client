import {
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import { matrixRequestErrorHandling } from '@trinity/util/matrix';
import {
  EMPTY,
  Observable,
  Subject,
  finalize,
  last,
  switchMap,
  takeUntil,
} from 'rxjs';
import { serverAdminTranslator } from './server-admin-translator';

/**
 * Asks, runs once, then `done`. Ignores a second call until the first has settled.
 *
 * A run belongs to the address it started at, because the router keeps a page when only the item
 * in its address changes. Leaving that address, or ending the injection context this is built in,
 * withdraws the question. A request already sent still finishes, but shows nothing.
 */
export class AdminAction {
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = serverAdminTranslator();
  private readonly left = new Subject<void>();
  /** Fresh for every address, so a run that was left behind reports to nobody. */
  private readonly visit = computed(() => {
    this.address();
    return { busy: signal(false), error: signal<string | null>(null) };
  });

  readonly busy = computed(() => this.visit().busy());
  /** Why the last run failed, in the user's language; null once another has started. */
  readonly error = computed(() => this.visit().error());

  /** `address` names the item the page shows. */
  constructor(private readonly address: Signal<unknown>) {
    effect((onCleanup) => {
      this.visit();
      onCleanup(() => this.left.next());
    });
  }

  run<T>(options: {
    /** Names the action in a diagnostic, so without any ID. */
    readonly operation: string;
    /** Null or false declines. Give a dialog `left$` as its `closeWhen`. */
    readonly confirm$: (
      left$: Observable<void>,
    ) => Observable<T | null | false>;
    /** Runs to its end wherever the page has gone, so it must not touch what the page shows. */
    readonly request: (answer: T) => Observable<unknown>;
    /** Updates what the page shows; busy until the reload it may return has completed. */
    readonly done: () => Observable<unknown> | void;
    /** Words a failure that has no shared text. */
    readonly fallback: string | ((error: unknown) => string);
  }): void {
    const visit = this.visit();
    if (visit.busy()) return;
    const isLeft = () => this.destroyRef.destroyed || this.visit() !== visit;
    visit.busy.set(true);
    visit.error.set(null);
    options
      .confirm$(this.left)
      .pipe(
        switchMap((answer) =>
          answer === null || answer === false || isLeft()
            ? EMPTY
            : options.request(answer).pipe(last(null, undefined)),
        ),
        switchMap(() =>
          isLeft()
            ? EMPTY
            : (options.done() || EMPTY).pipe(takeUntil(this.left)),
        ),
        finalize(() => visit.busy.set(false)),
      )
      .subscribe({
        error: (error: unknown) => {
          const { fallback, operation } = options;
          const handling = matrixRequestErrorHandling(
            operation,
            this.translate(),
            typeof fallback === 'string' ? fallback : fallback(error),
          );
          handling.reportError(error);
          visit.error.set(handling.formatError(error));
        },
      });
  }
}
