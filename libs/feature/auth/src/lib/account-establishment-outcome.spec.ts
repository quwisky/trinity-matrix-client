import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import {
  AccountNotOnServerError,
  SignInPageNotOpenedError,
  SignInTimedOutError,
  type SignInOutcome,
} from '@trinity/data-access/auth';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accountEstablishmentError,
  knownSignInError,
} from './account-establishment-outcome';
import type { AuthMessage } from './auth-message';

describe('accountEstablishmentError', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideI18nTesting(['common', 'auth'])],
    });
  });

  function errorText(outcome: SignInOutcome): string | null {
    return translated(accountEstablishmentError(outcome));
  }

  function translated(message: AuthMessage | null): string | null {
    if (message === null || 'text' in message) return message?.text ?? null;
    return TestBed.inject(TranslocoService).translate(
      message.key,
      message.params,
    );
  }

  it('asks to unlock the keychain and retry while it is unavailable', () => {
    expect(
      errorText({
        kind: 'failed',
        failure: 'secure-storage-unavailable',
        accountId: '@me:hs',
        placement: 'active',
      }),
    ).toBe(
      'Your system keychain is locked or unavailable. Unlock it and try again.',
    );
  });

  it('asks for a new sign-in when this device lost the key to its stored keys', () => {
    expect(
      errorText({
        kind: 'failed',
        failure: 'crypto-store-key-lost',
        accountId: '@me:hs',
        placement: 'active',
      }),
    ).toBe(
      'This device can no longer unlock this account’s stored keys. Sign in again to set it up as a new session.',
    );
  });

  it('names both servers when the typed account is on another one', () => {
    expect(
      translated(
        knownSignInError(
          new AccountNotOnServerError('@alice:example.org', 'other.example'),
        ),
      ),
    ).toBe(
      '@alice:example.org is not an account on other.example. Your password was not sent. Go back and enter that account’s own server.',
    );
  });

  it.each([
    [
      new SignInPageNotOpenedError(),
      "Trinity Chat couldn't open the sign-in page. Check that this device has a web browser it can use, then try again.",
    ],
    [
      new SignInTimedOutError(),
      'The server took too long to answer. Try again. This attempt may have added a device to your account; if it did, you can sign it out in Settings › Devices.',
    ],
  ])('explains why a sign-in stopped: %o', (error, text) => {
    expect(translated(knownSignInError(error))).toBe(text);
  });
});
