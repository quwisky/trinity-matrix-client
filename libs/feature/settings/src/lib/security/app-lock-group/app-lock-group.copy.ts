import {
  LOCK_AFTER_CHOICES,
  type AppLockCommandOutcome,
  type AppLockPinState,
  type LockAfter,
  type NotificationText,
} from '@trinity/data-access/app-lock';
import type {
  HostPresenceBiometry,
  HostSystemPresence,
} from '@trinity/runtime/host';
import type { SettingsTranslate } from '../../shared/settings-translator';
import type { AppLockChoice } from './app-lock-choice-sheet.component';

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

/** What unlocks the app; `method` is null where the PIN is the only way. */
export function switchDescription(
  text: SettingsTranslate,
  enabled: boolean,
  method: string | null,
  appName: string,
): string {
  if (method) {
    return enabled
      ? text('settings.security.appLock.switchMethodOn', { method, appName })
      : text('settings.security.appLock.switchMethodOff', { method, appName });
  }
  return enabled
    ? text('settings.security.appLock.switchPinOn', { appName })
    : text('settings.security.appLock.switchPinOff', { appName });
}

export function pinUnreadableNote(
  text: SettingsTranslate,
  method: string | null,
  appName: string,
): string {
  return method
    ? text('settings.security.appLock.pinUnreadableMethod', { method, appName })
    : text('settings.security.appLock.pinUnreadable', { appName });
}

export function lockAfterChoices(
  text: SettingsTranslate,
): readonly AppLockChoice<LockAfter>[] {
  return LOCK_AFTER_CHOICES.map((value) => ({
    value,
    label: text(`settings.security.appLock.lockAfterOption.${value}`),
    testId: `app-lock-after-${value}`,
  }));
}

export function notificationTextChoices(
  text: SettingsTranslate,
): readonly AppLockChoice<NotificationText>[] {
  return [
    {
      value: 'show',
      label: text('settings.security.appLock.notificationText.show'),
      description: text(
        'settings.security.appLock.notificationText.showDescription',
      ),
      testId: 'app-lock-text-show',
    },
    {
      value: 'hide-on-lock-screen',
      label: text('settings.security.appLock.notificationText.lockScreen'),
      description: text(
        'settings.security.appLock.notificationText.lockScreenDescription',
      ),
      testId: 'app-lock-text-lock-screen',
    },
    {
      value: 'always-hide',
      label: text('settings.security.appLock.notificationText.alwaysHide'),
      description: text(
        'settings.security.appLock.notificationText.alwaysHideDescription',
      ),
      testId: 'app-lock-text-always',
    },
  ];
}

/** The label of the stored value, for its row. */
export function choiceLabel<T extends string>(
  choices: readonly AppLockChoice<T>[],
  stored: T,
): string {
  return choices.find(({ value }) => value === stored)?.label ?? '';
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
