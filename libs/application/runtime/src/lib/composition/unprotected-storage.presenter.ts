import { Injectable, inject } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { toObservable } from '@angular/core/rxjs-interop';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import { TrnAlertService } from '@trinity/components/overlay';
import {
  AccountRuntimeService,
  type UnprotectedStorageConsentPort,
} from '@trinity/data-access/accounts';
import { SecureStorageService } from '@trinity/platform-native';
import {
  EMPTY,
  catchError,
  defer,
  filter,
  ignoreElements,
  switchMap,
  take,
  type Observable,
} from 'rxjs';
import { AppLockDialogGate } from './app-lock-dialog.gate';

/** The consent a sign-in asks for before storing secrets without a keychain. */
@Injectable({ providedIn: 'root' })
export class UnprotectedStorageConsentPresenter implements UnprotectedStorageConsentPort {
  private readonly transloco = inject(TranslocoService);
  private readonly alert = inject(TrnAlertService);
  private readonly dialogGate = inject(AppLockDialogGate);

  confirm(): Observable<boolean> {
    return this.dialogGate.whenClear().pipe(
      switchMap(() =>
        this.alert.confirm$({
          header: this.transloco.translate('unprotectedStorage.consentHeader'),
          message: this.transloco.translate(
            'unprotectedStorage.consentMessage',
          ),
          confirmText: this.transloco.translate(
            'unprotectedStorage.consentConfirm',
          ),
          variant: 'danger',
        }),
      ),
    );
  }
}

/**
 * A one-time notice for accounts stored without a keychain before sign-in asked. Apart from
 * the consent: Account Runtime's adapter needs that one, and this one reads Account Runtime.
 */
@Injectable({ providedIn: 'root' })
export class UnprotectedStorageNotice {
  private readonly transloco = inject(TranslocoService);
  private readonly alert = inject(TrnAlertService);
  private readonly dialogGate = inject(AppLockDialogGate);
  private readonly secure = inject(SecureStorageService);
  private readonly surfaces = inject(WorkspaceApplicationSurfaceService);
  private readonly signedIn = toObservable(
    inject(AccountRuntimeService).hasActiveAccount,
  );

  /** Completes without emitting; marks the notice shown before showing it. */
  runPendingNotice(): Observable<never> {
    return this.signedIn.pipe(
      filter(Boolean),
      take(1),
      switchMap(() =>
        defer(async () =>
          (await this.secure.storesUnprotectedSecrets()) &&
          (await this.secure.unprotectedStorageAcknowledged()) === null
            ? this.secure
                .acknowledgeUnprotectedStorage('notified')
                .then(() => true)
            : false,
        ),
      ),
      switchMap((show) => (show ? this.dialogGate.whenClear() : EMPTY)),
      switchMap(() =>
        this.alert.confirm$({
          header: this.transloco.translate('unprotectedStorage.noticeHeader'),
          message: this.transloco.translate('unprotectedStorage.noticeMessage'),
          confirmText: this.transloco.translate(
            'unprotectedStorage.noticeConfirm',
          ),
          cancelText: this.transloco.translate(
            'unprotectedStorage.noticeClose',
          ),
        }),
      ),
      filter(Boolean),
      switchMap(() =>
        this.surfaces.open({
          surface: { kind: 'settings', section: 'security' },
        }),
      ),
      // A notice that cannot be shown must not end the session it runs in.
      catchError(() => EMPTY),
      ignoreElements(),
    );
  }
}
