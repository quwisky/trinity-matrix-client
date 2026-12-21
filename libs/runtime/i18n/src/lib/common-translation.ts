import { Injectable, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';
import { catchError, defaultIfEmpty, map, of, switchMap } from 'rxjs';

export type CommonTranslate = (
  key: string,
  params?: Readonly<Record<string, unknown>>,
) => string;

/** One subscription for the app: every avatar, spinner and dialog asks for a translator. */
@Injectable({ providedIn: 'root' })
class CommonTranslationLoad {
  private readonly transloco = inject(TranslocoService);

  readonly loaded = toSignal(
    this.transloco.langChanges$.pipe(
      switchMap((language) =>
        this.transloco.load(language).pipe(
          defaultIfEmpty(null),
          catchError(() => of(null)),
          map(() => ({})),
        ),
      ),
    ),
  );
}

/**
 * Translates `common` keys without withholding anything, for what must show at once: the
 * startup and recovery screens, the lock screen, the title row. Called in a template or a
 * `computed` it reads a signal, so the text follows the file's load and a language change.
 * Until the file has loaded, or when it cannot load, a key reads in the English the app
 * bundles (`commonEnglish` of `provideTrinityI18n`). Call it in an injection context.
 */
export function commonTranslator(): CommonTranslate {
  const transloco = inject(TranslocoService);
  const { loaded } = inject(CommonTranslationLoad);
  return (key, params) => {
    loaded();
    return transloco.translate(key, params);
  };
}
