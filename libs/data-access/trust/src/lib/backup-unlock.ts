import { DecryptionKeyDoesNotMatchError } from 'matrix-js-sdk/lib/crypto-api';
import type {
  TrustCryptoApi,
  TrustMatrixClient,
} from '@trinity/data-access/matrix-client';
import { readNewestBackup } from './setup-guards';
import { TrustOperationError } from './trust-operation-error';

/**
 * Load the key to the Account's key backup from secret storage, which must be unlocked.
 *
 * Returns what still keeps older messages locked, or null. It is returned rather than thrown
 * because the rest of the unlock stands and has to be finished first.
 *
 * The homeserver is asked directly: the SDK reports a failed check as "no backup".
 */
export async function unlockKeyBackup(
  client: Pick<TrustMatrixClient, 'http' | 'secretStorage'>,
  crypto: TrustCryptoApi,
): Promise<TrustOperationError | null> {
  try {
    if (!(await readNewestBackup(client))) return null;
    const check = await crypto.checkKeyBackupAndEnable();
    if (!check) return stillLocked();
    if (check.trustInfo.matchesDecryptionKey) return null;
    if (!(await client.secretStorage.get('m.megolm_backup.v1'))) {
      return keyUnusable();
    }
    await crypto.loadSessionBackupPrivateKeyFromSecretStorage();
    // Starts backing up here too; the key is loaded whether or not this check gets through.
    await crypto.checkKeyBackupAndEnable();
    return null;
  } catch (error) {
    return error instanceof DecryptionKeyDoesNotMatchError
      ? keyUnusable()
      : stillLocked();
  }
}

function stillLocked(): TrustOperationError {
  return new TrustOperationError(
    'recover',
    'partial-update',
    'retry',
    'This device is verified, but your older messages are still locked because the key backup could not be reached. Try again.',
    'trust.backupStillLocked',
    true,
  );
}

function keyUnusable(): TrustOperationError {
  return new TrustOperationError(
    'recover',
    'stale-state',
    'verify-another-device',
    'This device is verified, but your recovery key does not open this account’s key backup, so older messages stay locked here. Verify this device again with another device that can read them.',
    'trust.backupKeyUnusable',
    true,
  );
}
