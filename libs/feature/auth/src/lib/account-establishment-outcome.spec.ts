import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import type { SignInOutcome } from '@trinity/data-access/auth';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { accountEstablishmentError } from './account-establishment-outcome';

describe('accountEstablishmentError', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideI18nTesting(['common', 'auth'])],
    });
  });

  function errorText(outcome: SignInOutcome): string | null {
    const message = accountEstablishmentError(outcome);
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
});
