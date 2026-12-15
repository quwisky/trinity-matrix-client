import type { BrowserWindow, SystemPreferences } from 'electron';
import { windowsHelloDriver, type WindowsHelloAddon } from './windows-hello';

export type SystemPresenceUnavailableReason =
  | 'not-supported'
  | 'not-configured'
  | 'disabled-by-policy'
  | 'windows-version'
  | 'addon-unavailable';

export type SystemPresence =
  | {
      readonly kind: 'available';
      readonly biometry: 'touch-id' | 'windows-hello';
    }
  | {
      readonly kind: 'unavailable';
      readonly reason: SystemPresenceUnavailableReason;
    };

export type PresenceOutcome =
  | { readonly kind: 'verified' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'locked-out' }
  | {
      readonly kind: 'unavailable';
      readonly reason: SystemPresenceUnavailableReason;
    }
  | {
      readonly kind: 'rejected';
      readonly diagnostic: { readonly code: string };
    };

/** The OS prompt that proves the person at the computer is its owner. */
export interface SystemPresenceDriver {
  support(): Promise<SystemPresence>;
  verify(
    reason: string,
    window: BrowserWindow | null,
  ): Promise<PresenceOutcome>;
}

export interface SystemPresenceDeps {
  readonly systemPreferences: Pick<
    SystemPreferences,
    'canPromptTouchID' | 'promptTouchID'
  >;
  /** Windows only: the loaded addon, or null when it is missing or broken. */
  readonly windowsHello?: WindowsHelloAddon | null;
  /** Windows only: the OS build number (Hello needs 22000, Windows 11). */
  readonly windowsBuild?: number;
}

/** The prompt's reason, shown by the OS: 1–120 characters once cleaned and trimmed. */
export const MAX_PRESENCE_REASON_LENGTH = 120;

// C0 and C1 controls, direction marks, embeddings, overrides and isolates: none may reach
// the system sheet, where text is shown with the OS's authority.
const UNSAFE_REASON_CHARACTERS =
  /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export function presenceReason(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const reason = raw.replace(UNSAFE_REASON_CHARACTERS, '').trim();
  return reason.length > 0 && reason.length <= MAX_PRESENCE_REASON_LENGTH
    ? reason
    : null;
}

/**
 * macOS shows the reason as "<App> is trying to <reason>", so "Unlock Trinity Next" must read
 * "unlock Trinity Next" there. Only the first letter changes: the app's name keeps its case.
 * The renderer sends a Mac the English reason for this reason, whatever the app's language.
 */
export function touchIdReason(reason: string): string {
  return reason.charAt(0).toLowerCase() + reason.slice(1);
}

/**
 * macOS Touch ID. Electron's prompt evaluates user presence, so the sheet also offers the
 * Mac's password. It rejects for a cancel and for a failed match alike, and macOS throttles
 * failures itself, so a rejection is `cancelled` and never feeds Trinity's delay.
 */
export function touchIdDriver(
  prefs: SystemPresenceDeps['systemPreferences'],
): SystemPresenceDriver {
  return {
    async support() {
      return prefs.canPromptTouchID()
        ? { kind: 'available', biometry: 'touch-id' }
        : { kind: 'unavailable', reason: 'not-supported' };
    },
    async verify(reason) {
      if (!prefs.canPromptTouchID()) {
        return { kind: 'unavailable', reason: 'not-supported' };
      }
      try {
        await prefs.promptTouchID(touchIdReason(reason));
        return { kind: 'verified' };
      } catch {
        return { kind: 'cancelled' };
      }
    },
  };
}

/** No system prompt: the Trinity PIN is App lock's only method here. */
export const NO_SYSTEM_PRESENCE: SystemPresenceDriver = {
  support: async () => ({ kind: 'unavailable', reason: 'not-supported' }),
  verify: async () => ({ kind: 'unavailable', reason: 'not-supported' }),
};

export function systemPresenceDriver(
  platform: NodeJS.Platform,
  deps: SystemPresenceDeps,
): SystemPresenceDriver {
  switch (platform) {
    case 'darwin':
      return touchIdDriver(deps.systemPreferences);
    case 'win32':
      return windowsHelloDriver(
        deps.windowsHello ?? null,
        deps.windowsBuild ?? 0,
      );
    default:
      return NO_SYSTEM_PRESENCE;
  }
}
