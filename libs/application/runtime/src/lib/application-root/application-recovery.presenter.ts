import { Injectable, inject } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { TrnAlertService, TrnToastService } from '@trinity/components/overlay';
import {
  ACCOUNT_LIFECYCLE_PORT,
  CLEAR_DATA_CONFIRMATION_WORD,
  classifyClearDataIntent,
} from '@trinity/data-access/accounts';
import {
  RESET_CONFIG_CONFIRMATION_WORD,
  RESET_CONFIG_CONSEQUENCES,
  RESET_CONFIG_MISTYPED_MESSAGE,
  classifyResetConfigIntent,
} from '@trinity/platform-native';
import { EMPTY, filter, map, of, switchMap, type Observable } from 'rxjs';
import { ApplicationRuntimeService } from '../application-runtime.service';
import type {
  ApplicationRecoveryOutcome,
  ApplicationStartupRecovery,
} from '../application-runtime.models';

/** Owns destructive startup-recovery confirmation and result presentation. */
@Injectable({ providedIn: 'root' })
export class ApplicationRecoveryPresenter {
  private readonly runtime = inject(ApplicationRuntimeService);
  private readonly alert = inject(TrnAlertService);
  private readonly toast = inject(TrnToastService);
  private readonly lifecycle = inject(ACCOUNT_LIFECYCLE_PORT);
  private readonly transloco = inject(TranslocoService);

  /** `closeWhen` withdraws the account-removal confirm once the question stops applying. */
  confirmAndRecover(
    recovery: ApplicationStartupRecovery,
    closeWhen?: Observable<unknown>,
  ): Observable<ApplicationRecoveryOutcome> {
    if (recovery === 'reauthenticate') {
      const accountId = this.runtime.accountToRemove();
      const accountLine = accountId
        ? `${this.transloco.translate('accountRemoval.account', { accountId })}\n\n`
        : '';
      // Without an account this is the device's total, and true on an unread count: it can only
      // over-warn.
      return this.lifecycle
        .hasMentionHistory(accountId ?? undefined, true)
        .pipe(
          switchMap((hasHistory) =>
            this.alert.confirm$({
              header: this.transloco.translate(
                'startup.confirm.removeAccountHeader',
              ),
              message: `${accountLine}${this.transloco.translate('accountCleanup.removalConsequences')}${hasHistory ? `\n\n${this.transloco.translate('accountCleanup.mentionHistoryLoss')}` : ''}`,
              confirmText: this.transloco.translate('startup.removeAccount'),
              cancelText: this.transloco.translate('startup.confirm.cancel'),
              variant: 'danger',
              closeWhen,
            }),
          ),
          filter(Boolean),
          switchMap(() =>
            // Only the account the person was asked about.
            this.runtime.accountToRemove() === accountId
              ? this.runtime.recover(recovery)
              : of({
                  kind: 'unavailable',
                  reason: 'transition-in-progress',
                } as const),
          ),
        );
    }
    if (recovery === 'reset-installation') {
      return this.alert
        .prompt$({
          header: this.transloco.translate('startup.confirm.eraseHeader'),
          message: [
            this.transloco.translate('accountCleanup.eraseSignedInUnknown'),
            this.transloco.translate('accountCleanup.eraseConsequences'),
            this.transloco.translate('startup.confirm.typeWordSentence', {
              word: CLEAR_DATA_CONFIRMATION_WORD,
            }),
          ].join('\n\n'),
          placeholder: CLEAR_DATA_CONFIRMATION_WORD,
          inputLabel: this.transloco.translate('startup.confirm.typeWord', {
            word: CLEAR_DATA_CONFIRMATION_WORD,
          }),
          confirmText: this.transloco.translate('startup.confirm.erase'),
          cancelText: this.transloco.translate('startup.confirm.cancel'),
          variant: 'danger',
        })
        .pipe(
          map(classifyClearDataIntent),
          switchMap((intent) => {
            if (intent === 'mistyped') {
              this.toast.show(
                this.transloco.translate('accountCleanup.eraseMistyped', {
                  word: CLEAR_DATA_CONFIRMATION_WORD,
                }),
                {
                  duration: 4000,
                  variant: 'danger',
                },
              );
            }
            return intent === 'confirmed'
              ? this.runtime.recover(recovery)
              : EMPTY;
          }),
        );
    }
    if (recovery === 'reset-preferences') {
      return this.alert
        .prompt$({
          header: this.transloco.translate(
            'startup.confirm.resetSettingsHeader',
          ),
          message: `${RESET_CONFIG_CONSEQUENCES}\n\n${this.transloco.translate(
            'startup.confirm.typeWordSentence',
            { word: RESET_CONFIG_CONFIRMATION_WORD },
          )}`,
          placeholder: RESET_CONFIG_CONFIRMATION_WORD,
          inputLabel: this.transloco.translate('startup.confirm.typeWord', {
            word: RESET_CONFIG_CONFIRMATION_WORD,
          }),
          confirmText: this.transloco.translate(
            'startup.confirm.resetSettings',
          ),
          cancelText: this.transloco.translate('startup.confirm.cancel'),
          variant: 'danger',
        })
        .pipe(
          map(classifyResetConfigIntent),
          switchMap((intent) => {
            if (intent === 'mistyped') {
              this.toast.show(RESET_CONFIG_MISTYPED_MESSAGE, {
                duration: 4000,
                variant: 'danger',
              });
            }
            return intent === 'confirmed'
              ? this.runtime.recover(recovery)
              : EMPTY;
          }),
        );
    }
    return this.runtime.recover(recovery);
  }

  present(outcome: ApplicationRecoveryOutcome): void {
    if (outcome.kind !== 'unavailable') return;
    if (outcome.reason === 'cleanup-in-progress') {
      this.toast.show(this.transloco.translate('startup.cleanup.running'), {
        duration: 6000,
      });
      return;
    }
    if (outcome.reason === 'partial-cleanup') {
      const restartRequired = outcome.cleanup.issues.some(
        ({ recovery }) => recovery === 'restart-application',
      );
      this.toast.show(
        this.transloco.translate(
          restartRequired
            ? 'startup.cleanup.restart'
            : 'startup.cleanup.residue',
        ),
        { duration: 6000, variant: 'warning' },
      );
      return;
    }
    // `not-blocked`: startup went on by itself, and the screen that asked is gone.
    if (outcome.reason === 'not-blocked') return;
    this.toast.show(
      this.transloco.translate(
        outcome.reason === 'transition-in-progress'
          ? 'startup.cleanup.busy'
          : 'startup.cleanup.failed',
      ),
      { duration: 6000, variant: 'danger' },
    );
  }
}
