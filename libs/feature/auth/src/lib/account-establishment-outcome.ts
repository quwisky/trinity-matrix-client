import {
  AccountNotOnServerError,
  NewDeviceSignInCancelledError,
  ReauthAccountMismatchError,
  SignInPageNotOpenedError,
  SignInTimedOutError,
  UnacceptableAccountError,
  UnprotectedStorageDeclinedError,
  type SignInOutcome,
} from '@trinity/data-access/auth';
import type { AuthMessage } from './auth-message';

const UNACCEPTABLE_ACCOUNT_KEYS = {
  malformed: 'auth.account.unusable',
  'other-server': 'auth.account.otherServer',
  unconfirmed: 'auth.account.unconfirmed',
} as const satisfies Record<UnacceptableAccountError['reason'], string>;

/** The message for an expected Account Runtime outcome; null when sign-in may continue. */
export function accountEstablishmentError(
  outcome: SignInOutcome,
): AuthMessage | null {
  if (outcome.kind === 'ready' || outcome.kind === 'new-device-required') {
    return null;
  }
  if (outcome.kind === 'transition-in-progress') {
    return { key: 'auth.account.transitionInProgress' };
  }

  switch (outcome.failure) {
    case 'account-already-stored':
      return { key: 'auth.account.alreadyStored' };
    case 'homeserver-mismatch':
      return {
        key: 'auth.account.homeserverMismatch',
        params: {
          accountId: outcome.accountId,
          storedBaseUrl: outcome.storedBaseUrl,
        },
      };
    case 'active-account-required':
      return { key: 'auth.account.activeAccountRequired' };
    case 'local-state-unavailable':
      return { key: 'auth.account.localStateUnavailable' };
    case 'reauthentication-required':
      return { key: 'auth.account.reauthenticationRequired' };
    case 'transient-network':
      return { key: 'auth.account.transientNetwork' };
    case 'crypto-failure':
    case 'crypto-store-unavailable':
      return { key: 'auth.account.cryptoFailure' };
    case 'secure-storage-unavailable':
      return { key: 'auth.account.secureStorageUnavailable' };
    case 'unprotected-storage-declined':
      return { key: 'auth.account.nothingStored' };
    case 'crypto-store-key-lost':
      return { key: 'auth.account.cryptoStoreKeyLost' };
  }
}

/** The message for a sign-in error the auth library names; null for any other error. */
export function knownSignInError(error: unknown): AuthMessage | null {
  if (error instanceof ReauthAccountMismatchError) {
    return {
      key: 'auth.account.reauthMismatch',
      params: {
        actualUserId: error.actualUserId,
        expectedUserId: error.expectedUserId,
      },
    };
  }
  if (error instanceof AccountNotOnServerError) {
    return {
      key: 'auth.account.notOnServer',
      params: { userId: error.userId, serverName: error.serverName },
    };
  }
  if (error instanceof UnacceptableAccountError) {
    return unacceptableAccountMessage(error.reason, error.userId);
  }
  if (error instanceof NewDeviceSignInCancelledError) {
    return {
      key: 'auth.account.newDeviceCancelled',
      params: { userId: error.userId },
    };
  }
  if (error instanceof UnprotectedStorageDeclinedError) {
    return { key: 'auth.account.nothingStored' };
  }
  if (error instanceof SignInPageNotOpenedError) {
    return { key: 'auth.account.signInPageNotOpened' };
  }
  if (error instanceof SignInTimedOutError) {
    return { key: 'auth.account.signInTimedOut' };
  }
  return null;
}

export function unacceptableAccountMessage(
  reason: UnacceptableAccountError['reason'],
  userId: string,
): AuthMessage {
  return { key: UNACCEPTABLE_ACCOUNT_KEYS[reason], params: { userId } };
}

/** Where a sign-in without an error goes; the new-device page waits for the person. */
export function signInDestination(outcome: SignInOutcome): string {
  return outcome.kind === 'new-device-required'
    ? `/login?reauth=${encodeURIComponent(outcome.accountId)}&device=new`
    : '/rooms';
}
