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
    expect(transloco.translate('probe.items', { count: 1 })).toBe('1 item');
    expect(transloco.translate('probe.items', { count: 3 })).toBe('3 items');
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
