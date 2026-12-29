import { computed, inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';
import type { MatrixRequestFailureTranslate } from '@trinity/util/matrix';

/**
 * Translates `serverAdmin` scope keys inside a `computed`: the function changes on every
 * language change, and returns '' until the scope has loaded. Call it in an injection context.
 */
export function serverAdminTranslator(): Signal<MatrixRequestFailureTranslate> {
  const transloco = inject(TranslocoService);
  const catalog = toSignal(transloco.selectTranslation('serverAdmin'));
  return computed<MatrixRequestFailureTranslate>(() =>
    catalog() ? (key, params) => transloco.translate(key, params) : () => '',
  );
}
