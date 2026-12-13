import type { InstallationResetOutcome } from '@trinity/data-access/accounts';
import type { CoverView } from './app-lock-cover.state';
import type {
  HostPresenceBiometry,
  HostSystemPresenceUnavailableReason,
} from '@trinity/runtime/host';

// The lock screen's words, as `common` translation keys. Copy that names the app takes the
// running app's name as `appName`.

export function unlockLabel(biometry: HostPresenceBiometry): string {
  return `appLock.unlockWith.${biometry}`;
}

export function useMethodLabel(biometry: HostPresenceBiometry): string {
  return `appLock.use.${biometry}`;
}

/** "Forgot PIN?": unlock with the method on offer, then change the PIN. */
export function forgotLine(biometry: HostPresenceBiometry | null): string {
  return `appLock.forgot.${biometry ?? 'unknown'}`;
}

/**
 * Why the system prompt isn't offered, naming the method the cover last saw (`method`), with
 * no OS text. Null where the PIN is simply how this device unlocks: no system prompt here,
 * Windows 10, or none offered since the app started (`method` null). The cover remembers the
 * method across locks until a restart, a crash reload, or the phone's OS ending the app; a
 * method that went away while the app was closed is not named.
 */
export function fallbackLine(
  reason: HostSystemPresenceUnavailableReason,
  method: HostPresenceBiometry | null,
): string | null {
  switch (reason) {
    case 'not-supported':
    case 'windows-version':
      return null;
    case 'locked-out':
      return `appLock.tooManyTries.${method ?? 'unknown'}`;
    case 'addon-unavailable':
      return 'appLock.unavailable.windows-hello';
    case 'no-device-credential':
    case 'not-enrolled':
    case 'not-configured':
    case 'disabled-by-policy':
      return method ? `appLock.unavailable.${method}` : null;
    default: {
      const unhandled: never = reason;
      void unhandled;
      return 'appLock.unavailable.unknown';
    }
  }
}

/** Why "Erase all data on this device" didn't finish, or null once it did. */
export function resetFailure(outcome: InstallationResetOutcome): string | null {
  switch (outcome.kind) {
    case 'ready':
      return null;
    case 'transition-in-progress':
      return 'appLock.reset.inProgress';
    case 'uncertain-cleanup':
      return 'appLock.reset.running';
    case 'partial-cleanup':
      return outcome.issues.some(
        ({ recovery }) => recovery === 'restart-application',
      )
        ? 'appLock.reset.restart'
        : 'appLock.reset.incomplete';
    default: {
      const unhandled: never = outcome;
      void unhandled;
      return 'appLock.reset.incomplete';
    }
  }
}

/** A recovery view's heading; the unlock views say the app is locked instead. */
export function recoveryHeading(view: CoverView): string {
  switch (view) {
    case 'pin-unreadable':
    case 'forgot':
    case 'erase':
    case 'no-pin':
    case 'no-pin-store':
      return `appLock.heading.${view}`;
    case 'system':
    case 'pin':
      return '';
    default: {
      const unhandled: never = view;
      void unhandled;
      return '';
    }
  }
}
