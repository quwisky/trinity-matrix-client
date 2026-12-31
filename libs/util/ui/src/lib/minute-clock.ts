import { type DestroyRef, type Signal, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { timer } from 'rxjs';

const MINUTE_MS = 60_000;

/** The current time in epoch ms, moving each time the minute turns, until `destroyRef` fires. */
export function minuteClock(destroyRef: DestroyRef): Signal<number> {
  const now = signal(Date.now());
  const untilNextMinute = MINUTE_MS - (Date.now() % MINUTE_MS);
  timer(untilNextMinute, MINUTE_MS)
    .pipe(takeUntilDestroyed(destroyRef))
    .subscribe(() => now.set(Date.now()));
  return now.asReadonly();
}
