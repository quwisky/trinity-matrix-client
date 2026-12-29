import { DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { matrixRequestErrorHandling } from '@trinity/util/matrix';
import { EMPTY, Observable, finalize, last, switchMap } from 'rxjs';
import { serverAdminTranslator } from './server-admin-translator';

/**
 * Asks, runs once, then `done`. Ignores a second call until the first has settled. Build it in an
 * injection context, whose end drops the result.
 */
export class AdminAction {
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = serverAdminTranslator();
  private readonly _busy = signal(false);
  private readonly _error = signal<string | null>(null);

  readonly busy = this._busy.asReadonly();
  /** Why the last run failed, in the user's language; null once another has started. */
  readonly error = this._error.asReadonly();

  run<T>(options: {
    /** Names the action in a diagnostic, so without any ID. */
    readonly operation: string;
    /** Null or false declines. */
    readonly confirm$: Observable<T | null | false>;
    readonly request: (answer: T) => Observable<unknown>;
    readonly done: () => void;
    /** Words a failure that has no shared text. */
    readonly fallback: string | ((error: unknown) => string);
  }): void {
    if (this._busy()) return;
    this._busy.set(true);
    this._error.set(null);
    options.confirm$
      .pipe(
        switchMap((answer) =>
          answer === null || answer === false
            ? EMPTY
            : options.request(answer).pipe(last(null, undefined)),
        ),
        finalize(() => this._busy.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: options.done,
        error: (error: unknown) => {
          const { fallback, operation } = options;
          const handling = matrixRequestErrorHandling(
            operation,
            this.translate(),
            typeof fallback === 'string' ? fallback : fallback(error),
          );
          handling.reportError(error);
          this._error.set(handling.formatError(error));
        },
      });
  }
}
