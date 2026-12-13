import { computed, inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';
import { catchError, defaultIfEmpty, map, of } from 'rxjs';

/** Translates a `settings` key, with the parameters its message names. */
export type SettingsTranslate = (
  key: string,
  params?: Readonly<Record<string, unknown>>,
) => string;

/**
 * Translates `settings` scope keys inside a `computed`: the function changes once the scope
 * has loaded and on every language change, and returns '' until the scope has loaded.
 * Call it in an injection context. Name a local copy anything but `translate`: the key
 * finder reads a bare `translate('settings.…')` call as a key of the `common` scope.
 */
export function settingsTranslator(): Signal<SettingsTranslate> {
  const transloco = inject(TranslocoService);
  const catalog = toSignal(transloco.selectTranslation('settings'));
  return computed<SettingsTranslate>(() =>
    catalog() ? (key, params) => transloco.translate(key, params) : () => '',
  );
}

/**
 * True once the `settings` scope has first loaded, and from then on: a section rendered
 * before it measures untranslated, shorter rows, so a part deep link scrolls short. A failed
 * load opens the gate too, so the section still renders; with a cached fallback language
 * Transloco reports that failure by completing without a value.
 */
export function settingsScopeLoaded(): Signal<boolean> {
  const transloco = inject(TranslocoService);
  return toSignal(
    transloco.load(`settings/${transloco.getActiveLang()}`).pipe(
      map(() => true),
      defaultIfEmpty(true),
      catchError(() => of(true)),
    ),
    { initialValue: false },
  );
}
