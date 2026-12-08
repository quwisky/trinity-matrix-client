import {
  CLEAR_DATA_CONFIRMATION_WORD,
  classifyClearDataIntent,
  type ClearDataIntent,
  type InstallationResetOutcome,
} from '@trinity/data-access/accounts';
import type { TranslocoService } from '@jsverse/transloco';
import type { TrnAlertService } from '@trinity/components/overlay';
import { map, type Observable } from 'rxjs';
import type { AuthMessage } from '../auth-message';

export { CLEAR_DATA_CONFIRMATION_WORD } from '@trinity/data-access/accounts';

/** Logged with value-free scope identifiers when cleanup settles with residue. */
export const CLEAR_DATA_RESIDUE_WARNING =
  'Trinity: some local data could not be cleared:';

// The word stays untranslated: the gate compares what is typed against it.
const word = { word: CLEAR_DATA_CONFIRMATION_WORD };

/** Describe signed-in Accounts without claiming remote sessions will be removed. */
export function signedInWarning(
  transloco: TranslocoService,
  userIds: readonly string[] | null,
): string {
  if (userIds === null) {
    return transloco.translate('auth.erase.signedInUnknown');
  }
  if (userIds.length === 0) return '';
  return transloco.translate('auth.erase.signedIn', {
    count: userIds.length,
    userIds: userIds.join(', '),
  });
}

/** The complete installation-reset confirmation body, from permanent loss to what survives. */
export function clearDataMessage(
  transloco: TranslocoService,
  userIds: readonly string[] | null,
): string {
  const warning = signedInWarning(transloco, userIds);
  return [
    ...(warning ? [warning] : []),
    transloco.translate('auth.erase.consequences'),
    transloco.translate('auth.erase.typeToConfirm', word),
  ].join('\n\n');
}

export function clearDataMistypedMessage(): AuthMessage {
  return { key: 'auth.erase.mistyped', params: word };
}

/** Ask for typed confirmation immediately before the reset command is dispatched. */
export function confirmClearDataIntent(
  alert: TrnAlertService,
  transloco: TranslocoService,
  signedInUserIds: readonly string[] | null,
): Observable<ClearDataIntent> {
  return alert
    .prompt$({
      header: transloco.translate('auth.erase.header'),
      message: clearDataMessage(transloco, signedInUserIds),
      placeholder: CLEAR_DATA_CONFIRMATION_WORD,
      inputLabel: transloco.translate('auth.erase.inputLabel', word),
      confirmText: transloco.translate('auth.erase.confirm'),
      cancelText: transloco.translate('auth.erase.cancel'),
      variant: 'danger',
    })
    .pipe(map(classifyClearDataIntent));
}

/**
 * The message for an installation reset that did not finish, or `null` when it did and
 * the app should restart. Wording is specific to the erase flow on purpose: account
 * removal in the rooms shell reports a different operation in its own terms.
 */
export function installationResetFailureMessage(
  outcome: InstallationResetOutcome,
): AuthMessage | null {
  switch (outcome.kind) {
    case 'ready':
      return null;
    case 'transition-in-progress':
      return { key: 'auth.erase.transitionInProgress' };
    case 'uncertain-cleanup':
      return { key: 'auth.erase.uncertainCleanup' };
    case 'partial-cleanup':
      return {
        key: outcome.issues.some(
          ({ recovery }) => recovery === 'restart-application',
        )
          ? 'auth.erase.restartNeeded'
          : 'auth.erase.retryRemaining',
      };
  }
}
