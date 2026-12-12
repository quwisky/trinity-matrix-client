import type { CryptoText } from '../crypto-text';
import type { TrnAlertService } from '@trinity/components/overlay';
import { catchError, of, type Observable } from 'rxjs';

/**
 * Why leaving right now would cost something: `unsaved-key` is the shown-once recovery key
 * rendered through {@link RecoveryKeySaveComponent}; the `*-in-flight` variants are the
 * operations that mint one and cannot be cancelled. Named per action because "we are
 * resetting your encryption" is wrong for a first-time setup.
 */
export type LeaveRisk = 'unsaved-key' | 'setup-in-flight' | 'reset-in-flight';

const QUESTIONS: Record<LeaveRisk, { header: string; message: string }> = {
  'unsaved-key': {
    header: 'crypto.leave.unsavedKey.header',
    message: 'crypto.leave.unsavedKey.message',
  },
  'setup-in-flight': {
    header: 'crypto.leave.setupInFlight.header',
    message: 'crypto.leave.setupInFlight.message',
  },
  'reset-in-flight': {
    header: 'crypto.leave.resetInFlight.header',
    message: 'crypto.leave.resetInFlight.message',
  },
};

/**
 * Whether it is safe to leave, asking the user when it is not. Shared by setup and unlock,
 * which both show a recovery key once and are dismissed by the browser's back button
 * without asking.
 *
 * Fails towards staying: if the confirmation cannot be shown, refusing to leave loses
 * nothing that cannot be retried.
 */
export function confirmLeaving(
  alert: TrnAlertService,
  text: CryptoText,
  risk: LeaveRisk | null,
): Observable<boolean> {
  if (!risk) {
    return of(true);
  }
  return alert
    .confirm$({
      header: text(QUESTIONS[risk].header),
      message: text(QUESTIONS[risk].message),
      confirmText: text('crypto.leave.confirm'),
      cancelText: text('crypto.leave.cancel'),
      variant: 'danger',
    })
    .pipe(catchError(() => of(false)));
}
