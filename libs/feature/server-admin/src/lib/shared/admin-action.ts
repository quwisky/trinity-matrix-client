import {
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import { TrnToastService } from '@trinity/components/overlay';
import { matrixRequestErrorHandling } from '@trinity/util/matrix';
import {
  EMPTY,
  Observable,
  Subject,
  catchError,
  finalize,
  last,
  switchMap,
  takeUntil,
} from 'rxjs';
import { isRefusal } from './server-admin-failure';
import { serverAdminTranslator } from './server-admin-translator';

interface AdminRun<T, R> {
  /** Names the action in a diagnostic, so without any ID. */
  readonly operation: string;
  /**
   * Who or what it is done to, such as a user's ID or a room's name. Only for the text shown
   * once the page was left; never for a diagnostic. Null when unknown.
   */
  readonly subject: string | null;
  /** Null or false declines. Give a dialog `left$` as its `closeWhen`. */
  readonly confirm$: (left$: Observable<void>) => Observable<T | null | false>;
  /** Runs to its end wherever the page has gone, so it must not touch what the page shows. */
  readonly request: (answer: T) => Observable<R>;
  /**
   * Updates what the page shows, given the last value of `request`; busy until what it may
   * return has completed.
   */
  readonly done: (result: R) => Observable<unknown> | void;
  /**
   * What to say of the last value of `request` once the page was left. It must name the action,
   * and no ID; null says nothing.
   */
  readonly afterLeaving?: (result: R) => string | null;
  /**
   * Reads the item again, busy until then, when the request failed without a refusal: the server
   * may have made the change. Without it, every failure is worded as one.
   */
  readonly recheck?: () => Observable<unknown>;
  /**
   * For another page about the same: the server made the change once this one was left, or may
   * have when it isn't certain.
   */
  readonly changedAfterLeaving?: (isCertain: boolean) => void;
  /** Says that the action failed, for a page left meanwhile, so it must name the action, and no ID. */
  readonly fallback: string;
  /** Why, for a failure only this action has; null to use the shared text or `fallback`. */
  readonly reason?: (error: unknown) => string | null;
}

/** One stay at an address. */
interface Visit {
  readonly busy: WritableSignal<boolean>;
  readonly error: WritableSignal<string | null>;
}

/**
 * Asks, runs once, then `done`. Ignores a second call until the first has settled.
 *
 * A run belongs to the address it started at, because the router keeps a page when only the item
 * in its address changes. Leaving that address, or ending the injection context this is built in,
 * withdraws the question. A request already sent still finishes, and shows only a failure or
 * what `afterLeaving` says, in a toast.
 */
export class AdminAction {
  private readonly destroyRef = inject(DestroyRef);
  private readonly toast = inject(TrnToastService);
  private readonly translate = serverAdminTranslator();
  private readonly left = new Subject<void>();
  /** Fresh for every address, so a run that was left behind reports to nobody. */
  private readonly visit = computed<Visit>(() => {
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

  run<T, R>(options: AdminRun<T, R>): void {
    const visit = this.visit();
    if (visit.busy()) return;
    visit.busy.set(true);
    visit.error.set(null);
    options
      .confirm$(this.left)
      .pipe(
        switchMap((answer) =>
          answer === null || answer === false || this.isLeft(visit)
            ? EMPTY
            : options.request(answer).pipe(last(null, undefined as R)),
        ),
        switchMap((result) => {
          if (!this.isLeft(visit)) {
            return (options.done(result) || EMPTY).pipe(takeUntil(this.left));
          }
          const text = options.afterLeaving?.(result) ?? null;
          if (text !== null) this.showAfterLeaving(options.subject, text);
          options.changedAfterLeaving?.(true);
          return EMPTY;
        }),
        catchError((error: unknown) => this.fail(error, options, visit)),
        finalize(() => visit.busy.set(false)),
      )
      .subscribe();
  }

  private isLeft(visit: Visit): boolean {
    return this.destroyRef.destroyed || this.visit() !== visit;
  }

  private fail<T, R>(
    error: unknown,
    options: AdminRun<T, R>,
    visit: Visit,
  ): Observable<unknown> {
    const { operation, subject, fallback, recheck } = options;
    const text = this.translate();
    const handling = matrixRequestErrorHandling(operation, text, fallback);
    handling.reportError(error);
    if (recheck && !isRefusal(error)) {
      const uncertain = text('serverAdmin.uncertain');
      if (!this.isLeft(visit)) {
        visit.error.set(uncertain);
        return recheck().pipe(takeUntil(this.left));
      }
      this.showAfterLeaving(subject, uncertain);
      options.changedAfterLeaving?.(false);
      return EMPTY;
    }
    const reason = options.reason?.(error) ?? handling.formatError(error);
    if (this.isLeft(visit)) {
      this.showFailureAfterLeaving(subject, fallback, reason);
    } else {
      visit.error.set(reason);
    }
    return EMPTY;
  }

  /** A shared reason, such as a timeout, does not say what failed. */
  private showFailureAfterLeaving(
    subject: string | null,
    fallback: string,
    reason: string,
  ): void {
    this.showAfterLeaving(
      subject,
      reason === fallback ? reason : `${fallback} ${reason}`,
    );
  }

  /** Stays until it is closed. */
  private showAfterLeaving(subject: string | null, failure: string): void {
    this.toast.show(
      subject === null
        ? failure
        : this.translate()('serverAdmin.failureAbout', { subject, failure }),
      { variant: 'danger', duration: 0 },
    );
  }
}
