import {
  type EnvironmentProviders,
  importProvidersFrom,
  Injectable,
  makeEnvironmentProviders,
} from '@angular/core';
import {
  provideTranslocoMissingHandler,
  type Translation,
  type TranslocoMissingHandler,
  TranslocoTestingModule,
} from '@jsverse/transloco';
import { provideTranslocoMessageformat } from '@jsverse/transloco-messageformat';
import { type I18nScope, SOURCE_LANGUAGE } from '@trinity/runtime/i18n';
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
        },
      }),
    ),
    provideTranslocoMessageformat(),
    provideTranslocoMissingHandler(ThrowingMissingHandler),
  ]);
}
