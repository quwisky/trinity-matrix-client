import {
  type EnvironmentProviders,
  importProvidersFrom,
  Injectable,
  makeEnvironmentProviders,
  signal,
  type Provider,
} from '@angular/core';
import {
  provideTranslocoMissingHandler,
  type Translation,
  type TranslocoMissingHandler,
  TranslocoTestingModule,
} from '@jsverse/transloco';
import {
  type I18nScope,
  LocaleService,
  provideIcuTranspiler,
  SOURCE_LANGUAGE,
  systemLocales,
} from '@trinity/runtime/i18n';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const assetsRoot = join(
  import.meta.dirname,
  '../../../../../apps/trinity/src/assets/i18n',
);

@Injectable()
class ThrowingMissingHandler implements TranslocoMissingHandler {
  handle(key: string): never {
    throw new Error(`Missing translation key: ${key}`);
  }
}

function readSource(scope: I18nScope): Translation {
  const file = join(assetsRoot, scope, `${SOURCE_LANGUAGE}.json`);
  return JSON.parse(readFileSync(file, 'utf8')) as Translation;
}

/**
 * A `LocaleService` that follows the device and ships English only, for specs that render dates
 * and numbers but not the language; `overrides` stand in for the language controls' members.
 */
export function provideLocaleStub(
  overrides: Partial<
    Pick<LocaleService, 'choice' | 'languages' | 'setChoice'>
  > = {},
): Provider {
  return {
    provide: LocaleService,
    useValue: {
      choice: signal('system'),
      formatLocales: signal(systemLocales()),
      languages: [{ tag: SOURCE_LANGUAGE, endonym: 'English' }],
      ...overrides,
    },
  };
}

/** Loads the real source-language catalogs for `scopes` and makes a missing key throw. */
export function provideI18nTesting(
  scopes: readonly I18nScope[] = ['common'],
): EnvironmentProviders {
  const langs = Object.fromEntries(
    scopes.map((scope) => [
      scope === 'common' ? SOURCE_LANGUAGE : `${scope}/${SOURCE_LANGUAGE}`,
      readSource(scope),
    ]),
  );
  return makeEnvironmentProviders([
    importProvidersFrom(
      TranslocoTestingModule.forRoot({
        langs,
        preloadLangs: true,
        translocoConfig: {
          availableLangs: [SOURCE_LANGUAGE],
          defaultLang: SOURCE_LANGUAGE,
          reRenderOnLangChange: true,
          prodMode: false,
        },
      }),
    ),
    provideIcuTranspiler(),
    provideTranslocoMissingHandler(ThrowingMissingHandler),
  ]);
}
