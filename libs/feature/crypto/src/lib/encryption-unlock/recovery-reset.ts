import type { CryptoText } from '../crypto-text';
import type { TrnAlertService } from '@trinity/components/overlay';
import {
  TrustOperationError,
  type AccountPasswordPrompt,
} from '@trinity/data-access/trust';
import { firstValueFrom, map, type Observable } from 'rxjs';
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
 * Password prompt for the reset's UIA stages. It names the Account being reset, because it
 * can still be open after another Account came on screen. `switchedAccount` closes it as
 * cancelled only while the reset has changed nothing; later a cancel would abandon the
 * reset part-way, so the prompt stays open.
 */
export function resetPasswordPrompt(
  alert: TrnAlertService,
  text: CryptoText,
  switchedAccount: Observable<unknown>,
): AccountPasswordPrompt {
  return (accountId, closeOnSwitch) =>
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
        ...(closeOnSwitch ? { closeWhen: switchedAccount } : {}),
      }),
    );
}

/** What to tell the user about a reset that did not happen. */
export interface ResetFailure {
  readonly message: string;
  /** The provider's own reset page, when it advertises one — else null. */
  readonly providerUrl: string | null;
}

/**
 * Triage a failed reset into something to show, or null when there is nothing to say.
 *
 * Trust classifies provider-owned recovery at its boundary; this helper consumes only
 * that recovery meaning and an already-resolved provider link. A rejected provider-link
 * read (a locked keychain, say) is swallowed so the user still gets a message.
 */
export async function describeResetFailure(
  err: unknown,
  text: CryptoText,
  readProviderUrl: () => Promise<string | null>,
): Promise<ResetFailure | null> {
  if (err instanceof TrustOperationError && err.kind === 'cancelled') {
    return null; // cancelled before anything was touched
  }
  if (
    !(err instanceof TrustOperationError) ||
    err.recovery !== 'open-provider'
  ) {
    return {
      message: errorText(err, text),
      providerUrl: null,
    };
  }
  const url = await readProviderUrl().catch(() => null);
  if (!url) {
    return {
      message: text('crypto.reset.providerOnly'),
      providerUrl: null,
    };
  }
  return {
    message: text('crypto.reset.providerPage'),
    providerUrl: url,
  };
}
