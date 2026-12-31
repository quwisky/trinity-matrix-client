import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { provideTrinityI18n } from './i18n.providers';
import { throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { commonTranslator } from './common-translation';

describe('commonTranslator', () => {
  it('reads the bundled English before and after the translation files fail to load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(
          withInterceptors([() => throwError(() => new Error('offline'))]),
        ),
        provideTrinityI18n({
          languages: [
            { tag: 'en', endonym: 'English' },
            { tag: 'de', endonym: 'Deutsch' },
          ],
          commonEnglish: { appLock: { locked: '{appName} is locked' } },
        }),
      ],
    });
    TestBed.inject(TranslocoService).setActiveLang('de');
    const t = TestBed.runInInjectionContext(commonTranslator);

    expect(t('appLock.locked', { appName: 'Trinity Chat' })).toBe(
      'Trinity Chat is locked',
    );
    await TestBed.inject(ApplicationRef).whenStable();
    expect(t('appLock.locked', { appName: 'Trinity Chat' })).toBe(
      'Trinity Chat is locked',
    );
  });
});
