import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import {
  INSTALLATION_PREFERENCE_CONTEXT,
  PREFERENCE_STORAGE_ADAPTER,
  PreferenceStoreService,
  type PreferenceCommandOutcome,
  type PreferenceStorageAdapter,
} from '@trinity/runtime/preferences';
import { firstValueFrom, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { provideTrinityI18n } from './i18n.providers';
import {
  LANGUAGE_PREFERENCE,
  provideLanguagePreference,
} from './language-preference';
import { LocaleService } from './locale.service';

const languages = [
  { tag: 'en', endonym: 'English' },
  { tag: 'de', endonym: 'Deutsch' },
];

async function setup(stored?: string) {
  const store = new Map<string, string>();
  if (stored !== undefined) {
    store.set(
      'trinity.language',
      JSON.stringify({ version: 1, value: stored }),
    );
  }
  const adapter: PreferenceStorageAdapter = {
    read: (request) =>
      of(
        store.has(request.key)
          ? { kind: 'found' as const, payload: store.get(request.key) ?? '' }
          : { kind: 'missing' as const },
      ),
    write: (request) => {
      store.set(request.key, request.payload);
      return of({ kind: 'completed' });
    },
  };
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideTrinityI18n({ languages }),
      provideLanguagePreference(),
      { provide: PREFERENCE_STORAGE_ADAPTER, useValue: adapter },
    ],
  });
  await firstValueFrom(
    TestBed.inject(PreferenceStoreService).hydrateDescriptors(
      INSTALLATION_PREFERENCE_CONTEXT,
      [LANGUAGE_PREFERENCE],
    ),
  );
  return {
    service: TestBed.inject(LocaleService),
    transloco: TestBed.inject(TranslocoService),
    http: TestBed.inject(HttpTestingController),
  };
}

function systemLanguages(...tags: string[]): void {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(tags);
}

describe('LocaleService', () => {
  afterEach(() => vi.restoreAllMocks());

  it('resolves system by default and sets <html lang>', async () => {
    systemLanguages('de-DE');
    const { service } = await setup();
    TestBed.tick();

    expect(service.language()).toBe('de');
    expect(document.documentElement.lang).toBe('de');
  });

  it('switches language after the file loads', async () => {
    systemLanguages('en-US');
    const { service, transloco, http } = await setup();
    TestBed.tick();

    const outcome = firstValueFrom(service.setChoice('de'));
    http.expectOne('assets/i18n/common/de.json').flush({});
    http.expectOne('assets/i18n/common/en.json').flush({});
    await expect(outcome).resolves.toEqual({ kind: 'completed' });
    TestBed.tick();

    expect(service.choice()).toBe('de');
    expect(transloco.getActiveLang()).toBe('de');
  });

  it('keeps the current language and stored choice when the file fails to load', async () => {
    systemLanguages('en-US');
    const { service, transloco, http } = await setup();
    TestBed.tick();

    let result: PreferenceCommandOutcome | undefined;
    void firstValueFrom(service.setChoice('de')).then((value) => {
      result = value;
    });
    // Transloco retries a failed load, so every attempt must fail.
    await vi.waitFor(() => {
      http
        .match('assets/i18n/common/de.json')
        .forEach((request) =>
          request.flush('', { status: 500, statusText: 'Server Error' }),
        );
      http.match('assets/i18n/common/en.json').forEach((r) => r.flush({}));
      expect(result).toBeDefined();
    });
    TestBed.tick();

    expect(result?.kind).not.toBe('completed');
    expect(service.choice()).toBe('system');
    expect(transloco.getActiveLang()).toBe('en');
  });

  it('treats an unshipped stored choice as system', async () => {
    systemLanguages('en-US');
    const { service } = await setup('xx');

    expect(service.language()).toBe('en');
  });

  it('formats with the system chain when the stored language is not shipped', async () => {
    systemLanguages('en-US', 'fr-CA');
    const { service } = await setup('fr');

    expect(service.formatLocales()).toEqual(['en-US', 'fr-CA']);
  });

  it('formats with the chosen shipped language first', async () => {
    systemLanguages('en-US');
    const { service } = await setup('de');

    expect(service.formatLocales()).toEqual(['de', 'en-US']);
  });
});
