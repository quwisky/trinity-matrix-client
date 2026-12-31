import type { MatrixRequestFailureTranslate } from '@trinity/util/matrix';
import type { ListedCode } from './sign-up-codes-store';

/** Why a code no longer works; null while it does. */
export function endedStateText(
  text: MatrixRequestFailureTranslate,
  { state }: ListedCode,
): string | null {
  if (state === 'usable') return null;
  return text(`serverAdmin.codes.${state === 'used-up' ? 'usedUp' : state}`);
}

/** How many accounts were created with a code, and until when it works unless it no longer does. */
export function codeUsage(
  text: MatrixRequestFailureTranslate,
  code: ListedCode,
  formatTime: (time: number) => string,
): string {
  const accounts = accountsText(text, code);
  return isOver(code)
    ? accounts
    : `${accounts} · ${endText(text, code, formatTime)}`;
}

/** Whether its end no longer matters. */
function isOver({ state }: ListedCode): boolean {
  return state === 'used-up' || state === 'revoked';
}

function accountsText(
  text: MatrixRequestFailureTranslate,
  code: ListedCode,
): string {
  const { accountsAllowed: allowed, accountsCreated: created } = code;
  if (allowed === null) return text('serverAdmin.codes.noLimit', { created });
  return created === 0 && !isOver(code)
    ? text('serverAdmin.codes.unused', { allowed })
    : text('serverAdmin.codes.used', { created, allowed });
}

function endText(
  text: MatrixRequestFailureTranslate,
  { state, endsAt }: ListedCode,
  formatTime: (time: number) => string,
): string {
  if (endsAt === null) return text('serverAdmin.codes.noEnd');
  const key = state === 'expired' ? 'ended' : 'until';
  return text(`serverAdmin.codes.${key}`, { time: formatTime(endsAt) });
}
