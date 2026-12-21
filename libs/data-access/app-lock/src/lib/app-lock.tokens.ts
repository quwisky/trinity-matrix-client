import { InjectionToken } from '@angular/core';
import { englishPresenceReason, PRESENCE_REASONS } from './app-lock.models';

/** Epoch milliseconds; replaced in tests. */
export const APP_LOCK_CLOCK = new InjectionToken<() => number>(
  'APP_LOCK_CLOCK',
  {
    providedIn: 'root',
    factory: () => Date.now,
  },
);

/**
 * The reason the system prompt shows, in the app's language: the OS displays it. The app
 * provides one that translates; the default is {@link PRESENCE_REASONS}' English.
 */
export const APP_LOCK_PROMPT_REASON = new InjectionToken<
  (kind: keyof typeof PRESENCE_REASONS, appName: string) => string
>('APP_LOCK_PROMPT_REASON', {
  providedIn: 'root',
  factory: () => englishPresenceReason,
});
