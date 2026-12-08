import { DOCUMENT } from '@angular/common';
import { Injectable, Signal, computed, effect, inject } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import {
  INSTALLATION_PREFERENCE_CONTEXT,
  PreferenceStoreService,
  type PreferenceCommandOutcome,
} from '@trinity/runtime/preferences';
import {
  Observable,
  catchError,
  defaultIfEmpty,
  of,
  switchMap,
  throwError,
} from 'rxjs';

import { LANGUAGE_PREFERENCE } from './language-preference';
import {
  SYSTEM_LANGUAGE,
  isShipped,
  resolveFormatLocales,
  resolveLanguage,
  systemLocales,
} from './locale-resolution';
import { SUPPORTED_LANGUAGES } from './supported-languages';

/** The stored language choice, the shipped language it resolves to, and the locale chain for formatting. */
@Injectable({ providedIn: 'root' })
export class LocaleService {
  private readonly preferences = inject(PreferenceStoreService);
  private readonly transloco = inject(TranslocoService);
  private readonly system = systemLocales();

  readonly languages = inject(SUPPORTED_LANGUAGES);

  /** `'system'` or a language tag. */
  readonly choice = this.preferences.valueFor(
    LANGUAGE_PREFERENCE,
    INSTALLATION_PREFERENCE_CONTEXT,
  ) as Signal<string>;

  readonly language: Signal<string> = computed(() =>
    resolveLanguage(
      this.choice(),
      this.system,
      this.languages.map(({ tag }) => tag),
    ),
  );

  readonly formatLocales: Signal<readonly string[] | undefined> = computed(() =>
    resolveFormatLocales(
      isShipped(
        this.choice(),
        this.languages.map(({ tag }) => tag),
      )
        ? this.choice()
        : SYSTEM_LANGUAGE,
      this.system,
    ),
  );

  constructor() {
    const root = inject(DOCUMENT).documentElement;
    effect(() => {
      const language = this.language();
      root.lang = language;
      this.transloco.setActiveLang(language);
    });
  }

  /** Loads the target language before saving the choice, so a failed load changes nothing. */
  setChoice(choice: string): Observable<PreferenceCommandOutcome> {
    const target = resolveLanguage(
      choice,
      this.system,
      this.languages.map(({ tag }) => tag),
    );
    return this.transloco.load(target).pipe(
      defaultIfEmpty(undefined),
      // A failed load resolves with the fallback language's file instead of an error.
      switchMap(() => {
        if (!this.transloco.getTranslation().has(target)) {
          return throwError(() => new Error(`Cannot load "${target}"`));
        }
        return this.preferences.setPreference(
          LANGUAGE_PREFERENCE,
          INSTALLATION_PREFERENCE_CONTEXT,
          choice,
        );
      }),
      catchError(() =>
        of<PreferenceCommandOutcome>({
          kind: 'unavailable',
          recovery: 'retry-storage',
          diagnostic: { code: 'preference-storage-unavailable' },
        }),
      ),
    );
  }
}
