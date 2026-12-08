import { HttpClient } from '@angular/common/http';
import {
  type EnvironmentProviders,
  Injectable,
  inject,
  isDevMode,
  makeEnvironmentProviders,
} from '@angular/core';
import {
  provideTransloco,
  type Translation,
  type TranslocoLoader,
} from '@jsverse/transloco';
import type { Observable } from 'rxjs';

import { provideIcuTranspiler } from './icu-transpiler';
import {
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
    return this.http.get<Translation>(`assets/i18n/${file}.json`);
  }
}

export function provideTrinityI18n(options: {
  readonly languages: readonly SupportedLanguage[];
}): EnvironmentProviders {
  return makeEnvironmentProviders([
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
  ]);
}
