import { HttpClient, type HttpErrorResponse } from '@angular/common/http';
import {
  type EnvironmentProviders,
  Injectable,
  Injector,
  inject,
  isDevMode,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
} from '@angular/core';
import {
  provideTransloco,
  provideTranslocoFallbackStrategy,
  TRANSLOCO_CONFIG,
  TRANSLOCO_FALLBACK_STRATEGY,
  TRANSLOCO_INTERCEPTOR,
  TRANSLOCO_LOADER,
  TRANSLOCO_MISSING_HANDLER,
  TRANSLOCO_TRANSPILER,
  type Translation,
  type TranslocoFallbackStrategy,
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
  retry,
  take,
  throwError,
  timer,
} from 'rxjs';

import { provideIcuTranspiler } from './icu-transpiler';
import { SPOILER_LABEL, translatedSpoilerLabel } from './spoiler-label';
import {
  type I18nScope,
  SOURCE_LANGUAGE,
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
} from './supported-languages';

/** How often a file without which there is no text is asked for again. */
const MAX_RETRIES = 2;
/** Fewer for a translated scope: its English text is loaded and waits for the answer. */
const TRANSLATION_RETRIES = 1;

@Injectable()
class AssetTranslationLoader implements TranslocoLoader {
  private readonly http = inject(HttpClient);

  getTranslation(path: string): Observable<Translation> {
    // Transloco asks for the root translation as `<lang>` and a scope as `<scope>/<lang>`.
    const file = path.includes('/') ? path : `common/${path}`;
    const request = this.http.get<Translation>(`assets/i18n/${file}.json`);
    if (!path.includes('/')) return request.pipe(retry(MAX_RETRIES));
    const isSource = path.endsWith(`/${SOURCE_LANGUAGE}`);
    const scope = request.pipe(
      retry({
        count: isSource ? MAX_RETRIES : TRANSLATION_RETRIES,
        delay: pauseBeforeRetry,
      }),
    );
    // A language may lack a scope file. The scope then reads in English, which Transloco
    // loads alongside; an error would discard that English file too. The root file still
    // fails, so `LocaleService` refuses a language that cannot load at all.
    return isSource ? scope : scope.pipe(catchError(() => of({})));
  }
}

/** Waits out a dropped connection or a busy server; any other answer would not change. */
function pauseBeforeRetry(
  error: HttpErrorResponse,
  retries: number,
): Observable<unknown> {
  return error.status === 0 || error.status >= 500
    ? timer(retries * 1_000)
    : throwError(() => error);
}

/**
 * After a file fails, Transloco activates the language this names. For a scope that is the
 * language already active, so one missing file never changes the language of the whole app.
 */
@Injectable()
class KeepLanguageStrategy implements TranslocoFallbackStrategy {
  private readonly injector = inject(Injector);

  getNextLangs(path: string): string[] {
    // TranslocoService depends on this strategy, so it can only be resolved lazily.
    return path.includes('/')
      ? [this.injector.get(TranslocoService).getActiveLang()]
      : [SOURCE_LANGUAGE];
  }
}

/**
 * Activating the active language again would make every view ask for its files again: two
 * views whose scopes cannot load would then set each other off without end.
 */
@Injectable()
class SteadyTranslocoService extends TranslocoService {
  // Spelled out because Storybook compiles in the browser, where an inherited constructor's
  // dependencies are unknown.
  constructor() {
    super(
      inject(TRANSLOCO_LOADER),
      inject(TRANSLOCO_TRANSPILER),
      inject(TRANSLOCO_MISSING_HANDLER),
      inject(TRANSLOCO_INTERCEPTOR),
      inject(TRANSLOCO_CONFIG),
      inject(TRANSLOCO_FALLBACK_STRATEGY),
    );
  }

  override setActiveLang(lang: string): this {
    return lang === this.getActiveLang() ? this : super.setActiveLang(lang);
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
        // The loader retries, with a pause.
        failedRetries: 0,
        prodMode: !isDevMode(),
        missingHandler: {
          useFallbackTranslation: true,
          logMissingKey: isDevMode(),
        },
      },
      loader: AssetTranslationLoader,
    }),
    provideTranslocoFallbackStrategy(KeepLanguageStrategy),
    { provide: TranslocoService, useClass: SteadyTranslocoService },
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
