import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';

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

function activateGerman(german: object): TranslocoService {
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
  http.expectOne('assets/i18n/common/en.json').flush(english);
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
});
