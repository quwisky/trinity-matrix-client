import type {
  AppLockCommandOutcome,
  AppLockPinState,
} from '@trinity/data-access/app-lock';
import type {
  HostPresenceBiometry,
  HostSystemPresence,
} from '@trinity/runtime/host';
import type { SettingsTranslate } from '../../shared/settings-translator';

// Copy that names the app takes the running app's name. A message that names the system
// prompt or the change holds one whole sentence per `method` or `change` branch; a branch
// name takes no hyphen, so the functions below turn the value's hyphens into underscores.

/** What a guarded change was trying to do; it names what stayed as it was. */
export type AppLockChange =
  | 'enable'
  | 'disable'
  | 'lock-after'
  | 'notification-text'
  | 'change-pin'
  | 'clear-pin';

export type AppLockFailure = Extract<
  AppLockCommandOutcome,
  { kind: 'failed' }
>['reason'];

/** The `method` branch for the system prompt in a sentence: "Unlock with Face ID". */
export function methodBranch(biometry: HostPresenceBiometry): string {
  return biometry.replaceAll('-', '_');
}

/**
 * The `method` branch for everything the system prompt accepts, for the forgotten-PIN
 * warning: "If you can’t use Face ID or your device passcode and you forget this PIN…".
 * Touch ID's fallback is the host's answer: a passcode on iPhone and iPad, a password on a Mac.
 */
export function warningMethodBranch(
  system: Extract<HostSystemPresence, { kind: 'available' }>,
): string {
  return system.biometry === 'touch-id' && system.fallback !== 'passcode'
    ? 'touch_id_password'
    : methodBranch(system.biometry);
}

/** Why a change didn't happen, and that nothing half-changed. */
export function failureMessage(
  text: SettingsTranslate,
  change: AppLockChange,
  reason: AppLockFailure,
  appName: string,
): string {
  const params = { appName, change: change.replaceAll('-', '_') };
  switch (reason) {
    case 'not-offered':
      return text('settings.security.appLock.failure.notOffered', params);
    case 'not-verified':
      return text('settings.security.appLock.failure.notVerified', params);
    case 'pin-invalid':
      return text('settings.security.appLock.failure.pinInvalid', params);
    case 'pin-not-saved':
      return text('settings.security.appLock.failure.pinNotSaved', params);
    case 'setting-not-saved':
      return text('settings.security.appLock.failure.settingNotSaved', params);
    case 'not-allowed':
      return text('settings.security.appLock.failure.notAllowed', params);
    case 'pin-not-cleared':
      return text('settings.security.appLock.failure.pinNotCleared', params);
    default: {
      const unhandled: never = reason;
      void unhandled;
      return text('settings.security.appLock.failure.other', params);
    }
  }
}

/** A guarded change that needs the PIN while there is no PIN it can check. */
export function noPinToCheckMessage(
  text: SettingsTranslate,
  pinState: Exclude<AppLockPinState, 'ready'>,
  appName: string,
): string {
  switch (pinState) {
    case 'unreadable':
      return text('settings.security.appLock.noPinToCheck.unreadable', {
        appName,
      });
    case 'not-set':
    case 'not-supported':
      return text('settings.security.appLock.noPinToCheck.none', { appName });
    default: {
      const unhandled: never = pinState;
      void unhandled;
      return text('settings.security.appLock.noPinToCheck.other', { appName });
    }
  }
}
