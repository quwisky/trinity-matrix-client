import type { TrustService } from '@trinity/data-access/trust';

type TrustStatus = ReturnType<TrustService['status']>;

export interface SecurityState {
  readonly status: TrustStatus;
  /** Verified here, but only the device holding the identity can set up recovery. */
  readonly setupElsewhere: boolean;
  readonly keyBackupActive: boolean | null;
  readonly deviceVerified: boolean | null;
  /** An older answer is shown because the last check failed. */
  readonly stale: boolean;
}

export type SecurityCardAction = 'set-up' | 'unlock' | 'verify' | 'save-keys';

export type SecurityCardName =
  | 'protected'
  | 'protectedHere'
  | 'noBackup'
  | 'needsSetup'
  | 'setupElsewhere'
  | 'needsRecovery'
  | 'needsVerification'
  | 'unavailable'
  | 'stale';

export interface SecurityCard {
  readonly name: SecurityCardName;
  readonly look: 'ok' | 'attention' | 'unknown';
  readonly action: SecurityCardAction | null;
}

export function securityCard(state: SecurityState): SecurityCard {
  switch (state.status) {
    case 'ready':
      if (state.keyBackupActive === false) {
        return { name: 'noBackup', look: 'attention', action: 'save-keys' };
      }
      return {
        name: state.keyBackupActive === null ? 'protectedHere' : 'protected',
        look: 'ok',
        action: null,
      };
    case 'needs-setup':
      return state.setupElsewhere
        ? { name: 'setupElsewhere', look: 'attention', action: null }
        : { name: 'needsSetup', look: 'attention', action: 'set-up' };
    case 'needs-recovery':
      return { name: 'needsRecovery', look: 'attention', action: 'unlock' };
    case 'needs-verification':
      return { name: 'needsVerification', look: 'attention', action: 'verify' };
    case 'unknown':
      return {
        name: state.stale ? 'stale' : 'unavailable',
        look: 'unknown',
        action: null,
      };
  }
}

export function verificationRow(
  state: SecurityState,
): 'verified' | 'not-verified' | 'unavailable' | 'alternative' {
  switch (state.status) {
    case 'unknown':
      return 'unavailable';
    case 'needs-recovery':
      return verdict(state.deviceVerified, 'alternative');
    case 'ready':
    case 'needs-setup':
    case 'needs-verification':
      return verdict(state.deviceVerified, 'not-verified');
  }
}

function verdict<T extends 'not-verified' | 'alternative'>(
  deviceVerified: boolean | null,
  unverified: T,
): 'verified' | 'unavailable' | T {
  if (deviceVerified === null) {
    return 'unavailable';
  }
  return deviceVerified ? 'verified' : unverified;
}

export type KeyBackupHelp = 'setUp' | 'unlock' | 'elsewhere' | 'saveKeys';

export function keyBackupHelp(state: SecurityState): KeyBackupHelp | null {
  if (state.keyBackupActive !== false) {
    return null;
  }
  // Checked before the status: setting up here would replace the identity held elsewhere.
  if (state.setupElsewhere || state.status === 'needs-verification') {
    return 'elsewhere';
  }
  switch (state.status) {
    case 'needs-setup':
      return 'setUp';
    case 'needs-recovery':
      return 'unlock';
    case 'ready':
      return 'saveKeys';
    case 'unknown':
      return null;
  }
}

export function resetRow(status: TrustStatus): 'lost-key' | 'identity' | null {
  switch (status) {
    case 'ready':
    case 'needs-recovery':
      return 'lost-key';
    case 'needs-setup':
    case 'needs-verification':
      return 'identity';
    case 'unknown':
      return null;
  }
}
