import { Injectable, effect, inject, untracked } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { Router } from '@angular/router';
import {
  EMPTY,
  Observable,
  ReplaySubject,
  defaultIfEmpty,
  defer,
  finalize,
  map,
  of,
  switchMap,
  take,
  tap,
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
  type AccountLifecycleState,
  type AccountSignOutOutcome,
} from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import type {
  AccountRemovalLauncher,
  AccountRemovalOutcome,
} from '@trinity/platform-native';

export type PartialRemoval = Extract<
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
  private checking = false;
  /** The account whose removal outlasted its bound, until that removal settles. */
  private stillRunning: string | null = null;
  /** The outcome whose leftovers were reported last: every press that joined a removal gets it. */
  private reported: PartialRemoval | null = null;

  constructor() {
    // Nobody observes a removal past its bound, so what it leaves over is reported from here.
    effect(() => {
      if (this.accounts.lifecycleBusy()) return;
      const state = this.accounts.lifecycle();
      untracked(() => this.reportLateLeftovers(state));
    });
  }

  remove(accountId: string): Observable<AccountRemovalOutcome> {
    // True on an unread count: the removal deletes whatever is there.
    return this.checkOnce(() =>
      this.lifecycle.hasMentionHistory(accountId, true),
    ).pipe(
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

  /** Each question opens only after a check, so a press during one must not start a second flow. */
  private checkOnce<T>(check: () => Observable<T>): Observable<T> {
    return defer(() => {
      if (this.checking) {
        return EMPTY;
      }
      this.checking = true;
      let held = true;
      const release = (): void => {
        if (held) this.checking = held = false;
      };
      return check().pipe(
        take(1),
        // Before the answer moves on: the next check may start while it is delivered.
        tap(release),
        finalize(release),
      );
    });
  }

  /**
   * Removing an account deletes its room keys from this device. When key backup is known
   * to be incomplete, or a live account's status cannot be read in time, offer the existing
   * key export first ('alternative'). An account that is not live cannot export: only warn.
   */
  private confirmRoomKeysLoss(accountId: string): Observable<TrnAlertChoice> {
    return this.checkOnce(() => this.matrix.roomKeysBackedUp(accountId)).pipe(
      switchMap((backedUp): Observable<TrnAlertChoice> => {
        if (backedUp) {
          return of('confirm');
        }
        const header = this.transloco.translate(
          backedUp === false
            ? 'accountCleanup.roomKeysNotBackedUp'
            : 'accountCleanup.roomKeysMayNotBeBackedUp',
        );
        const message = `${this.accountLine(accountId)}\n\n${this.transloco.translate(
          backedUp === false
            ? 'accountCleanup.roomKeysAtRisk'
            : 'accountCleanup.roomKeysMayBeLost',
        )}`;
        if (
          backedUp === null &&
          !this.matrix.accountIds().includes(accountId)
        ) {
          return this.alert
            .confirm$({
              header,
              message,
              confirmText: this.transloco.translate(
                'accountRemoval.removeAnyway',
              ),
              variant: 'danger',
            })
            .pipe(map((confirmed) => (confirmed ? 'confirm' : 'cancel')));
        }
        return this.alert.choose$({
          header,
          message,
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
        if (outcome.kind === 'partial-cleanup') this.reportOnce(outcome);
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

  /** Report one settled removal once, whoever observed it. */
  private reportOnce(outcome: PartialRemoval): void {
    if (this.reported === outcome) return;
    this.reported = outcome;
    this.reportLeftovers(outcome);
  }

  private reportLeftovers(outcome: PartialRemoval): void {
    const { accountId, issues } = outcome;
    if (issues.some(isUnfinishedSignOut)) {
      this.offerRetry(
        this.transloco.translate('accountRemoval.stillSignedIn', { accountId }),
        outcome,
      );
    } else if (
      issues.every(({ recovery }) => recovery === 'restart-application')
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
  offerRetry(message: string, leftovers: PartialRemoval): void {
    let pressed = false;
    this.toast.show(message, {
      duration: 0,
      variant: 'danger',
      action: {
        label: this.transloco.translate('accountRemoval.retry'),
        onClick: () => {
          // The button still takes a second press while the message animates out.
          if (pressed) return;
          pressed = true;
          this.retry(message, leftovers);
        },
      },
    });
  }

  private retry(message: string, leftovers: PartialRemoval): void {
    this.accounts.retrySignOut(leftovers.accountId).subscribe((outcome) => {
      switch (outcome.kind) {
        case 'ready':
          this.toast.show(this.transloco.translate('accountRemoval.complete'), {
            variant: 'success',
          });
          return;
        case 'partial-cleanup':
          this.reportOnce(outcome);
          return;
        case 'uncertain-cleanup':
          this.reportStillRunning(outcome.accountId);
          return;
        case 'failed':
          if (outcome.failure === 'account-unavailable') {
            this.reportEarlierSession(leftovers);
          } else {
            this.offerRetry(message, leftovers);
          }
          return;
        case 'transition-in-progress':
          this.offerRetry(message, leftovers);
      }
    });
  }

  /**
   * Signing in again makes a new device and drops what could sign the earlier one out, so that
   * is left to the person.
   */
  private reportEarlierSession({ accountId, issues }: PartialRemoval): void {
    if (!issues.some(isUnfinishedSignOut)) return;
    this.toast.show(
      this.transloco.translate('accountRemoval.earlierSession', { accountId }),
      { duration: 0, variant: 'warning' },
    );
  }

  /** Say so now, and report what the cleanup leaves over once it settles. */
  reportStillRunning(
    accountId: string,
    message = this.transloco.translate('accountRemoval.stillRunning'),
  ): void {
    this.stillRunning = accountId;
    this.showError(message);
  }

  private reportLateLeftovers(state: AccountLifecycleState): void {
    const accountId = this.stillRunning;
    this.stillRunning = null;
    if (
      accountId !== null &&
      state.phase === 'settled' &&
      state.outcome.kind === 'partial-cleanup' &&
      'accountId' in state.outcome &&
      state.outcome.accountId === accountId
    ) {
      this.reportOnce(state.outcome);
    }
  }

  private accountLine(accountId: string): string {
    return this.transloco.translate('accountRemoval.account', { accountId });
  }

  private showError(message: string): void {
    this.toast.show(message, { duration: 4000, variant: 'danger' });
  }
}
