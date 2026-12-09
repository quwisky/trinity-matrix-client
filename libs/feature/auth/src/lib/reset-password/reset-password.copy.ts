import type { ResetRefused } from '@trinity/data-access/auth';
import type { AuthMessage } from '../auth-message';

const REFUSAL_KEYS = {
  'unknown-address': 'auth.resetPassword.refusal.unknownAddress',
  'invalid-address': 'auth.resetPassword.refusal.invalidAddress',
  'not-confirmed': 'auth.resetPassword.refusal.notConfirmed',
  'weak-password': 'auth.resetPassword.refusal.weakPassword',
  'rate-limited': 'auth.resetPassword.refusal.rateLimited',
  unreachable: 'auth.resetPassword.refusal.unreachable',
  failed: 'auth.resetPassword.refusal.failed',
} as const satisfies Record<ResetRefused['refusal'], string>;

/** Why a step was refused, in plain words; a weak password keeps the server's reason. */
export function refusalMessage(refused: ResetRefused): AuthMessage {
  return refused.refusal === 'weak-password' && refused.reason
    ? { text: refused.reason }
    : { key: REFUSAL_KEYS[refused.refusal] };
}
