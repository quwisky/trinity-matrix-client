import {
  DestroyRef,
  Injectable,
  inject,
  type WritableSignal,
} from '@angular/core';
import { TrnToastService } from '@trinity/components/overlay';
import { AuthService } from '@trinity/data-access/auth';
import { errorText } from '@trinity/util/matrix';
import { runWithBusy } from '@trinity/util/ui';
import { defer, finalize, tap, type Observable } from 'rxjs';
import { settingsTranslator } from '../../shared/settings-translator';
import { ShownAccount } from '../../shared/shown-account';

/** Runs the change for as long as the page lives, also when its sheet is gone. */
@Injectable()
export class PasswordChange {
  private readonly auth = inject(AuthService);
  private readonly account = inject(ShownAccount);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();

  /**
   * Emits once when changed. A refusal goes to `state.error`, or to a toast after an account
   * change. Don't tie the subscription to the sheet: the answer is reported without it too.
   */
  run(
    currentPassword: string,
    newPassword: string,
    state: {
      busy: WritableSignal<boolean>;
      error: WritableSignal<string | null>;
    },
  ): Observable<void> {
    return defer(() => {
      const accountId = this.account.id() ?? '';
      // The sheet closes on a switch, so coming back to the account doesn't bring it back.
      let hasSwitched = false;
      const switches = this.account
        .switchedFrom(accountId)
        .subscribe(() => (hasSwitched = true));
      return runWithBusy(
        this.auth.changePassword(currentPassword, newPassword),
        {
          ...state,
          destroyRef: this.destroyRef,
          formatError: (error) => errorText(error, this.translate()),
          presentError: () => {
            // `switchedFrom` emits a render after the switch; `id` covers the time before.
            if (hasSwitched || this.account.id() !== accountId) {
              this.sayNotChanged(accountId, state.error());
              state.error.set(null);
            }
          },
        },
      ).pipe(
        tap(() => this.sayChanged(accountId)),
        finalize(() => switches.unsubscribe()),
      );
    });
  }

  private sayChanged(account: string): void {
    this.toast.show(
      this.translate()('settings.account.password.changed', { account }),
      { duration: 3000, variant: 'success' },
    );
  }

  private sayNotChanged(account: string, error: string | null): void {
    this.toast.show(
      this.translate()('settings.account.password.notChanged', {
        account,
        error,
      }),
      { duration: 4000, variant: 'danger' },
    );
  }
}
