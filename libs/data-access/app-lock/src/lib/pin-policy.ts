// The renderer's copy of the PIN rules, for form validation and wait messages. The hosts'
// verifiers are the authority (electron/src/app-lock-pin.ts, TrinityAppLockCore, the Kotlin
// PinPolicy); all four run native/app-lock/pin-policy-cases.json.

/** Whole string, 4–16 ASCII digits: `[0-9]`, never `\d` or `\p{Nd}`, and no `m` flag. */
export const PIN_PATTERN = /^[0-9]{4,16}$/;
export const PIN_MAX_LENGTH = 16;
/** Setup suggests at least this many digits (the policy allows 4). */
export const PIN_SUGGESTED_LENGTH = 6;

/** Checks the PIN exactly as typed: no trimming and no Unicode normalisation. */
export function isValidPin(pin: string): boolean {
  return PIN_PATTERN.test(pin);
}

const WAITS_FROM_FIFTH = [30, 60, 300, 900] as const;

/** Seconds to wait after `failures` consecutive failed PINs: none before the fifth. */
export function waitSecondsAfter(failures: number): number {
  if (failures < 5) return 0;
  return WAITS_FROM_FIFTH[failures - 5] ?? 3600;
}

/**
 * A remaining wait in its largest unit, rounded up, as the parameters of a translated
 * message. Waits over an hour are possible when the wall clock moved backwards under a
 * wall-clock deadline, so they are counted in hours rather than capped. A wait that is not
 * a finite number reads as the longest single wait, one hour.
 */
export function retryWait(ms: number): {
  readonly unit: 'second' | 'minute' | 'hour';
  readonly count: number;
} {
  if (!Number.isFinite(ms)) return { unit: 'hour', count: 1 };
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return { unit: 'second', count: seconds };
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return { unit: 'minute', count: minutes };
  return { unit: 'hour', count: Math.ceil(minutes / 60) };
}
