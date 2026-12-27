import { Injectable, inject } from '@angular/core';
import { MatrixError } from 'matrix-js-sdk';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  LocalDataWipeService,
  SessionStorageService,
  type AccountRecord,
} from '@trinity/platform-native';
import type { MatrixSession } from '@trinity/util/matrix';
import {
  EMPTY,
  Observable,
  catchError,
  concat,
  concatMap,
  defer,
  from,
  of,
  reduce,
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
import type {
  AccountCleanupIssue,
  AccountCleanupScope,
  AccountSignOutOutcome,
} from './account-runtime.models';

export interface SignOutRetryContext {
  readonly accountId: string;
  /** Names the removed sign-in: each save of an account has its own. */
  readonly lineage: string | undefined;
  readonly remainingAccountIds: readonly string[];
  readonly client: ReturnType<MatrixClientService['clientFor']>;
  readonly providerExpected: boolean;
  /** Set for a deleted account: a sign-out keeps the account's preferences on this device. */
  readonly forgetsPreferences: boolean;
  session: MatrixSession | null;
}

/**
 * End the account's remote session once. matrix-js-sdk 43's `logout()` revokes an OAuth-native
 * session's tokens at its provider (and sends no `POST /logout`) and logs a password or SSO
 * session out at the homeserver. With no live client, say after a failed restore, the stored
 * session is logged out through a detached client so its token does not stay valid.
 */
export function remoteLogout(
  context: SignOutRetryContext,
  matrix: MatrixClientService,
): Observable<unknown> {
  return defer(() => {
    const client =
      context.client ??
      (context.session ? matrix.detachedClient(context.session) : null);
    return client
      ? from(client.logout(true)).pipe(
          catchError((error: unknown) => {
            // The homeserver no longer knows the token: the session is already ended.
            if (
              error instanceof MatrixError &&
              error.errcode === 'M_UNKNOWN_TOKEN'
            ) {
              return of(void 0);
            }
            throw error;
          }),
        )
      : of(void 0);
  });
}

/** Where a failed {@link remoteLogout} is reported: the provider owns OAuth tokens. */
export function remoteLogoutScope(
  context: SignOutRetryContext,
): AccountCleanupScope {
  return context.providerExpected ? 'provider-session' : 'matrix-session';
}

/**
 * Whether the provider revocation can still need the native vault record: it failed with a
 * retry standing, or has not settled within its step budget and may yet fail.
 */
export function providerRevocationUnresolved(
  attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
): boolean {
  return (
    attempt.pendingScopes().includes('provider-session') ||
    attempt
      .settledIssues()
      .some(
        ({ scope, recovery }) =>
          scope === 'provider-session' && recovery === 'retry-sign-out',
      )
  );
}

/**
 * Delete the decrypted attachments saved for the share sheet, which may be the leaving
 * account's. A failed delete is residue a sign-out retry repeats.
 */
export function sharedFilesWipe(
  attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
  wipe: LocalDataWipeService,
): Observable<unknown> {
  return attempt.step(
    defer(() => from(wipe.wipeSharedFiles())),
    {
      budgetMs: ACCOUNT_CLEANUP_STEP_BUDGET_MS.sharedFilesWipe,
      scope: 'shared-files',
      recovery: 'retry-sign-out',
      fallback: false,
      onSettled: (succeeded) => {
        if (succeeded) attempt.resolveIssue('shared-files');
        else attempt.addIssue('shared-files', 'retry-sign-out');
      },
    },
  );
}

/** Retains only the context required to retry settled, safe Account-removal residue. */
@Injectable({ providedIn: 'root' })
export class AccountSignOutRetryWorkflow {
  private readonly matrix = inject(MatrixClientService);
  private readonly storage = inject(SessionStorageService);
  private readonly wipe = inject(LocalDataWipeService);
  private readonly lifecycle = inject(ACCOUNT_LIFECYCLE_PORT);
  private readonly residue = new Map<string, SignOutRetryContext>();

  retain(context: SignOutRetryContext): void {
    this.residue.set(context.accountId, context);
  }

  has(accountId: string): boolean {
    return this.residue.has(accountId);
  }

  /** Whether the residue is from the sign-in this record was saved by. */
  isFrom(record: AccountRecord): boolean {
    return this.residue.get(record.userId)?.lineage === record.lineage;
  }

  /** Also called when a sign-in saves the account again: the residue is not the new session's. */
  clear(accountId: string): void {
    this.residue.delete(accountId);
  }

  retry(
    accountId: string,
    issues: readonly AccountCleanupIssue[],
  ): Observable<AccountSignOutOutcome> {
    return defer(() => {
      const context = this.residue.get(accountId);
      if (!context) {
        return of(accountUnavailable(accountId));
      }
      return runDetachedCleanupAttempt<AccountSignOutOutcome>(
        (settled, pending) => ({
          kind: 'uncertain-cleanup',
          accountId,
          issues: settled,
          pending,
        }),
        (attempt) => this.run(attempt, context, issues),
        (attempt) => this.terminal(attempt, context),
        (attempt) => {
          attempt.addIssue('account-registry', 'retry-sign-out');
          return this.terminal(attempt, context);
        },
      );
    });
  }

  private run(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
    context: SignOutRetryContext,
    issues: readonly AccountCleanupIssue[],
  ): Observable<unknown> {
    for (const issue of issues) attempt.addIssue(issue.scope, issue.recovery);
    const retryable = new Set(
      issues
        .filter(({ recovery }) => recovery === 'retry-sign-out')
        .map(({ scope }) => scope),
    );
    const operations: Observable<unknown>[] = [];
    if (retryable.has('notifications')) {
      operations.push(...this.retryNotifications(attempt, context));
    }
    const logoutScope = remoteLogoutScope(context);
    // Without a client or a stored session there is nothing to log out with, and
    // resolving the residue anyway would claim a revocation that never happened.
    if (retryable.has(logoutScope) && (context.client || context.session)) {
      operations.push(
        this.retryStep(
          attempt,
          remoteLogout(context, this.matrix),
          logoutScope,
          ACCOUNT_CLEANUP_STEP_BUDGET_MS.matrixLogout,
        ),
      );
    }
    if (retryable.has('drafts')) {
      operations.push(
        this.retryStep(
          attempt,
          defer(() => {
            this.lifecycle.clearDrafts(context.accountId);
            return of(void 0);
          }),
          'drafts',
          ACCOUNT_CLEANUP_STEP_BUDGET_MS.registryWrite,
        ),
      );
    }
    if (retryable.has('preferences')) {
      operations.push(
        this.retryStep(
          attempt,
          concat(
            this.lifecycle.forgetVerifiedKeys(context.accountId),
            context.forgetsPreferences
              ? this.lifecycle.forgetAccountPreferences(context.accountId)
              : EMPTY,
          ).pipe(reduce(() => undefined, undefined)),
          'preferences',
          ACCOUNT_CLEANUP_STEP_BUDGET_MS.preferencesWipe,
        ),
      );
    }
    if (retryable.has('shared-files')) {
      operations.push(sharedFilesWipe(attempt, this.wipe));
    }
    if (retryable.has('account-registry') || retryable.has('secure-storage')) {
      operations.push(this.retryAccountRegistry(attempt, context));
    }
    if (retryable.has(logoutScope) && logoutScope === 'provider-session') {
      // The removal kept the vault record for this revocation; it is dead weight once the
      // revocation resolved, and kept while it still stands.
      operations.push(
        defer(() =>
          providerRevocationUnresolved(attempt)
            ? of(void 0)
            : this.removeNativeTokens(context.accountId),
        ),
      );
    }
    return operations.length === 0
      ? of(void 0)
      : from(operations).pipe(
          concatMap((operation) => operation),
          reduce(() => undefined, undefined),
        );
  }

  /**
   * The push handoff removal and the pusher teardown share the `notifications` scope but
   * run as separate steps, so a refused removal never skips the teardown. The residue is
   * resolved only once both have succeeded.
   */
  private retryNotifications(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
    context: SignOutRetryContext,
  ): Observable<unknown>[] {
    let succeeded = 0;
    const step = (source: Observable<unknown>): Observable<unknown> =>
      attempt.step(source, {
        budgetMs: ACCOUNT_CLEANUP_STEP_BUDGET_MS.notificationUnregister,
        scope: 'notifications',
        recovery: 'retry-sign-out',
        onSettled: () => {
          succeeded += 1;
          if (succeeded === 2) attempt.resolveIssue('notifications');
        },
      });
    return [
      step(this.lifecycle.forgetPushHandoff(context.accountId)),
      step(
        this.remainingAccountIds(context).length === 0
          ? this.lifecycle.unregisterNotifications()
          : this.lifecycle.unregisterNotifications(context.accountId),
      ),
    ];
  }

  private retryAccountRegistry(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
    context: SignOutRetryContext,
  ): Observable<unknown> {
    const keep = defer(() => of(providerRevocationUnresolved(attempt)));
    // The registry, not the running clients: an account saved since may have failed to start.
    const source = this.storage.list().pipe(
      concatMap((records) => {
        const remaining = [
          ...new Set([
            ...this.remainingAccountIds(context),
            ...records
              .map(({ userId }) => userId)
              .filter((id) => id !== context.accountId),
          ]),
        ];
        return remaining.length === 0
          ? keep.pipe(
              concatMap((kept) =>
                kept
                  ? this.storage.clear({ keepNativeTokens: true })
                  : this.storage.clear(),
              ),
            )
          : keep.pipe(
              concatMap((kept) =>
                kept
                  ? this.storage.remove(context.accountId, {
                      keepNativeTokens: true,
                    })
                  : this.storage.remove(context.accountId),
              ),
              concatMap(() => {
                const active = survivingActiveAccount(
                  this.matrix.activeUserId(),
                  remaining,
                );
                return active ? this.storage.setActive(active) : of(void 0);
              }),
            );
      }),
    );
    return attempt.step(source, {
      budgetMs: ACCOUNT_CLEANUP_STEP_BUDGET_MS.registryWrite,
      scope: 'account-registry',
      recovery: 'retry-sign-out',
      onSettled: () => {
        attempt.resolveIssue('account-registry');
        attempt.resolveIssue('secure-storage');
      },
    });
  }

  /** The accounts left at removal, and any signed in since. */
  private remainingAccountIds(context: SignOutRetryContext): string[] {
    const signedIn = this.matrix
      .accountIds()
      .filter((id) => id !== context.accountId);
    return [...new Set([...context.remainingAccountIds, ...signedIn])];
  }

  /** Best effort: a refusal leaves residue the startup sweep clears. */
  private removeNativeTokens(accountId: string): Observable<void> {
    return defer(() => this.storage.removeNativeTokens(accountId)).pipe(
      catchError(() => of(void 0)),
    );
  }

  private retryStep(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
    source: Observable<unknown>,
    scope: AccountCleanupScope,
    budgetMs: number,
  ): Observable<unknown> {
    return attempt.step(source, {
      budgetMs,
      scope,
      recovery: 'retry-sign-out',
      onSettled: () => attempt.resolveIssue(scope),
    });
  }

  private terminal(
    attempt: AccountCleanupAttempt<AccountSignOutOutcome>,
    context: SignOutRetryContext,
  ): AccountSignOutOutcome {
    const issues = attempt.settledIssues();
    const outcome = accountSignOutSettlement(
      this.matrix.activeUserId(),
      {
        accountId: context.accountId,
        remainingAccountIds: this.remainingAccountIds(context),
      },
      issues,
    );
    if (issues.length === 0) {
      this.clear(context.accountId);
      return outcome;
    }
    this.retain(context);
    return outcome;
  }
}
