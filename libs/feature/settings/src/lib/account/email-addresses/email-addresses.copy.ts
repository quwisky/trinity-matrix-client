import {
  mediumOf,
  type ContactAddressRefusal,
  type IdentityServerRefusal,
} from '@trinity/data-access/contact-addresses';
import type { SettingsTranslate } from '../../shared/settings-translator';

/** Why an email step stopped, in plain words. */
export function refusalMessage(
  translate: SettingsTranslate,
  reason: ContactAddressRefusal,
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
    // Only a phone number step can meet these.
    case 'not-supported':
    case 'cannot-confirm':
    case 'wrong-code':
      return translate('settings.account.emails.refusal.failed');
  }
}

/** Why a phone number step stopped, in plain words. */
export function phoneRefusalMessage(
  translate: SettingsTranslate,
  reason: ContactAddressRefusal,
  server: string,
  retryAfterMs?: number,
): string {
  switch (reason) {
    case 'in-use':
      return translate('settings.account.phones.refusal.inUse');
    case 'cannot-send':
      return translate('settings.account.phones.refusal.denied', { server });
    case 'not-supported':
      return translate('settings.account.phones.refusal.notSupported', {
        server,
      });
    case 'cannot-confirm':
      return translate('settings.account.phones.refusal.cannotConfirm', {
        server,
      });
    case 'invalid':
      return translate('settings.account.phones.invalid');
    case 'wrong-code':
    case 'not-verified':
      return translate('settings.account.phones.wrongCode');
    case 'attempts-exceeded':
      return translate('settings.account.phones.refusal.attemptsExceeded');
    case 'no-usable-stage':
      return translate('settings.account.phones.refusal.noUsableStage', {
        server,
      });
    default:
      return refusalMessage(translate, reason, server, retryAfterMs);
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
    case 'wrong-code':
      return translate('settings.account.phones.wrongCode');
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

/** An address as people read it: a phone number gets the `+` the homeserver leaves off. */
export function shownAddress(address: string): string {
  return mediumOf(address) === 'msisdn' ? `+${address}` : address;
}
