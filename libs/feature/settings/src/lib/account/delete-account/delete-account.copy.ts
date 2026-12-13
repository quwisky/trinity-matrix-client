import type { AccountDeletionRefusal } from '@trinity/platform-native';
import type { SettingsTranslate } from '../../shared/settings-translator';

/** The server part of a Matrix user ID, which names the homeserver in copy. */
export function serverNameOf(accountId: string): string {
  const colon = accountId.indexOf(':');
  return colon === -1 ? accountId : accountId.slice(colon + 1);
}

/** Why the deletion stopped, in plain words. */
export function refusalMessage(
  translate: SettingsTranslate,
  reason: AccountDeletionRefusal,
  server: string,
  retryAfterMs?: number,
): string {
  switch (reason) {
    case 'attempts-exceeded':
      return translate('settings.account.delete.refusal.attemptsExceeded');
    case 'no-usable-stage':
      return translate('settings.account.delete.refusal.noUsableStage', {
        server,
      });
    case 'unsupported':
      return translate('settings.account.delete.refusal.unsupported', {
        server,
      });
    case 'forbidden':
      return translate('settings.account.delete.refusal.forbidden', { server });
    case 'rate-limited':
      return retryAfterMs === undefined
        ? translate('settings.account.delete.refusal.rateLimited')
        : translate('settings.account.delete.refusal.rateLimitedSeconds', {
            seconds: Math.ceil(retryAfterMs / 1000),
          });
    case 'unreachable':
      return translate('settings.account.delete.refusal.unreachable', {
        server,
      });
    case 'still-active':
      return translate('settings.account.delete.refusal.stillActive');
    case 'signed-out':
      return translate('settings.account.delete.refusal.signedOut');
    case 'busy':
      return translate('settings.account.delete.refusal.busy');
    case 'cancelled':
    case 'account-unavailable':
    case 'failed':
      return translate('settings.account.delete.refusal.failed');
  }
}

/** Whether trying again can help, rather than only asking the administrator. */
export function canRetry(reason: AccountDeletionRefusal): boolean {
  return (
    reason === 'rate-limited' ||
    reason === 'unreachable' ||
    reason === 'still-active' ||
    reason === 'busy' ||
    reason === 'account-unavailable' ||
    reason === 'failed'
  );
}
