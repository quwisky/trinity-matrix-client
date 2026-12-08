import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TRANSLOCO_CONFIG, TranslocoService } from '@jsverse/transloco';

import { provideTrinityI18n } from './i18n.providers';
import { SUPPORTED_LANGUAGES } from './supported-languages';

const languages = [
  { tag: 'en', endonym: 'English' },
  { tag: 'de', endonym: 'Deutsch' },
];

const english = {
  language: { systemDefault: 'System default' },
  probe: { items: '{count, plural, one {# item} other {# items}}' },
};

function activateGerman(
  german: object,
  source: object = english,
): TranslocoService {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideTrinityI18n({ languages }),
    ],
  });
  const transloco = TestBed.inject(TranslocoService);
  const http = TestBed.inject(HttpTestingController);
  transloco.load('de').subscribe();
  http.expectOne('assets/i18n/common/de.json').flush(german);
  http.expectOne('assets/i18n/common/en.json').flush(source);
  http.verify();
  transloco.setActiveLang('de');
  return transloco;
}

describe('provideTrinityI18n', () => {
  it('provides the supported languages', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideTrinityI18n({ languages })],
    });

    expect(TestBed.inject(SUPPORTED_LANGUAGES)).toBe(languages);
  });

  it('falls back to English when the active language lacks a key', () => {
    const transloco = activateGerman({});

    expect(transloco.translate('language.systemDefault')).toBe(
      'System default',
    );
  });

  it('renders the English message when a translated ICU string is malformed', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const transloco = activateGerman({
      probe: { items: '{count, plural, one {# Ding' },
    });

    expect(transloco.translate('probe.items', { count: 2 })).toBe('2 items');
    expect(transloco.translate('probe.items', { count: 1 })).toBe('1 item');
    expect(warn).toHaveBeenCalledOnce();
  });

  describe('when a message renders in neither language', () => {
    const malformed = '{count, plural, one {# item';
    // A variable keeps the extractor from reading this deliberately absent English key as a missing one.
    const onlyInGerman = 'probe.only';

    it('renders the key outside dev mode when the English message is malformed', () => {
      const transloco = activateGerman(
        { probe: { items: malformed } },
        { probe: { items: malformed } },
      );
      TestBed.inject(TRANSLOCO_CONFIG).prodMode = true;

      expect(transloco.translate('probe.items', { count: 2 })).toBe(
        'probe.items',
      );
    });

    it('renders the key outside dev mode when English lacks the key', () => {
      const transloco = activateGerman({ probe: { only: malformed } });
      TestBed.inject(TRANSLOCO_CONFIG).prodMode = true;

      expect(transloco.translate(onlyInGerman, { count: 2 })).toBe(
        onlyInGerman,
      );
    });

    it('throws in dev mode', () => {
      const transloco = activateGerman({ probe: { only: malformed } });

      expect(() => transloco.translate(onlyInGerman, { count: 2 })).toThrow();
    });
  });
});
