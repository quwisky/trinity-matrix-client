import {
  DestroyRef,
  ErrorHandler,
  Injectable,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  EMPTY,
  Observable,
  catchError,
  concat,
  defer,
  finalize,
  from,
  ignoreElements,
  map,
  mergeMap,
  of,
  switchMap,
  tap,
  throwError,
  toArray,
} from 'rxjs';
import {
  ACCOUNT_RESTORE_POLICY,
  ACCOUNT_RUNTIME_ADAPTER,
  type SavedAccountsSnapshot,
} from './account-runtime.adapter';
import {
  accountRestoreResultFor,
  accountRestoreTransitionResult,
  emptyAccountRestoreResult,
} from './account-restore-results';
import { restoreAccountWithinPolicy } from './account-restore-attempt';
import type {
  AccountRestoreOutcome,
  AccountRestoreRole,
  AccountRestoreResult,
  AccountRuntimeOperation,
  AccountRuntimeState,
} from './account-runtime.models';

type Publish = (state: AccountRuntimeState) => void;

/**
 * Internal workflow for a start's restore: the Active Account first, then the inactive
 * Accounts and the native token sweep, inside the start or after it settles.
 */
@Injectable({ providedIn: 'root' })
export class SavedAccountsRestoreWorkflow {
  private readonly adapter = inject(ACCOUNT_RUNTIME_ADAPTER);
  private readonly policy = inject(ACCOUNT_RESTORE_POLICY);
  private readonly destroyRef = inject(DestroyRef);
  private readonly errors = inject(ErrorHandler);
  private restoredOnce = false;
  private readonly backgroundRestoring = signal(false);
  private readonly pendingRestores = signal<ReadonlySet<string>>(new Set());

  /** Whether the background run after a start is still going. */
  readonly inBackground = this.backgroundRestoring.asReadonly();
  /** The inactive Accounts the background run has not settled yet. */
  readonly pending = this.pendingRestores.asReadonly();

  run(
    operation: AccountRuntimeOperation | null,
    publish: Publish,
    onSettled: (result: AccountRestoreResult) => void,
    onInactiveOutcome: (outcome: AccountRestoreOutcome) => void,
  ): Observable<AccountRestoreResult> {
    return defer(() => {
      if (operation) {
        return of(accountRestoreTransitionResult(operation));
      }
      // Only a process's first restore: a later one can run after an offline sign-out, whose
      // kept record still awaits its retry. What it skips waits for the next start.
      const sweepsNativeTokens = !this.restoredOnce;
      this.restoredOnce = true;
      let termination: 'pending' | 'settled' | 'failed' = 'pending';
      let activeAccountId: string | null = null;
      let totalAccounts = 0;
      const outcomes = new Map<string, AccountRestoreOutcome>();

      publish({
        phase: 'restoring',
        activeAccountId,
        totalAccounts,
        outcomes: [],
      });

      return this.adapter.sweepOrphanedStores().pipe(
        catchError(() => of(void 0)),
        switchMap(() => this.adapter.readSavedAccounts()),
        switchMap((snapshot) => {
          if (snapshot.kind === 'corrupt-local-state') {
            return of({
              result: emptyAccountRestoreResult('local-state-unavailable'),
              background: null,
            });
          }
          activeAccountId = activeAccountOf(snapshot);
          totalAccounts = snapshot.accountIds.length;
          this.publishProgress(
            publish,
            activeAccountId,
            totalAccounts,
            outcomes,
          );
          return this.restoreActive(
            { ...snapshot, activeAccountId },
            outcomes,
            publish,
          ).pipe(
            switchMap((restored) =>
              restored.result.kind === 'restored' &&
              restored.result.activeAccountId !== snapshot.activeAccountId
                ? this.rememberActive(restored.result.activeAccountId).pipe(
                    map(() => restored),
                  )
                : of(restored),
            ),
          );
        }),
        // Without a background run, still restoring, so no sign-in can start until the sweep
        // has read its list.
        switchMap((restored) =>
          restored.background ||
          !sweepsNativeTokens ||
          restored.result.kind === 'local-state-unavailable'
            ? of(restored)
            : this.adapter.sweepNativeTokens().pipe(
                catchError(() => of(void 0)),
                map(() => restored),
              ),
        ),
        tap(({ result, background }) => {
          termination = 'settled';
          onSettled(result);
          publish({ phase: 'settled', result });
          if (background) {
            this.restoreInBackground(
              background,
              sweepsNativeTokens,
              onInactiveOutcome,
            );
          }
        }),
        map(({ result }) => result),
        catchError((error: unknown) => {
          termination = 'failed';
          return throwError(() => error);
        }),
        finalize(() => {
          if (termination !== 'settled') {
            publish({
              phase: termination === 'failed' ? 'failed' : 'cancelled',
              activeAccountId,
              totalAccounts,
              outcomes: [...outcomes.values()],
            });
          }
        }),
      );
    });
  }

  /**
   * Settles once the Active Account is ready, naming the inactive Accounts left for the
   * background. When it is not ready, the start is blocked anyway, so the inactive Accounts
   * restore inside it and the recovery commands are not refused by a background run. One of
   * them takes over when only a new sign-in can bring the Active Account back.
   */
  private restoreActive(
    snapshot: Extract<SavedAccountsSnapshot, { kind: 'available' }>,
    outcomes: Map<string, AccountRestoreOutcome>,
    publish: Publish,
  ): Observable<{
    readonly result: AccountRestoreResult;
    readonly background: readonly string[] | null;
  }> {
    if (snapshot.accountIds.length === 0) {
      return of({
        result: emptyAccountRestoreResult('no-accounts'),
        background: null,
      });
    }
    const activeAccountId = snapshot.activeAccountId;
    if (
      !activeAccountId ||
      new Set(snapshot.accountIds).size !== snapshot.accountIds.length
    ) {
      return of({
        result: emptyAccountRestoreResult('local-state-unavailable'),
        background: null,
      });
    }
    const orderedAccountIds = [
      activeAccountId,
      ...snapshot.accountIds.filter(
        (accountId) => accountId !== activeAccountId,
      ),
    ];
    const record = (outcome: AccountRestoreOutcome): void => {
      outcomes.set(outcome.accountId, outcome);
      this.publishProgress(
        publish,
        activeAccountId,
        orderedAccountIds.length,
        outcomes,
      );
    };
    // Alone, so the Active Account is first in the crypto setup queue.
    return this.restoreOne(activeAccountId, 'active').pipe(
      tap(record),
      switchMap((active) =>
        active.kind === 'ready'
          ? of({
              result: accountRestoreResultFor(activeAccountId, [active]),
              background: orderedAccountIds.slice(1),
            })
          : from(orderedAccountIds.slice(1)).pipe(
              mergeMap(
                (accountId) =>
                  this.restoreOne(accountId, 'inactive').pipe(tap(record)),
                this.policy.concurrency,
              ),
              toArray(),
              switchMap(() =>
                this.settleBlocked(
                  activeAccountId,
                  orderedAccountIds.map((accountId) =>
                    outcomes.get(accountId)!,
                  ),
                ),
              ),
              map((result) => ({ result, background: null })),
            ),
      ),
    );
  }

  /** Moves to the first other Account that restored when retrying cannot help the active one. */
  private settleBlocked(
    activeAccountId: string,
    accounts: readonly AccountRestoreOutcome[],
  ): Observable<AccountRestoreResult> {
    const blocked = accountRestoreResultFor(activeAccountId, accounts);
    const next = accounts.find((account) => account.kind === 'ready');
    if (!next || !accounts.some(needsActiveSignIn)) return of(blocked);
    return defer(() => this.adapter.commitActiveAccount(next.accountId)).pipe(
      map((commit) =>
        commit.kind === 'ready'
          ? accountRestoreResultFor(
              next.accountId,
              accounts.map((account) => ({
                ...account,
                role: account === next ? 'active' : 'inactive',
              })),
            )
          : blocked,
      ),
      catchError((error: unknown) => {
        this.errors.handleError(error);
        return of(blocked);
      }),
    );
  }

  /**
   * After the start settles: the inactive Accounts, then the native token sweep. Sign-in and the
   * lifecycle commands wait for both, so the sweep reads a list no sign-in changed; a switch
   * waits only for its own target.
   */
  private restoreInBackground(
    accountIds: readonly string[],
    sweepsNativeTokens: boolean,
    onInactiveOutcome: (outcome: AccountRestoreOutcome) => void,
  ): void {
    if (accountIds.length === 0 && !sweepsNativeTokens) return;
    this.backgroundRestoring.set(true);
    this.pendingRestores.set(new Set(accountIds));
    concat(
      from(accountIds).pipe(
        mergeMap(
          (accountId) =>
            this.restoreOne(accountId, 'inactive').pipe(
              catchError((error: unknown) => {
                this.errors.handleError(error);
                // An outcome all the same, so health reports it and a retry can reach it.
                return of({
                  kind: 'failed' as const,
                  failure: 'unexpected' as const,
                  accountId,
                  role: 'inactive' as const,
                });
              }),
              tap((outcome) => {
                this.pendingRestores.update((pending) => {
                  const next = new Set(pending);
                  next.delete(accountId);
                  return next;
                });
                onInactiveOutcome(outcome);
              }),
            ),
          this.policy.concurrency,
        ),
        ignoreElements(),
      ),
      sweepsNativeTokens
        ? defer(() => this.adapter.sweepNativeTokens()).pipe(
            catchError(() => EMPTY),
          )
        : EMPTY,
    )
      .pipe(
        finalize(() => {
          this.pendingRestores.set(new Set());
          this.backgroundRestoring.set(false);
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }

  /** Best effort: when it fails, the next start picks the same Account again. */
  private rememberActive(accountId: string): Observable<unknown> {
    return defer(() => this.adapter.commitActiveAccount(accountId)).pipe(
      catchError((error: unknown) => {
        this.errors.handleError(error);
        return of(void 0);
      }),
    );
  }

  private restoreOne(
    accountId: string,
    role: AccountRestoreRole,
  ): Observable<AccountRestoreOutcome> {
    return restoreAccountWithinPolicy(
      this.adapter,
      this.policy,
      accountId,
      role,
    );
  }

  private publishProgress(
    publish: Publish,
    activeAccountId: string | null,
    totalAccounts: number,
    outcomes: ReadonlyMap<string, AccountRestoreOutcome>,
  ): void {
    publish({
      phase: 'restoring',
      activeAccountId,
      totalAccounts,
      outcomes: [...outcomes.values()],
    });
  }
}

function needsActiveSignIn(outcome: AccountRestoreOutcome): boolean {
  return (
    outcome.role === 'active' &&
    (outcome.kind === 'reauthentication-required' ||
      (outcome.kind === 'failed' &&
        outcome.failure === 'crypto-store-key-lost'))
  );
}

/**
 * The saved Active Account, or the first saved one when none is named. A sign-in saves its
 * Account before starting it and names it active only afterwards, so one cut short in between
 * leaves a saved Account that nothing points to.
 */
function activeAccountOf({
  activeAccountId,
  accountIds,
}: Extract<SavedAccountsSnapshot, { kind: 'available' }>): string | null {
  return activeAccountId && accountIds.includes(activeAccountId)
    ? activeAccountId
    : (accountIds[0] ?? null);
}
