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

function readCatalog(
  scope: I18nScope,
  language: string = SOURCE_LANGUAGE,
): Translation {
  const file = join(assetsRoot, scope, `${language}.json`);
  return JSON.parse(readFileSync(file, 'utf8')) as Translation;
}

/**
 * The English message at `key` inside `scope`'s file, for a spec that holds the same text
 * elsewhere and must not drift from it. Undefined when the file has no such message.
 */
export function sourceMessage(
  scope: I18nScope,
  key: string,
): string | undefined {
  let node: unknown = readCatalog(scope);
  for (const part of key.split('.')) {
    node = (node as Record<string, unknown> | undefined)?.[part];
  }
  return typeof node === 'string' ? node : undefined;
}

/**
 * A `LocaleService` that follows the device and ships English only, for specs that render dates
 * and numbers but not the language; `overrides` stand in for the language controls' members.
 */
export function provideLocaleStub(
  overrides: Partial<
    Pick<LocaleService, 'choice' | 'language' | 'languages' | 'setChoice'>
  > = {},
): Provider {
  return {
    provide: LocaleService,
    useValue: {
      choice: signal('system'),
      language: signal(SOURCE_LANGUAGE),
      formatLocales: signal(systemLocales()),
      languages: [{ tag: SOURCE_LANGUAGE, endonym: 'English' }],
      ...overrides,
    },
  };
}

/** Loads the real catalogs for `scopes`, in English by default, and makes a missing key throw. */
export function provideI18nTesting(
  scopes: readonly I18nScope[] = ['common'],
  language: string = SOURCE_LANGUAGE,
): EnvironmentProviders {
  const langs = Object.fromEntries(
    scopes.map((scope) => [
      scope === 'common' ? language : `${scope}/${language}`,
      readCatalog(scope, language),
    ]),
  );
  return makeEnvironmentProviders([
    importProvidersFrom(
      TranslocoTestingModule.forRoot({
        langs,
        preloadLangs: true,
        translocoConfig: {
          availableLangs: [language],
          defaultLang: language,
          reRenderOnLangChange: true,
          prodMode: false,
        },
      }),
    ),
    provideIcuTranspiler(),
    provideTranslocoMissingHandler(ThrowingMissingHandler),
  ]);
}
