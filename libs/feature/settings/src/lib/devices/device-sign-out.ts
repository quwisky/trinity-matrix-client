import { inject, Injectable } from '@angular/core';
import {
  confirmInBrowser$,
  TrnAlertService,
} from '@trinity/components/overlay';
import {
  TrustDevicesService,
  TrustOperationError,
  type TrustBrowserConfirmation,
} from '@trinity/data-access/trust';
import { ExternalBrowserService } from '@trinity/platform-native';
import {
  catchError,
  filter,
  firstValueFrom,
  map,
  switchMap,
  throwError,
  type Observable,
} from 'rxjs';
import { serverNameOf } from '../account/delete-account/delete-account.copy';
import { settingsTranslator } from '../shared/settings-translator';

/** Signs another device out, asking for whatever its server wants as confirmation. */
@Injectable()
export class DeviceSignOut {
  private readonly devices = inject(TrustDevicesService);
  private readonly alert = inject(TrnAlertService);
  private readonly browser = inject(ExternalBrowserService);
  private readonly translate = settingsTranslator();

  /** `closeWhen` withdraws any question still open; it must emit once `accountId` leaves the screen. */
  signOut(
    accountId: string,
    deviceId: string,
    closeWhen: Observable<unknown>,
  ): Observable<void> {
    return this.devices
      .delete(
        accountId,
        deviceId,
        () => this.promptPassword(accountId, closeWhen),
        (step) => this.confirmInBrowser(accountId, step, closeWhen),
      )
      .pipe(
        catchError((error: unknown) =>
          error instanceof TrustOperationError &&
          error.recovery === 'open-provider'
            ? this.signOutAtProvider(accountId, deviceId, error, closeWhen)
            : throwError(() => error),
        ),
      );
  }

  /** Ask for the password of `accountId` during a delete UIA (null = cancelled). */
  private promptPassword(
    accountId: string,
    closeWhen: Observable<unknown>,
  ): Promise<string | null> {
    // Matrix UIA owns this callback and requires a Promise. Keep the conversion at that
    // boundary while the Settings-facing command stays a cold finite Observable.
    return firstValueFrom(
      this.alert.prompt$({
        header: this.translate()('settings.devices.passwordTitle'),
        message: this.translate()('settings.devices.passwordBody', {
          accountId,
        }),
        placeholder: this.translate()('settings.devices.password'),
        confirmText: this.translate()('settings.devices.confirm'),
        cancelText: this.translate()('settings.devices.cancel'),
        inputType: 'password',
        closeWhen,
      }),
    );
  }

  /**
   * Confirm a sign-out on the server's page, for an account without a password: opens it, then
   * waits for the person to say they are done there.
   */
  private confirmInBrowser(
    accountId: string,
    { url, pending }: Parameters<TrustBrowserConfirmation>[0],
    closeWhen: Observable<unknown>,
  ): Promise<boolean> {
    const text = this.translate();
    const server = serverNameOf(accountId);
    return firstValueFrom(
      confirmInBrowser$(
        this.alert,
        {
          header: text('settings.account.reauth.browserTitle'),
          body: text('settings.account.reauth.browserBody', { server }),
          openPage: text('settings.account.reauth.openPage'),
          openFailed: text('settings.account.reauth.openFailed'),
          done: text('settings.devices.browserDone'),
          pending: text('settings.account.reauth.browserPending', { server }),
          confirmText: text('settings.devices.signOut'),
          cancelText: text('settings.devices.cancel'),
        },
        {
          pending,
          open: () => this.browser.open(url),
          closeWhen,
        },
      ),
    );
  }

  /** The account's provider manages its devices: offer its page, or say so when it has none. */
  private signOutAtProvider(
    accountId: string,
    deviceId: string,
    refused: TrustOperationError,
    closeWhen: Observable<unknown>,
  ): Observable<void> {
    return this.devices.providerPage(accountId, deviceId).pipe(
      switchMap((url) => {
        if (!url) return throwError(() => refused);
        return this.alert
          .confirm$({
            header: this.translate()('settings.devices.signOutTitle'),
            message: this.translate()('settings.devices.providerBody'),
            confirmText: this.translate()('settings.devices.openProvider'),
            cancelText: this.translate()('settings.devices.cancel'),
            closeWhen,
          })
          .pipe(
            filter(Boolean),
            switchMap(() => this.browser.open(url)),
            map((opened) => {
              if (!opened) throw refused;
            }),
          );
      }),
    );
  }
}
