import type { Signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { debounceTime } from 'rxjs';

const ANNOUNCE_DELAY_MS = 500;

/**
 * For a live region that reports search results: follows `text` once the typing rests.
 * Call it in an injection context.
 */
export function restedText(text: Signal<string>): Signal<string> {
  return toSignal(toObservable(text).pipe(debounceTime(ANNOUNCE_DELAY_MS)), {
    initialValue: '',
  });
}
