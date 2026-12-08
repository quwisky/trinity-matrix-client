import { computed, inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';

/**
 * Translates `settings` scope keys inside a `computed`: the function changes once the scope
 * has loaded and on every language change, and returns '' until the scope has loaded.
 * Call it in an injection context.
 */
export function settingsTranslator(): Signal<(key: string) => string> {
  const transloco = inject(TranslocoService);
  const catalog = toSignal(transloco.selectTranslation('settings'));
  return computed(() =>
    catalog() ? (key: string) => transloco.translate(key) : () => '',
  );
}
