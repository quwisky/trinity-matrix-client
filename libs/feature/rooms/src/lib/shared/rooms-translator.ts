import { computed, inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';
import type { I18nScope } from '@trinity/runtime/i18n';

export type RoomsTranslate = (
  key: string,
  params?: Readonly<Record<string, unknown>>,
) => string;

/**
 * Translates keys of `scope` inside a `computed`: the function changes once the scope
 * has loaded and on every language change, and returns '' until the scope has loaded.
 * Call it in an injection context.
 */
export function roomsTranslator(
  scope: I18nScope = 'rooms',
): Signal<RoomsTranslate> {
  const transloco = inject(TranslocoService);
  const catalog = toSignal(transloco.selectTranslation(scope));
  return computed<RoomsTranslate>(() =>
    catalog() ? (key, params) => transloco.translate(key, params) : () => '',
  );
}

/**
 * Translates keys at the moment of the call, for toasts and dialogs raised from the shell
 * and the timeline, which the route loads the scopes for. Call it in an injection context.
 */
export function injectRoomsTranslate(): RoomsTranslate {
  const transloco = inject(TranslocoService);
  return (key, params) => transloco.translate(key, params);
}
