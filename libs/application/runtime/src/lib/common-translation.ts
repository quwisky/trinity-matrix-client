import { inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';
import { catchError, defaultIfEmpty, map, of, switchMap } from 'rxjs';

export type CommonTranslate = (
  key: string,
  params?: Readonly<Record<string, unknown>>,
) => string;

/**
 * Translates `common` keys without withholding anything, for what must show at once: the
 * startup and recovery screens, the lock screen, the title row. Called in a template or a
 * `computed` it reads a signal, so the text follows the file's load and a language change.
 * Until the file has loaded, or when it cannot load, a key reads in the English the app
 * bundles (`commonEnglish` of `provideTrinityI18n`). Call it in an injection context.
 */
export function commonTranslator(): CommonTranslate {
  const transloco = inject(TranslocoService);
  const loaded = toSignal(
    transloco.langChanges$.pipe(
      switchMap((language) =>
        transloco.load(language).pipe(
          defaultIfEmpty(null),
          catchError(() => of(null)),
          map(() => ({})),
        ),
      ),
    ),
  );
  return (key, params) => {
    loaded();
    return transloco.translate(key, params);
  };
}
