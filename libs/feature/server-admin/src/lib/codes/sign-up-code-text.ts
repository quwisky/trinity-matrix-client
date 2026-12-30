import type { MatrixRequestFailureTranslate } from '@trinity/util/matrix';
import type { ListedCode } from './sign-up-codes-store';

/** The name of an account's server. */
export function serverOf(accountId: string): string {
  return accountId.slice(accountId.indexOf(':') + 1);
}

/** How many accounts were created with a code, and until when it works unless it is used up. */
export function codeUsage(
  text: MatrixRequestFailureTranslate,
  code: ListedCode,
  formatTime: (time: number) => string,
): string {
  const accounts = accountsText(text, code);
  return code.state === 'used-up'
    ? accounts
    : `${accounts} · ${endText(text, code, formatTime)}`;
}

function accountsText(
  text: MatrixRequestFailureTranslate,
  { accountsAllowed: allowed, accountsCreated: created }: ListedCode,
): string {
  if (allowed === null) return text('serverAdmin.codes.noLimit', { created });
  return created === 0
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
