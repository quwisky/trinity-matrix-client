import { HttpClient } from '@angular/common/http';
import {
  type EnvironmentProviders,
  Injectable,
  Injector,
  inject,
  isDevMode,
  makeEnvironmentProviders,
} from '@angular/core';
import {
  provideTransloco,
  provideTranslocoTranspiler,
  type Translation,
  type TranslocoLoader,
  TranslocoService,
  type TranspileParams,
} from '@jsverse/transloco';
import {
  MessageFormatTranspiler,
  provideTranslocoMessageformat,
} from '@jsverse/transloco-messageformat';
import type { Observable } from 'rxjs';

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

/** Renders the source-language message when a translated ICU message fails to parse. */
@Injectable()
class SourceFallbackTranspiler extends MessageFormatTranspiler {
  private readonly injector = inject(Injector);
  private readonly reportedKeys = new Set<string>();

  override transpile(params: TranspileParams): unknown {
    try {
      return super.transpile(params);
    } catch (error) {
      // TranslocoService depends on this transpiler, so it can only be resolved lazily.
      const source = this.injector
        .get(TranslocoService)
        .getTranslation(SOURCE_LANGUAGE);
      if (params.translation === source || !(params.key in source)) {
        throw error;
      }
      if (isDevMode() && !this.reportedKeys.has(params.key)) {
        this.reportedKeys.add(params.key);
        console.warn(
          `Malformed translation for "${params.key}"; rendering the ${SOURCE_LANGUAGE} message.`,
          error,
        );
      }
      return super.transpile({
        ...params,
        value: source[params.key],
        translation: source,
      });
    }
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
    provideTranslocoMessageformat(),
    provideTranslocoTranspiler(SourceFallbackTranspiler),
  ]);
}
