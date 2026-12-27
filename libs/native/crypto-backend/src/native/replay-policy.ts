// What the machine stand-in (machine.ts) does with a call the crate failed: reload and replay,
// wait and retry, or give the machine up.

/**
 * The crate dropped the machine (a panic, a sync input its store could not save, or a call after
 * either): `init` reloads it from the store.
 */
export const DROPPED = new Set(['Panic', 'UnknownMachine']);

/**
 * Calls replayed once on the reloaded machine after the crate dropped it. Their answer never
 * reached JavaScript, so nothing they produced (a request, a ciphertext) was used; each one only
 * reads, or sets state to the same value again. A replayed sync input is safe too: what the store
 * kept is kept, an Olm message it already decrypted comes back as undecryptable without harm
 * (scripts/native-crypto-replay.test.mjs), and one-time key counts and device lists are absolute.
 * Not replayed: calls whose half-done effect a replay could apply twice or wrongly —
 * `markRequestAsSent` (the sent request belonged to the dropped machine; the reloaded one builds
 * it again), `shareRoomKey`, `encryptRoomEvent`, `encryptStateEvent` and `invalidateGroupSession`
 * (session state; matrix-js-sdk retries the send), `encryptToDeviceEvent` (the same, for an
 * Olm session), `commitCrossSigningReset` (the reload dropped the reset it stores;
 * matrix-js-sdk's reset fails and is run again) — and `close`.
 */
export const REPLAYABLE = new Set([
  'receiveSyncChanges',
  'receiveSyncChangesMsc4186',
  'outgoingRequests',
  'updateTrackedUsers',
  'trackedUsers',
  'markAllTrackedUsersAsDirty',
  'getMissingSessions',
  'usersWithoutDevices',
  'queryKeysForUsers',
  'decryptRoomEvent',
  'getRoomEventEncryptionInfo',
  'getRoomSettings',
  'setRoomSettings',
  'getIdentity',
  'isBackupEnabled',
  'getSecretsFromInbox',
  'deleteSecretsFromInbox',
  'getAllRoomsPendingKeyBundles',
  'getPendingKeyBundleDetailsForRoom',
  'storeRoomPendingKeyBundle',
  'clearRoomPendingKeyBundle',
  'getReceivedRoomKeyBundleData',
  'roomKeyRequestsEnabled',
  // Reads of devices, identities, keys and backup state.
  'getDevice',
  'getUserDevices',
  'crossSigningStatus',
  'exportCrossSigningKeys',
  'exportRoomKeys',
  'roomKeyCounts',
  'getBackupKeys',
  'verifyBackup',
  // Deterministic, nothing sent: an ed25519 signature of the same message.
  'sign',
  'verifyDevice',
  'verifyIdentity',
  // Set state to an absolute value; the trust calls carry the key their object was read with.
  'setLocalTrust',
  'withdrawVerification',
  'pinCurrentMasterKey',
  'importCrossSigningKeys',
  'saveBackupDecryptionKey',
  'enableBackupV1',
  'disableBackup',
  // Nothing sent yet: the reloaded machine builds the request again.
  'backupRoomKeys',
  // Queues the pushes in memory only (upstream's gossip queue), which the drop discarded, so the
  // replay queues each push once.
  'pushSecretToVerifiedDevices',
  // Keys already imported are skipped (the replay reports fewer new ones).
  'importExportedRoomKeys',
  'importBackedUpRoomKeys',
  'importSecretsBundle',
  'receiveRoomKeyBundle',
  // Verification reads; a reload drops every flow (the registry is cleared), so a replay finds
  // none. Calls that send or advance a flow are not replayed: requesting, accepting, starting,
  // scanning, confirming, cancelling and an in-room verification event.
  'getVerificationRequest',
  'getVerificationRequests',
  'getVerification',
  'qrCodeBytes',
  'verificationRequestContent',
  // Reads, absolute setters, and calls whose result never reached JavaScript: the bundle and the
  // dehydrated device a replay builds again were never uploaded, and a rehydration is held in
  // memory only. Not replayed: `shareRoomKeyBundleData` (Olm encryption, as the encrypt calls)
  // and `receiveRehydratedEvents` (the reload dropped the rehydrated device it needs).
  'exportSecretsBundle',
  'buildRoomKeyBundle',
  'hasDownloadedAllRoomKeys',
  'setHasDownloadedAllRoomKeys',
  'createDehydratedDevice',
  'getDehydratedDeviceKey',
  'saveDehydratedDeviceKey',
  'rehydrateDevice',
  'dropRehydratedDevice',
  // New keys held in memory only, and the ones the dropped machine made were never uploaded.
  'resetCrossSigning',
]);

/**
 * Waits before each new try of a call answered `StoreBusy`, which the crate returns after waiting
 * 3 seconds for another process's lease and before it starts the call (`OpenMachine::enter` in
 * native/crypto/src/machine.rs), so any call can be sent again.
 */
export const STORE_BUSY_RETRY_MS = [100, 500, 1_000, 2_000, 5_000];

/**
 * A sync input that failed on these can only be dropped or held: matrix-js-sdk drops a rejected
 * one, so the machine is lost instead. A `StoreError` may come after the input changed the
 * machine's memory, so it is never sent again on the same machine.
 */
export const STORE_FAILURES = new Set(['StoreBusy', 'StoreError']);
