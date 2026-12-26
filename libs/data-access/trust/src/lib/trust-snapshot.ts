import type {
  TrustCryptoApi,
  TrustMatrixClient,
} from '@trinity/data-access/matrix-client';
import { withTimeout } from './recovery-reset';
import type { TrustHealthSnapshot } from './trust-health.service';

/**
 * One coherent read of an Account's authoritative crypto state, usable for any live
 * Account (the active-Account projection and the per-Account summaries share it).
 *
 * `needs-verification`: the Account has a cross-signing identity that another client
 * published, no secret storage, and this device neither holds the private keys nor is
 * verified. First-device setup there would replace the identity (bootstrap creates new keys
 * when none are available locally or in 4S), so it must be offered verification instead.
 *
 * `identityElsewhere` carries the same local check for a device that IS verified: one
 * verified through another device on an Account without 4S has not been seen to receive
 * the private keys (matrix-js-sdk's JS layer never calls `requestMissingSecretsIfNeeded`;
 * whether the Rust crypto requests them on its own is not confirmed), so it reads
 * `needs-setup` while only the holding device can set up recovery.
 */
export async function readTrustSnapshot(
  client: TrustMatrixClient,
  crypto: TrustCryptoApi,
): Promise<TrustHealthSnapshot> {
  const [
    crossSigningReady,
    secretStorageReady,
    backupVersion,
    defaultKeyId,
    crossSigning,
  ] = await Promise.all([
    crypto.isCrossSigningReady(),
    crypto.isSecretStorageReady(),
    crypto.getActiveSessionBackupVersion(),
    client.secretStorage.getDefaultKeyId(),
    crypto.getCrossSigningStatus(),
  ]);
  const thisDeviceVerified = await readThisDeviceVerified(client, crypto);
  // The SDK's two checks can pass on a device whose signature never reached the homeserver, or
  // that never got the key to the backup. The recovery key supplies both.
  const ready =
    crossSigningReady &&
    secretStorageReady &&
    thisDeviceVerified &&
    (backupVersion === null || (await opensActiveBackup(crypto)));
  // Only asked where there is no recovery: with secret storage the privates are
  // reachable through the recovery key, and a ready device needs nothing.
  const identityElsewhere =
    !ready &&
    !defaultKeyId &&
    identityHeldElsewhere(crossSigning, crossSigningReady);
  const status: TrustHealthSnapshot['status'] = ready
    ? 'ready'
    : defaultKeyId
      ? 'needs-recovery'
      : !thisDeviceVerified && identityElsewhere
        ? 'needs-verification'
        : 'needs-setup';
  return {
    keyBackupActive: backupVersion !== null,
    thisDeviceVerified,
    identityElsewhere,
    canSignUsers: crossSigning.privateKeysCachedLocally.userSigningKey,
    recoveryHoldsKeys: crossSigning.privateKeysInSecretStorage,
    status,
  };
}

/**
 * Whether the key stored on this device opens the backup it is using. The backup can be active
 * without it: the Account's identity signed it, which is enough to add keys, not to read them.
 *
 * Call it only while a backup is active: then the SDK answers from memory, without a request.
 */
async function opensActiveBackup(
  crypto: Pick<TrustCryptoApi, 'getKeyBackupInfo' | 'isKeyBackupTrusted'>,
): Promise<boolean> {
  const info = await crypto.getKeyBackupInfo();
  // Null when a later check failed, which says nothing about the key.
  return !info || (await crypto.isKeyBackupTrusted(info)).matchesDecryptionKey;
}

/**
 * The Account's cross-signing master key as the homeserver publishes it (`/keys/query`),
 * or null when the server has none. Throws when the server cannot be asked.
 *
 * The device's own view cannot answer this. A first setup cancelled before its upload
 * leaves the olm machine holding an identity it created and marked verified, and a key
 * query that returns no master key does not remove it, so `userHasCrossSigningKeys`,
 * `getCrossSigningStatus` and `isCrossSigningReady` all report that identity.
 */
export async function readPublishedMasterKey(
  client: Pick<TrustMatrixClient, 'downloadKeysForUsers' | 'getUserId'>,
): Promise<string | null> {
  const userId = client.getUserId();
  if (!userId) {
    throw new Error('No signed-in user to query cross-signing keys for.');
  }
  const response = await withTimeout(client.downloadKeysForUsers([userId]));
  const keys = response.master_keys?.[userId]?.keys;
  return (keys && Object.values(keys)[0]) || null;
}

/** Whether this device is cross-signed by its own Account's identity. */
export async function readThisDeviceVerified(
  client: Pick<TrustMatrixClient, 'getDeviceId' | 'getUserId'>,
  crypto: Pick<TrustCryptoApi, 'getDeviceVerificationStatus'>,
): Promise<boolean> {
  const deviceId = client.getDeviceId();
  const userId = client.getUserId();
  const deviceStatus =
    userId && deviceId
      ? await crypto.getDeviceVerificationStatus(userId, deviceId)
      : null;
  return deviceStatus?.crossSigningVerified ?? false;
}

/**
 * Whether the Account has a published identity whose private keys this device does not
 * hold. A purely local read: right after sign-in the own identity may not have been
 * downloaded yet, so destructive callers must also ask the server (see `TrustService.setUp`).
 *
 * `status` and `crossSigningReady` are this device's `getCrossSigningStatus()` and
 * `isCrossSigningReady()`, passed in because the snapshot has already read them.
 */
export function identityHeldElsewhere(
  status: Awaited<ReturnType<TrustCryptoApi['getCrossSigningStatus']>>,
  crossSigningReady: boolean,
): boolean {
  return (
    status.publicKeysOnDevice &&
    !holdsCrossSigningIdentity(status, crossSigningReady)
  );
}

/**
 * Whether this device holds the Account's cross-signing identity: all three private keys
 * cached locally, and those keys matching the published identity.
 *
 * Holding three privates is not enough. `resetCrossSigning` rotates them in the olm
 * machine before it uploads anything, so a reset cancelled at the password prompt leaves
 * a device with a full set nobody published. Counting those as the identity would offer
 * setup here, and setup would then store the unpublished seeds in secret storage: a
 * recovery key that can never verify a device.
 *
 * `crossSigningReady` (`isCrossSigningReady()`) supplies the match. With the privates
 * cached it reduces to `identity.isVerified()`, the same test `getCrossSigningKeyId` uses
 * to detect "both public and private keys, but they don't match". It is not enough on its
 * own: until the next own-key query, the olm machine keeps the rotated identity it created
 * locally and marks it verified, so stranded privates can still read as held. The query
 * itself closes that window: matrix-sdk-crypto replaces the local identity with the
 * published one and clears private keys that differ from it. `assertNoIdentityElsewhere`
 * therefore asks the server before it calls this, and `abandonReset` re-queries for the
 * same reason. `hasStrandedCrossSigning` relies on the same distinction.
 */
export function holdsCrossSigningIdentity(
  status: Awaited<ReturnType<TrustCryptoApi['getCrossSigningStatus']>>,
  crossSigningReady: boolean,
): boolean {
  const cached = status.privateKeysCachedLocally;
  return (
    crossSigningReady &&
    cached.masterKey &&
    cached.selfSigningKey &&
    cached.userSigningKey
  );
}
