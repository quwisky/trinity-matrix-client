import { Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  LocalDataWipeService,
  SessionStorageService,
  removalBegan,
} from '@trinity/platform-native';
import {
  EMPTY,
  Observable,
  catchError,
  concat,
  concatMap,
  defer,
  from,
  ignoreElements,
  map,
  mergeMap,
  of,
  reduce,
  switchMap,
  tap,
  timeout,
} from 'rxjs';
import {
  AccountCleanupAttempt,
  runDetachedCleanupAttempt,
} from './account-cleanup-attempt';
import { ACCOUNT_CLEANUP_STEP_BUDGET_MS } from './account-cleanup-policy';
import { ACCOUNT_LIFECYCLE_PORT } from './account-lifecycle.port';
import {
  accountSignOutSettlement,
  accountUnavailable,
  survivingActiveAccount,
} from './account-sign-out-outcome';
import {
  AccountSignOutRetryWorkflow,
  providerRevocationUnresolved,
  sharedFilesWipe,
  remoteLogout,
  remoteLogoutScope,
  type SignOutRetryContext,
} from './account-sign-out-retry.workflow';
import type {
  AccountCleanupIssue,
  AccountSignOutOutcome,
  InstallationResetOutcome,
} from './account-runtime.models';
import { InstallationResetWorkflow } from './installation-reset.workflow';

/** Matrix-backed Account-removal workflow kept separate from restore and establishment. */
@Injectable({ providedIn: 'root' })
export class AccountLifecycleAdapter {
  private readonly matrix = inject(MatrixClientService);
  private readonly storage = inject(SessionStorageService);
  private readonly wipe = inject(LocalDataWipeService);
  private readonly lifecycle = inject(ACCOUNT_LIFECYCLE_PORT);
  private readonly installationReset = inject(InstallationResetWorkflow);
  private readonly signOutRetry = inject(AccountSignOutRetryWorkflow);

  constructor() {
    this.matrix.endedByServer
      .pipe(
        mergeMap((accountId) => this.forgetEndedAccount(accountId)),
        takeUntilDestroyed(),
      )
      .subscribe();
  }

  signOutAccount(accountId: string): Observable<AccountSignOutOutcome> {
    return defer(() => {
      let terminalOverride: AccountSignOutOutcome | null = null;
      let remainingAccountIds: readonly string[] = [];
      let retryContext: SignOutRetryContext | null = null;
      return runDetachedCleanupAttempt<AccountSignOutOutcome>(
        (issues, pending) => ({
          kind: 'uncertain-cleanup',
          accountId,
          issues,
          pending,
        }),
        (attempt) =>
          attempt
            .step(
              this.storage.list().pipe(
                map((accounts) => ({ kind: 'available' as const, accounts })),
                catchError(() => of({ kind: 'unavailable' as const })),
              ),
              {
                budgetMs: ACCOUNT_CLEANUP_STEP_BUDGET_MS.registryRead,
                scope: 'account-registry',
                recovery: 'retry-sign-out',
                waitAfterBudget: true,
              },
            )
            .pipe(
              switchMap((registry) => {
                if (registry.kind === 'unavailable') {
                  terminalOverride = {
                    kind: 'failed',
                    accountId,
                    failure: 'local-state-unavailable',
                    recovery: 'retry-sign-out',
                  };
                  return of(void 0);
                }
                const record = registry.accounts.find(
                  (entry) => entry.userId === accountId,
                );
                if (!record) {
                  terminalOverride = {
                    kind: 'failed',
                    accountId,
                    failure: 'account-unavailable',
                    recovery: 'retry-sign-out',
                  };
                  return of(void 0);
                }
                remainingAccountIds = registry.accounts
                  .map((entry) => entry.userId)
                  .filter((id) => id !== accountId);
                retryContext = {
                  accountId,
                  lineage: record.lineage,
                  remainingAccountIds,
                  client: this.matrix.clientFor(accountId),
                  // A re-auth target's tokens are already gone; a lost store key's are not.
                  providerExpected:
                    Boolean(record.oidc) &&
                    !this.matrix.reauthTargets().includes(accountId),
                  forgetsPreferences: false,
                  session: null,
                };
                return this.runSignOut(attempt, retryContext);
              }),
            ),
        (attempt) =>
          terminalOverride ??
          this.settle(attempt, accountId, remainingAccountIds, retryContext),
        () => ({
          kind: 'failed',
          accountId,
          failure: 'local-state-unavailable',
          recovery: 'retry-sign-out',
        }),
      );
    });
  }

  /**
   * Remove an account its homeserver has deleted. The server already dropped its devices,
   * pushers and tokens, so nothing remote is attempted: a `logout` would only fail with
   * `M_UNKNOWN_TOKEN`. Unlike ordinary removal, its device preferences are forgotten too.
   */
  removeDeletedAccount(accountId: string): Observable<AccountSignOutOutcome> {
    return defer(() => {
      let terminalOverride: AccountSignOutOutcome | null = null;
      let retryContext: SignOutRetryContext | null = null;
      let remainingAccountIds: readonly string[] = [];
      return runDetachedCleanupAttempt<AccountSignOutOutcome>(
        (issues, pending) => ({
          kind: 'uncertain-cleanup',
          accountId,
          issues,
          pending,
        }),
        (attempt) =>
          attempt
            .step(
              this.storage.list().pipe(
                map((accounts) => ({ kind: 'available' as const, accounts })),
                catchError(() => of({ kind: 'unavailable' as const })),
              ),
              {
                budgetMs: ACCOUNT_CLEANUP_STEP_BUDGET_MS.registryRead,
                scope: 'account-registry',
                recovery: 'retry-sign-out',
                waitAfterBudget: true,
              },
            )
            .pipe(
              switchMap((registry) => {
                const record =
                  registry.kind === 'available'
                    ? registry.accounts.find(
                        (entry) => entry.userId === accountId,
                      )
                    : undefined;
                if (registry.kind === 'unavailable' || !record) {
                  terminalOverride = {
                    kind: 'failed',
                    accountId,
                    failure:
                      registry.kind === 'unavailable'
                        ? 'local-state-unavailable'
                        : 'account-unavailable',
                    recovery: 'retry-sign-out',
                  };
                  return of(void 0);
                }
                remainingAccountIds = registry.accounts
                  .map((entry) => entry.userId)
                  .filter((id) => id !== accountId);
                retryContext = {
                  accountId,
                  lineage: record.lineage,
                  remainingAccountIds,
                  // Its sessions ended with it, so a retry has nothing to log out.
                  client: null,
                  providerExpected: false,
                  forgetsPreferences: true,
                  session: null,
                };
                return this.runDeletedRemoval(
                  attempt,
                  accountId,
                  remainingAccountIds,
                );
              }),
            ),
        (attempt) =>
          terminalOverride ??
          this.settle(attempt, accountId, remainingAccountIds, retryContext),
        () => ({
          kind: 'failed',
          accountId,
          failure: 'local-state-unavailable',
          recovery: 'retry-sign-out',
        }),
      );
    });
  }

  /**
   * Retry only residue retained by a settled removal attempt. An account signed in again since
   * has none of its own left to retry, live or not: it is removed in full. The stored record
   * tells, as a sign-in left while it was being saved never got to forget the residue.
   */
  retrySignOutCleanup(
    accountId: string,
    issues: readonly AccountCleanupIssue[],
  ): Observable<AccountSignOutOutcome> {
    return defer(() => {
      if (
        this.matrix.accountIds().includes(accountId) ||
        !this.signOutRetry.has(accountId)
      ) {
        this.signOutRetry.clear(accountId);
        return this.signOutAccount(accountId);
      }
      return this.storage.list().pipe(
        timeout(ACCOUNT_CLEANUP_STEP_BUDGET_MS.registryRead),
        // Unread, nothing says the account was signed in again.
        catchError(() => of([])),
        switchMap((accounts) => {
          const record = accounts.find((entry) => entry.userId === accountId);
          return record && !this.signOutRetry.isFrom(record)
            ? this.signOutAccount(accountId)
            : this.signOutRetry.retry(accountId, issues);
        }),
      );
    });
  }

  /**
   * Retry residue alone: an account signed in again since is never removed by it, so nothing
   * is retried while the registry cannot say whether there is one.
   */
  retrySignOutLeftovers(
    accountId: string,
    issues: readonly AccountCleanupIssue[],
  ): Observable<AccountSignOutOutcome> {
    return defer(() => {
      if (this.matrix.accountIds().includes(accountId)) {
        return of(accountUnavailable(accountId));
      }
      return this.storage.list().pipe(
        timeout(ACCOUNT_CLEANUP_STEP_BUDGET_MS.registryRead),
        catchError(() => of(null)),
        switchMap((accounts): Observable<AccountSignOutOutcome> => {
          if (!accounts) {
            return of({
              kind: 'failed',
              accountId,
              failure: 'local-state-unavailable',
              recovery: 'retry-sign-out',
            });
          }
          const record = accounts.find((entry) => entry.userId === accountId);
          return record && !this.signOutRetry.isFrom(record)
            ? of(accountUnavailable(accountId))
            : this.signOutRetry.retry(accountId, issues);
        }),
      );
    });
  }

  /**
   * Finish each removal a reload or crash cut short, before a start sweeps stores or restores
   * accounts. One that can't be finished now stays marked for the next start.
   */
  finishInterruptedRemovals(): Observable<void> {
    return defer(() => this.storage.list()).pipe(
      concatMap((accounts) =>
        from(accounts.filter(removalBegan)).pipe(
          concatMap(({ userId }) => this.finishRemoval(userId)),
        ),
      ),
      catchError(() => EMPTY),
      reduce(() => undefined, undefined),
    );
  }

  resetInstallation(): Observable<InstallationResetOutcome> {
    return this.installationReset.reset();
  }

  retryInstallationCleanup(
    issues: readonly AccountCleanupIssue[],
  ): Observable<InstallationResetOutcome> {
    return this.installationReset.retry(issues);
  }

  /**
   * Delete what this device keeps for an account outside its Matrix client, which has already
   * wiped its stores and record. Best effort: one failed step never skips another.
   */
  private forgetEndedAccount(accountId: string): Observable<unknown> {
    return from<Observable<unknown>[]>([
      defer(() => of(this.lifecycle.clearDrafts(accountId))),
      defer(() => this.lifecycle.forgetPushHandoff(accountId)),
      defer(() => this.lifecycle.forgetMentionHistory(accountId)),
      defer(() => this.lifecycle.forgetVerifiedKeys(accountId)),
      defer(() => this.wipe.wipeSharedFiles()),
    ]).pipe(mergeMap((step) => step.pipe(catchError(() => EMPTY))));
  }

  private finishRemoval(accountId: string): Observable<unknown> {
    return concat(
      this.forgetEndedAccount(accountId).pipe(
        ignoreElements(),
        timeout(ACCOUNT_CLEANUP_STEP_BUDGET_MS.databaseWipe),
        catchError(() => EMPTY),
      ),
      // A later restore in the same page may find a revocation still waiting for its retry; a
      // process's first one sweeps the native tokens itself.
      this.storage
        .remove(accountId, { keepNativeTokens: true })
        .pipe(timeout(ACCOUNT_CLEANUP_STEP_BUDGET_MS.registryWrite)),
    ).pipe(catchError(() => EMPTY));
  }

  /** Best effort: without the mark, only a removal cut short is left to the person. */
  private markRemoving(accountId: string): Observable<void> {
    return defer(() => this.storage.markRemoving(accountId)).pipe(
      timeout(ACCOUNT_CLEANUP_STEP_BUDGET_MS.registryWrite),
      catchError(() => of(void 0)),
    );
  }

  private runSignOut(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
    context: SignOutRetryContext,
  ): Observable<unknown> {
    const { accountId, remainingAccountIds } = context;
    // A live client carries its own tokens; only without one does revoking at the
    // provider depend on reading the stored session.
    const providerNeedsSession = context.providerExpected && !context.client;
    // The push handoff goes first, while the token it holds is still valid: once a
    // later step revokes it, a lingering copy would only sit in the native store.
    return attempt
      .capture(
        this.lifecycle.forgetPushHandoff(accountId),
        'notifications',
        'retry-sign-out',
        ACCOUNT_CLEANUP_STEP_BUDGET_MS.notificationUnregister,
      )
      .pipe(
        concatMap(() =>
          attempt.step(
            this.storage.load(accountId).pipe(
              catchError(() => {
                attempt.addIssue('secure-storage', 'retry-sign-out');
                if (providerNeedsSession) {
                  attempt.addIssue('provider-session', 'restart-application');
                }
                return of(null);
              }),
            ),
            {
              budgetMs: ACCOUNT_CLEANUP_STEP_BUDGET_MS.sessionRead,
              scope: 'secure-storage',
              recovery: 'retry-sign-out',
              fallback: null,
              onTimeout: () => {
                if (providerNeedsSession) {
                  attempt.addIssue('provider-session', 'retry-sign-out');
                }
              },
              onSettled: (session) => {
                context.session = session;
                // Never resolves: a late read must not erase a failed revocation.
                if (providerNeedsSession && !session?.oidc) {
                  attempt.addIssue('provider-session', 'restart-application');
                }
              },
            },
          ),
        ),
        switchMap(() =>
          from([
            attempt.capture(
              remainingAccountIds.length === 0
                ? this.lifecycle.unregisterNotifications()
                : this.lifecycle.unregisterNotifications(accountId),
              'notifications',
              'retry-sign-out',
              ACCOUNT_CLEANUP_STEP_BUDGET_MS.notificationUnregister,
            ),
            // Before the logout, after which the stored session can't open the account again.
            this.markRemoving(accountId),
            // One remote step: a separate provider revocation would revoke every OAuth token
            // twice, since logout() already does it.
            attempt.capture(
              remoteLogout(context, this.matrix),
              remoteLogoutScope(context),
              'retry-sign-out',
              ACCOUNT_CLEANUP_STEP_BUDGET_MS.matrixLogout,
            ),
          ]).pipe(concatMap((operation) => operation)),
        ),
        reduce(() => undefined, undefined),
        concatMap(() =>
          remainingAccountIds.length === 0
            ? this.clearLastAccount(attempt, accountId)
            : this.removeOneAccount(attempt, accountId, remainingAccountIds),
        ),
      );
  }

  /** The outcome of a removal that has settled; what it left can then be retried. */
  private settle(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
    accountId: string,
    remainingAccountIds: readonly string[],
    retryContext: SignOutRetryContext | null,
  ): AccountSignOutOutcome {
    const issues = attempt.settledIssues();
    if (issues.length === 0) this.signOutRetry.clear(accountId);
    else if (retryContext) this.signOutRetry.retain(retryContext);
    return accountSignOutSettlement(
      this.matrix.activeUserId(),
      { accountId, remainingAccountIds },
      issues,
    );
  }

  private runDeletedRemoval(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
    accountId: string,
    remainingAccountIds: readonly string[],
  ): Observable<void> {
    return this.markRemoving(accountId).pipe(
      concatMap(() =>
        attempt.capture(
          this.lifecycle.forgetPushHandoff(accountId),
          'notifications',
          'retry-sign-out',
          ACCOUNT_CLEANUP_STEP_BUDGET_MS.notificationUnregister,
        ),
      ),
      concatMap(() =>
        attempt.capture(
          this.lifecycle.forgetAccountPreferences(accountId),
          'preferences',
          'retry-sign-out',
          ACCOUNT_CLEANUP_STEP_BUDGET_MS.preferencesWipe,
        ),
      ),
      concatMap(() =>
        remainingAccountIds.length === 0
          ? this.clearLastAccount(attempt, accountId).pipe(
              // After the client is gone: with it still listed, this would try to remove
              // its pusher with the revoked token.
              concatMap(() =>
                attempt.capture(
                  this.lifecycle.unregisterNotifications(),
                  'notifications',
                  'retry-sign-out',
                  ACCOUNT_CLEANUP_STEP_BUDGET_MS.notificationUnregister,
                ),
              ),
            )
          : this.removeOneAccount(attempt, accountId, remainingAccountIds),
      ),
    );
  }

  private forgetRecords(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
    accountId: string,
  ): Observable<void> {
    return attempt
      .capture(
        // Again: a message that came in while signing out may have shown one since the first step.
        this.lifecycle.withdrawNotifications(accountId),
        'notifications',
        'retry-sign-out',
        ACCOUNT_CLEANUP_STEP_BUDGET_MS.notificationUnregister,
      )
      .pipe(
        concatMap(() =>
          attempt.capture(
            this.lifecycle.forgetVerifiedKeys(accountId),
            'preferences',
            'retry-sign-out',
            ACCOUNT_CLEANUP_STEP_BUDGET_MS.preferencesWipe,
          ),
        ),
        concatMap(() =>
          attempt.capture(
            this.lifecycle.forgetMentionHistory(accountId),
            'indexed-db',
            'restart-application',
            ACCOUNT_CLEANUP_STEP_BUDGET_MS.databaseWipe,
          ),
        ),
      );
  }

  private clearLastAccount(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
    accountId: string,
  ): Observable<void> {
    return attempt
      .capture(
        this.matrix.remove(accountId),
        'crypto-and-cache',
        'restart-application',
        ACCOUNT_CLEANUP_STEP_BUDGET_MS.matrixStop,
      )
      .pipe(
        // After the client stops, so no late write follows; the next start's sweep covers a failure.
        concatMap(() => this.forgetRecords(attempt, accountId)),
        tap(() => this.clearSharedAccountState(attempt)),
        concatMap(() => sharedFilesWipe(attempt, this.wipe)),
        concatMap(() =>
          attempt.capture(
            defer(() =>
              providerRevocationUnresolved(attempt)
                ? this.storage.clear({ keepNativeTokens: true })
                : this.storage.clear(),
            ),
            'account-registry',
            'retry-sign-out',
            ACCOUNT_CLEANUP_STEP_BUDGET_MS.registryWrite,
            () => attempt.resolveIssue('secure-storage'),
          ),
        ),
      );
  }

  private removeOneAccount(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
    accountId: string,
    remainingAccountIds: readonly string[],
  ): Observable<void> {
    return attempt
      .capture(
        this.matrix.remove(accountId),
        'crypto-and-cache',
        'restart-application',
        ACCOUNT_CLEANUP_STEP_BUDGET_MS.matrixStop,
      )
      .pipe(
        // After the client stops, so no late write follows; the next start's sweep covers a failure.
        concatMap(() => this.forgetRecords(attempt, accountId)),
        tap(() => this.clearDrafts(attempt, accountId)),
        concatMap(() => sharedFilesWipe(attempt, this.wipe)),
        concatMap(() =>
          attempt.capture(
            defer(() =>
              providerRevocationUnresolved(attempt)
                ? this.storage.remove(accountId, { keepNativeTokens: true })
                : this.storage.remove(accountId),
            ),
            'account-registry',
            'retry-sign-out',
            ACCOUNT_CLEANUP_STEP_BUDGET_MS.registryWrite,
            () => attempt.resolveIssue('secure-storage'),
          ),
        ),
        concatMap(() => {
          const currentActive = this.matrix.activeUserId();
          const active = survivingActiveAccount(
            currentActive,
            remainingAccountIds,
          );
          if (
            active &&
            active !== currentActive &&
            this.matrix.clientFor(active)
          ) {
            this.matrix.setActive(active);
          }
          return active
            ? attempt.capture(
                this.storage.setActive(active),
                'account-registry',
                'retry-sign-out',
                ACCOUNT_CLEANUP_STEP_BUDGET_MS.registryWrite,
              )
            : of(void 0);
        }),
      );
  }

  private clearSharedAccountState(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
  ): void {
    try {
      this.lifecycle.releaseSharedCaches();
    } catch {
      attempt.addIssue('crypto-and-cache', 'restart-application');
    }
    this.clearDrafts(attempt);
  }

  private clearDrafts(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
    accountId?: string,
  ): void {
    try {
      this.lifecycle.clearDrafts(accountId);
    } catch {
      attempt.addIssue('drafts', 'retry-sign-out');
    }
  }
}
