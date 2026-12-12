import { computed, inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';

export type RoomsTranslate = (
  key: string,
  params?: Readonly<Record<string, unknown>>,
) => string;

/**
 * Translates `rooms` scope keys inside a `computed`: the function changes once the scope
 * has loaded and on every language change, and returns '' until the scope has loaded.
 * Call it in an injection context.
 */
export function roomsTranslator(): Signal<RoomsTranslate> {
  const transloco = inject(TranslocoService);
  const catalog = toSignal(transloco.selectTranslation('rooms'));
  return computed<RoomsTranslate>(() =>
    catalog() ? (key, params) => transloco.translate(key, params) : () => '',
  );
}

/**
 * Translates `rooms` scope keys at the moment of the call, for toasts and dialogs raised
 * from the shell, which the route loads the scope for. Call it in an injection context.
 */
export function injectRoomsTranslate(): RoomsTranslate {
  const transloco = inject(TranslocoService);
  return (key, params) => transloco.translate(key, params);
}
