import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';

import { provideI18nTesting } from './i18n-testing.providers';

describe('provideI18nTesting', () => {
  let transloco: TranslocoService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting()] });
    transloco = TestBed.inject(TranslocoService);
  });

  it('translates a common key', () => {
    expect(transloco.translate('language.systemDefault')).toBe(
      'System default',
    );
  });

  it('formats ICU plurals', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideI18nTesting(['common', 'auth'])],
    });
    const scoped = TestBed.inject(TranslocoService);
    // A variable: the key extractor does not see this spec's `auth` scope.
    const key = 'auth.erase.signedIn';
    const signedIn = (userIds: string[]) =>
      scoped.translate(key, {
        count: userIds.length,
        userIds: userIds.join(', '),
      });

    expect(signedIn(['@a:hs'])).toMatch(
      /^This account is signed in on this device: @a:hs\./,
    );
    expect(signedIn(['@a:hs', '@b:hs'])).toMatch(
      /^2 accounts are signed in on this device: @a:hs, @b:hs\./,
    );
  });

  it('translates a key of another scope under its scope prefix', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideI18nTesting(['common', 'settings'])],
    });
    expect(
      TestBed.inject(TranslocoService).translate(
        'settings.preference.design-system.appearance.mode.label',
      ),
    ).toBe('Mode');
  });

  it('throws on a missing key', () => {
    expect(() => transloco.translate('nope.missing')).toThrow(
      'Missing translation key: nope.missing',
    );
  });
});
