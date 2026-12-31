import type { Type } from '@angular/core';
import type { TrnSurfaceService } from '@trinity/components/overlay';
import { Observable, defer, map, takeUntil } from 'rxjs';

/**
 * Opens a dialog that closes with its answer, for the `confirm$` of an AdminAction; null when it
 * is cancelled. `left$` withdraws it. A dialog without a control to start at needs `'dialog'` as
 * its `autoFocus`.
 */
export function askInDialog$<T>(
  surfaces: TrnSurfaceService,
  dialog: Type<object>,
  inputs: Record<string, unknown>,
  left$: Observable<void>,
  // The last two are for a `trn-checkbox` and a `trn-select`, whose control is inside them.
  autoFocus = 'input[data-autofocus], button[data-autofocus], [data-autofocus] input, [data-autofocus] [role="combobox"]',
): Observable<T | null> {
  return defer(() => {
    const ref = surfaces.open<T>(dialog, {
      inputs,
      autoFocus,
    });
    left$.pipe(takeUntil(ref.closed)).subscribe(() => ref.close());
    return ref.closed.pipe(map((answer) => answer ?? null));
  });
}
