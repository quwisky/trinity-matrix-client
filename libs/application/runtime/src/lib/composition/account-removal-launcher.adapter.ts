import { Injectable, Injector, computed, inject } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';
import { Router } from '@angular/router';
import {
  EMPTY,
  Observable,
  ReplaySubject,
  defaultIfEmpty,
  defer,
  filter,
  finalize,
  map,
  of,
  switchMap,
  take,
} from 'rxjs';
import {
  TrnAlertService,
  TrnToastService,
  type TrnAlertChoice,
} from '@trinity/components/overlay';
import {
  ACCOUNT_LIFECYCLE_PORT,
  AccountRuntimeService,
  type AccountCleanupIssue,
  type AccountSignOutOutcome,
} from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import type {
  AccountRemovalLauncher,
  AccountRemovalOutcome,
} from '@trinity/platform-native';

type PartialRemoval = Extract<
  AccountSignOutOutcome,
  { readonly kind: 'partial-cleanup' }
>;

const KEPT: AccountRemovalOutcome = Object.freeze({ kind: 'kept' });
const EXPORT_KEYS: AccountRemovalOutcome = Object.freeze({
  kind: 'export-keys',
});
const STILL_RUNNING: AccountRemovalOutcome = Object.freeze({
  kind: 'still-running',
});
const FAILED: AccountRemovalOutcome = Object.freeze({ kind: 'failed' });

/** The homeserver or identity provider was not told, so the device may still be signed in there. */
function isUnfinishedSignOut({
  scope,
  recovery,
}: AccountCleanupIssue): boolean {
  return (
    recovery === 'retry-sign-out' &&
    (scope === 'matrix-session' || scope === 'provider-session')
  );
}

/**
 * `ACCOUNT_REMOVAL_LAUNCHER`: the one "Remove account from this device" flow, for the
 * account menu and the new-device check. Callers open Security settings for "Export keys"
 * and say when nothing could be removed, each in its own way.
 *
 * Once the sign-out has started, its messages and the move to sign-in belong to this flow,
 * not to the caller: the sign-out can end the surface that asked (the new-device check
 * leaves as soon as its account is gone), and unsubscribing it must not drop them.
 */
@Injectable({ providedIn: 'root' })
export class AccountRemovalLauncherAdapter implements AccountRemovalLauncher {
  private readonly transloco = inject(TranslocoService);
  private readonly accounts = inject(AccountRuntimeService);
  private readonly lifecycle = inject(ACCOUNT_LIFECYCLE_PORT);
  private readonly matrix = inject(MatrixClientService);
  private readonly alert = inject(TrnAlertService);
  private readonly toast = inject(TrnToastService);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private reading = false;

  remove(accountId: string): Observable<AccountRemovalOutcome> {
    return this.readHistoryOnce(accountId).pipe(
      switchMap((hasHistory) =>
        this.alert.confirm$({
          header: this.transloco.translate('accountRemoval.header'),
          message: `${this.accountLine(accountId)}\n\n${this.transloco.translate('accountCleanup.removalConsequences')}${hasHistory ? `\n\n${this.transloco.translate('accountCleanup.mentionHistoryLoss')}` : ''}`,
          confirmText: this.transloco.translate('accountRemoval.confirm'),
          variant: 'danger',
        }),
      ),
      switchMap((confirmed) =>
        confirmed
          ? this.confirmRoomKeysLoss(accountId)
          : of<TrnAlertChoice>('cancel'),
      ),
      switchMap((choice): Observable<AccountRemovalOutcome> => {
        switch (choice) {
          case 'confirm':
            return this.signOut(accountId);
          case 'alternative':
            return of(EXPORT_KEYS);
          case 'cancel':
            return of(KEPT);
          default: {
            const unhandled: never = choice;
            void unhandled;
            return of(KEPT);
          }
        }
      }),
      defaultIfEmpty(KEPT),
    );
  }

  /** The question opens only after this read, so without the guard a second press could beat it. */
  private readHistoryOnce(accountId: string): Observable<boolean> {
    return defer(() => {
      if (this.reading) {
        return EMPTY;
      }
      this.reading = true;
      // True on an unread count: the removal deletes whatever is there.
      return this.lifecycle.hasMentionHistory(accountId, true).pipe(
        take(1),
        finalize(() => (this.reading = false)),
      );
    });
  }

  /**
   * Removing an account deletes its room keys from this device. When key backup is known
   * to be incomplete, offer the existing key export first ('alternative'); when the status
   * cannot be read, nothing can export either, so only warn.
   */
  private confirmRoomKeysLoss(accountId: string): Observable<TrnAlertChoice> {
    return this.matrix.roomKeysBackedUp(accountId).pipe(
      switchMap((backedUp): Observable<TrnAlertChoice> => {
        if (backedUp) {
          return of('confirm');
        }
        const header = this.transloco.translate(
          backedUp === false
            ? 'accountCleanup.roomKeysNotBackedUp'
            : 'accountCleanup.roomKeysMayNotBeBackedUp',
        );
        if (backedUp === null) {
          return this.alert
            .confirm$({
              header,
              message: `${this.accountLine(accountId)}\n\n${this.transloco.translate('accountCleanup.roomKeysMayBeLost')}`,
              confirmText: this.transloco.translate(
                'accountRemoval.removeAnyway',
              ),
              variant: 'danger',
            })
            .pipe(map((confirmed) => (confirmed ? 'confirm' : 'cancel')));
        }
        return this.alert.choose$({
          header,
          message: `${this.accountLine(accountId)}\n\n${this.transloco.translate('accountCleanup.roomKeysAtRisk')}`,
          alternativeText: this.transloco.translate(
            'accountRemoval.exportKeys',
          ),
          confirmText: this.transloco.translate('accountRemoval.removeAnyway'),
          variant: 'danger',
        });
      }),
    );
  }

  private signOut(accountId: string): Observable<AccountRemovalOutcome> {
    // Finite: Accounts bounds how long a sign-out is observed.
    const outcome = new ReplaySubject<AccountRemovalOutcome>(1);
    this.accounts
      .signOutAccount(accountId)
      .pipe(map((settled) => this.settle(settled)))
      .subscribe(outcome);
    return outcome.asObservable();
  }

  private settle(outcome: AccountSignOutOutcome): AccountRemovalOutcome {
    switch (outcome.kind) {
      case 'ready':
      case 'partial-cleanup':
        if (outcome.kind === 'partial-cleanup') this.reportLeftovers(outcome);
        if (outcome.remainingAccountIds.length === 0) {
          void this.router.navigateByUrl('/login', { replaceUrl: true });
        }
        return {
          kind: 'removed',
          remainingAccountIds: outcome.remainingAccountIds,
        };
      case 'uncertain-cleanup':
        this.reportStillRunning(outcome.accountId);
        return STILL_RUNNING;
      case 'failed':
      case 'transition-in-progress':
        return FAILED;
      default: {
        const unhandled: never = outcome;
        void unhandled;
        return FAILED;
      }
    }
  }

  private reportLeftovers(outcome: PartialRemoval): void {
    const { accountId, issues } = outcome;
    if (issues.some(isUnfinishedSignOut)) {
      this.offerRetry(
        this.transloco.translate('accountRemoval.stillSignedIn', { accountId }),
        outcome,
      );
    } else if (
      issues.some(({ recovery }) => recovery === 'restart-application')
    ) {
      this.showError(
        this.transloco.translate('accountRemoval.incompleteRestart'),
      );
    } else {
      this.offerRetry(
        this.transloco.translate('accountRemoval.incompleteRetry'),
        outcome,
      );
    }
  }

  /** The account is no longer listed, so this message is the only place to retry from. */
  private offerRetry(message: string, leftovers: PartialRemoval): void {
    this.toast.show(message, {
      duration: 0,
      variant: 'danger',
      action: {
        label: this.transloco.translate('accountRemoval.retry'),
        onClick: () => this.retry(leftovers),
      },
    });
  }

  private retry(leftovers: PartialRemoval): void {
    this.accounts.retrySignOut(leftovers.accountId).subscribe((outcome) => {
      switch (outcome.kind) {
        case 'ready':
          this.toast.show(this.transloco.translate('accountRemoval.complete'), {
            variant: 'success',
          });
          return;
        case 'partial-cleanup':
          this.reportLeftovers(outcome);
          return;
        case 'uncertain-cleanup':
          this.reportStillRunning(outcome.accountId);
          return;
        case 'failed':
          // Signed in again since: nothing of that removal is left to finish.
          if (outcome.failure === 'account-unavailable') return;
          this.reportLeftovers(leftovers);
          return;
        case 'transition-in-progress':
          this.reportLeftovers(leftovers);
      }
    });
  }

  /** Nobody observes a removal past its bound, so what it leaves over is reported here. */
  private reportStillRunning(accountId: string): void {
    this.showError(this.transloco.translate('accountRemoval.stillRunning'));
    toObservable(
      computed(() =>
        this.accounts.lifecycleBusy() ? null : this.accounts.lifecycle(),
      ),
      { injector: this.injector },
    )
      .pipe(
        filter((state) => state !== null),
        take(1),
      )
      .subscribe((state) => {
        if (
          state.phase === 'settled' &&
          state.outcome.kind === 'partial-cleanup' &&
          'accountId' in state.outcome &&
          state.outcome.accountId === accountId
        ) {
          this.reportLeftovers(state.outcome);
        }
      });
  }

  private accountLine(accountId: string): string {
    return this.transloco.translate('accountRemoval.account', { accountId });
  }

  private showError(message: string): void {
    this.toast.show(message, { duration: 4000, variant: 'danger' });
  }
}
