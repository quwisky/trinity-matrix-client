import { Injectable, effect, inject } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { TrnToastService } from '@trinity/components/overlay';
import {
  TrustVerificationRequestsService,
  type WaitingVerification,
} from '@trinity/data-access/trust';
import { AppLockDialogGate } from '../composition/app-lock-dialog.gate';
import { catchError, map, of } from 'rxjs';

/**
 * The notice that an account which is not on screen is being asked to verify. Switching to
 * it presents the request, since only the account on screen can answer one.
 */
@Injectable({ providedIn: 'root' })
export class WaitingVerificationPresenter {
  private readonly requests = inject(TrustVerificationRequestsService);
  private readonly workspace = inject(WorkspaceNavigationService);
  private readonly toast = inject(TrnToastService);
  private readonly transloco = inject(TranslocoService);
  private readonly gate = inject(AppLockDialogGate);

  readonly waiting = this.requests.waiting;

  constructor() {
    effect(() => {
      const waiting = this.waiting();
      if (waiting && this.gate.clear()) {
        this.toast.announceWhileAppHidden(
          this.transloco.translate(messageKey(waiting), { ...waiting }),
          'polite',
        );
      }
    });
  }

  readonly messageKey = messageKey;

  switchAccount(accountId: string): void {
    this.workspace
      .navigate({ kind: 'account', accountId })
      .pipe(
        map((outcome) => outcome.kind === 'ready'),
        catchError(() => of(false)),
      )
      .subscribe((switched) => {
        if (!switched) {
          this.toast.show(
            this.transloco.translate('verificationWaiting.switchFailed'),
            { duration: 4000, variant: 'danger' },
          );
        }
      });
  }

  dismiss(shown: WaitingVerification): void {
    this.requests.dismiss(shown);
  }
}

function messageKey({ otherUserId }: WaitingVerification) {
  return otherUserId === null
    ? 'verificationWaiting.fromDevice'
    : 'verificationWaiting.fromPerson';
}
