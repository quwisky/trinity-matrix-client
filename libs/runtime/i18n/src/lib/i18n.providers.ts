import { HttpClient } from '@angular/common/http';
import {
  type EnvironmentProviders,
  Injectable,
  inject,
  isDevMode,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
} from '@angular/core';
import {
  provideTransloco,
  type Translation,
  type TranslocoLoader,
  TranslocoService,
} from '@jsverse/transloco';
import {
  catchError,
  defaultIfEmpty,
  forkJoin,
  map,
  type Observable,
  of,
  take,
} from 'rxjs';

import { provideIcuTranspiler } from './icu-transpiler';
import { SPOILER_LABEL, translatedSpoilerLabel } from './spoiler-label';
import {
  type I18nScope,
  SOURCE_LANGUAGE,
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
} from './supported-languages';

@Injectable()
class AssetTranslationLoader implements TranslocoLoader {
  private readonly http = inject(HttpClient);

  getTranslation(path: string): Observable<Translation> {
    // Transloco asks for the root translation as `<lang>` and a scope as `<scope>/<lang>`.
    const file = path.includes('/') ? path : `common/${path}`;
    const request = this.http.get<Translation>(`assets/i18n/${file}.json`);
    // A language may lack a scope file. The scope then reads in English, which Transloco
    // loads alongside; an error would discard that English file too. The root file still
    // fails, so `LocaleService` refuses a language that cannot load at all.
    return path.includes('/') && !path.endsWith(`/${SOURCE_LANGUAGE}`)
      ? request.pipe(catchError(() => of({})))
      : request;
  }
}

export function provideTrinityI18n(options: {
  readonly languages: readonly SupportedLanguage[];
  /**
   * `common/en.json`, bundled with the app: `TranslocoService.translate` then reads a `common`
   * key in English before, or without, the translation file, so the startup, recovery and
   * lock screens never show a key. The loaded file replaces it.
   */
  readonly commonEnglish?: Translation;
}): EnvironmentProviders {
  const { commonEnglish } = options;
  return makeEnvironmentProviders([
    commonEnglish
      ? provideEnvironmentInitializer(() =>
          inject(TranslocoService).setTranslation(
            commonEnglish,
            SOURCE_LANGUAGE,
            { emitChange: false },
          ),
        )
      : [],
    { provide: SUPPORTED_LANGUAGES, useValue: options.languages },
    provideTransloco({
      config: {
        defaultLang: SOURCE_LANGUAGE,
        fallbackLang: SOURCE_LANGUAGE,
        availableLangs: options.languages.map(({ tag }) => tag),
        reRenderOnLangChange: true,
        prodMode: !isDevMode(),
        missingHandler: {
          useFallbackTranslation: true,
          logMissingKey: isDevMode(),
        },
      },
      loader: AssetTranslationLoader,
    }),
    provideIcuTranspiler(),
    { provide: SPOILER_LABEL, useFactory: translatedSpoilerLabel },
  ]);
}

/**
 * A route resolver that loads `scopes` in the active language before the route renders, for
 * a page whose rows cannot wait for their text: `*transloco` withholds a template until its
 * scope has loaded, which a virtual list measures as an empty row. A failed load resolves
 * too, so the page still opens.
 */
export function resolveI18nScopes(
  ...scopes: readonly I18nScope[]
): () => Observable<true> {
  return () => {
    const transloco = inject(TranslocoService);
    const language = transloco.getActiveLang();
    return forkJoin(
      scopes.map((scope) =>
        transloco.load(`${scope}/${language}`).pipe(
          take(1),
          defaultIfEmpty(null),
          catchError(() => of(null)),
        ),
      ),
    ).pipe(map(() => true as const));
  };
}
