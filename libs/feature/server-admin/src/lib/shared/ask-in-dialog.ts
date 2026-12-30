import type { Type } from '@angular/core';
import type { TrnSurfaceService } from '@trinity/components/overlay';
import { Observable, defer, map, takeUntil } from 'rxjs';

/**
 * Opens a dialog that closes with its answer, for the `confirm$` of an AdminAction; null when it
 * is cancelled. `left$` withdraws it.
 */
export function askInDialog$<T>(
  surfaces: TrnSurfaceService,
  dialog: Type<object>,
  inputs: Record<string, unknown>,
  left$: Observable<void>,
): Observable<T | null> {
  return defer(() => {
    const ref = surfaces.open<T>(dialog, {
      inputs,
      // The second is for a `trn-checkbox`, whose control is an input of its own.
      autoFocus: 'input[data-autofocus], [data-autofocus] input',
    });
    left$.pipe(takeUntil(ref.closed)).subscribe(() => ref.close());
    return ref.closed.pipe(map((answer) => answer ?? null));
  });
}
