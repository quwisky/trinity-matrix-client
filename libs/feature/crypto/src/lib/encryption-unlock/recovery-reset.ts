import type { CryptoText } from '../crypto-text';
import type { TrnAlertService } from '@trinity/components/overlay';
import {
  TrustOperationError,
  type AccountPasswordPrompt,
  type TrustBrowserConfirmation,
} from '@trinity/data-access/trust';
import type { ExternalBrowserService } from '@trinity/platform-native';
import {
  firstValueFrom,
  map,
  of,
  switchMap,
  takeUntil,
  type Observable,
} from 'rxjs';
import { errorText } from '@trinity/util/matrix';

/** The word the user has to type before an irreversible reset will run. */
export const RESET_CONFIRMATION_WORD = 'RESET';

// The word stays untranslated: the gate compares what is typed against it.
const word = { word: RESET_CONFIRMATION_WORD };

/** What the type-to-confirm gate decided. Cancelling and mistyping are both "no". */
export type ResetIntent = 'confirmed' | 'cancelled' | 'mistyped';

/**
 * Ask for the confirmation word before anything is destroyed. It is the only thing
 * between a user and an irreversible, account-wide deletion, so it names the Account and
 * states the cost first. `closeWhen` withdraws it as cancelled once the question stops
 * applying.
 */
export function confirmResetIntent(
  alert: TrnAlertService,
  text: CryptoText,
  accountId: string,
  closeWhen?: Observable<unknown>,
): Observable<ResetIntent> {
  return alert
    .prompt$({
      header: text('crypto.reset.header'),
      // Cost first: what is destroyed, what is disrupted, what they get back.
      message: [
        text('crypto.reset.account', { accountId }),
        text('crypto.reset.consequences'),
        text('crypto.reset.typeToConfirm', word),
      ].join('\n\n'),
      placeholder: RESET_CONFIRMATION_WORD,
      inputLabel: text('crypto.reset.inputLabel', word),
      confirmText: text('crypto.reset.confirm'),
      cancelText: text('crypto.reset.cancel'),
      variant: 'danger',
      closeWhen,
    })
    .pipe(
      map((typed) => {
        if (typed === null) {
          return 'cancelled';
        }
        return typed.trim().toUpperCase() === RESET_CONFIRMATION_WORD
          ? 'confirmed'
          : 'mistyped';
      }),
    );
}

/**
 * Password prompt for the reset's UIA stages. It names the Account being reset, and
 * `switchedAccount` closes it as cancelled: the reset has changed nothing while it is open.
 */
export function resetPasswordPrompt(
  alert: TrnAlertService,
  text: CryptoText,
  switchedAccount: Observable<unknown>,
): AccountPasswordPrompt {
  return (accountId) =>
    firstValueFrom(
      alert.prompt$({
        header: text('crypto.reset.password.header'),
        message: text('crypto.reset.password.message', {
          accountId,
        }),
        placeholder: text('crypto.reset.password.placeholder'),
        confirmText: text('crypto.reset.password.confirm'),
        cancelText: text('crypto.reset.cancel'),
        inputType: 'password',
        closeWhen: switchedAccount,
      }),
    );
}

/**
 * The reset's confirmation for an Account without a password: opens the page in the browser,
 * then waits for the person to say they are done there. `switchedAccount` cancels it.
 */
export function resetBrowserConfirmation(
  alert: TrnAlertService,
  browser: ExternalBrowserService,
  text: CryptoText,
  accountId: string,
  switchedAccount: Observable<unknown>,
): TrustBrowserConfirmation {
  const ask = (message: string, confirmText: string) =>
    alert.confirm$({
      header: text('crypto.reset.browser.header'),
      message,
      confirmText,
      cancelText: text('crypto.reset.cancel'),
      closeWhen: switchedAccount,
    });
  return ({ url, pending }) => {
    const opened = pending
      ? of(true)
      : ask(
          text('crypto.reset.browser.message', { accountId }),
          text('crypto.reset.browser.open'),
        ).pipe(switchMap((yes) => (yes ? browser.open(url) : of(false))));
    return firstValueFrom(
      opened.pipe(
        switchMap((yes) =>
          yes
            ? ask(
                text(
                  pending
                    ? 'crypto.reset.browser.pending'
                    : 'crypto.reset.browser.done',
                ),
                text('crypto.reset.confirm'),
              )
            : of(false),
        ),
        takeUntil(switchedAccount),
      ),
      { defaultValue: false },
    );
  };
}

/** What to tell the person about a reset that did not happen; null when they cancelled it. */
export function describeResetFailure(
  err: unknown,
  text: CryptoText,
): string | null {
  if (err instanceof TrustOperationError) {
    if (err.kind === 'cancelled') return null;
    if (err.recovery === 'open-provider') {
      return text('crypto.reset.providerOnly');
    }
  }
  return errorText(err, text);
}
