import type {
  EmailAddressRefusal,
  IdentityServerRefusal,
} from '@trinity/data-access/contact-addresses';
import type { SettingsTranslate } from '../../shared/settings-translator';

/** Why an email step stopped, in plain words. */
export function refusalMessage(
  translate: SettingsTranslate,
  reason: EmailAddressRefusal,
  server: string,
  retryAfterMs?: number,
): string {
  switch (reason) {
    case 'in-use':
      return translate('settings.account.emails.refusal.inUse');
    case 'cannot-send':
      return translate('settings.account.emails.refusal.cannotSend', {
        server,
      });
    case 'invalid':
      return translate('settings.account.emails.invalid');
    case 'rate-limited':
      return retryAfterMs === undefined
        ? translate('settings.account.emails.refusal.rateLimited')
        : translate('settings.account.emails.refusal.rateLimitedSeconds', {
            seconds: Math.ceil(retryAfterMs / 1000),
          });
    case 'unreachable':
      return translate('settings.account.emails.refusal.unreachable', {
        server,
      });
    case 'attempts-exceeded':
      return translate('settings.account.emails.refusal.attemptsExceeded');
    case 'no-usable-stage':
      return translate('settings.account.emails.refusal.noUsableStage', {
        server,
      });
    case 'not-verified':
      return translate('settings.account.emails.notVerified');
    case 'cancelled':
    case 'account-unavailable':
    case 'failed':
      return translate('settings.account.emails.refusal.failed');
  }
}

/** Why an identity server refused, in plain words. */
export function identityRefusalMessage(
  translate: SettingsTranslate,
  reason: IdentityServerRefusal,
  host: string,
  retryAfterMs?: number,
): string {
  switch (reason) {
    case 'unreachable':
      return translate('settings.account.emails.serverUnreachable', { host });
    case 'rate-limited':
      return refusalMessage(translate, 'rate-limited', host, retryAfterMs);
    default:
      return refusalMessage(translate, 'failed', host);
  }
}

/** The host part of an identity server URL, for display. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
