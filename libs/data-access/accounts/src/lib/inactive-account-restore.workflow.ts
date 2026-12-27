import { ErrorHandler, Injectable, inject, signal } from '@angular/core';
import {
  Observable,
  catchError,
  finalize,
  map,
  of,
  shareReplay,
  switchMap,
} from 'rxjs';
import {
  ACCOUNT_RESTORE_POLICY,
  ACCOUNT_RUNTIME_ADAPTER,
} from './account-runtime.adapter';
import type {
  AccountRestoreOutcome,
  InactiveAccountRestoreRetryOutcome,
} from './account-runtime.models';
import { restoreAccountWithinPolicy } from './account-restore-attempt';

/** Owns exact inactive-Account retry deduplication and its per-Account deadline. */
@Injectable({ providedIn: 'root' })
export class InactiveAccountRestoreWorkflow {
  private readonly adapter = inject(ACCOUNT_RUNTIME_ADAPTER);
  private readonly policy = inject(ACCOUNT_RESTORE_POLICY);
  private readonly errors = inject(ErrorHandler);
  private readonly attempts = new Map<
    string,
    Observable<InactiveAccountRestoreRetryOutcome>
  >();
  private readonly retryingIds = signal<ReadonlySet<string>>(new Set());

  /** The Accounts a retry or a restart is restoring right now, kept beside the attempts. */
  readonly retrying = this.retryingIds.asReadonly();

  run(
    previous: AccountRestoreOutcome | undefined,
    publish: (outcome: AccountRestoreOutcome) => void,
  ): Observable<InactiveAccountRestoreRetryOutcome> {
    // An active one is here only when its native crypto was lost after it started.
    if (!previous || previous.kind === 'ready') {
      return of({ kind: 'unavailable' });
    }
    return this.attempt(previous.accountId, () =>
      this.restore(previous.accountId, publish),
    );
  }

  /** Starts a saved Account again; joins a retry or restart of it already running. */
  restart(
    accountId: string,
    publish: (outcome: AccountRestoreOutcome) => void,
  ): Observable<InactiveAccountRestoreRetryOutcome> {
    return this.attempt(accountId, () =>
      this.adapter.readSavedAccounts().pipe(
        switchMap((saved): Observable<InactiveAccountRestoreRetryOutcome> =>
          saved.kind === 'available' && saved.accountIds.includes(accountId)
            ? this.restore(accountId, publish)
            : of({ kind: 'unavailable' }),
        ),
        catchError((error: unknown) => {
          this.errors.handleError(error);
          // An outcome all the same, so health reports it and a retry can reach it.
          const crashed: AccountRestoreOutcome = {
            kind: 'failed',
            failure: 'unexpected',
            accountId,
            role: this.roleOf(accountId),
          };
          publish(crashed);
          return of(crashed);
        }),
      ),
    );
  }

  private attempt(
    accountId: string,
    start: () => Observable<InactiveAccountRestoreRetryOutcome>,
  ): Observable<InactiveAccountRestoreRetryOutcome> {
    const inFlight = this.attempts.get(accountId);
    if (inFlight) return inFlight;

    const attempt = start().pipe(
      finalize(() => {
        if (this.attempts.get(accountId) === attempt) {
          this.attempts.delete(accountId);
          this.retryingIds.set(new Set(this.attempts.keys()));
        }
      }),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
    this.attempts.set(accountId, attempt);
    this.retryingIds.set(new Set(this.attempts.keys()));
    return attempt;
  }

  private restore(
    accountId: string,
    publish: (outcome: AccountRestoreOutcome) => void,
  ): Observable<AccountRestoreOutcome> {
    return restoreAccountWithinPolicy(
      this.adapter,
      this.policy,
      accountId,
      this.roleOf(accountId),
    ).pipe(
      map((outcome) => {
        publish(outcome);
        return outcome;
      }),
    );
  }

  /**
   * A switch made since must stay, so active only while it still is. With no Account active,
   * as after a failed restart of the only one, it takes the free place.
   */
  private roleOf(accountId: string): AccountRestoreOutcome['role'] {
    const active = this.adapter.activeAccountId();
    return active === null || active === accountId ? 'active' : 'inactive';
  }
}
