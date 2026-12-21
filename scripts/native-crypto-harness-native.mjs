/**
 * The native device of the native crypto harness (native-crypto-harness.mjs): the crate's CLI
 * behind the interface the WASM device has, and the answer shapes both devices share.
 */
import * as wasm from '@matrix-org/matrix-sdk-crypto-wasm';

const decryptionSettings = {
  sender_device_trust_requirement: wasm.TrustRequirement.Untrusted,
};

/**
 * Events grouped by type, each type in arrival order, so the comparison holds only what is
 * guaranteed. Within a type the order is fixed on both sides: WASM awaits each callback before
 * the next item of its stream, and native queues a stream's items in order. Across types
 * nothing is: WASM runs each callback registration on its own promise chain, so native's queue
 * order between types is not compared.
 */
export const byType = (response) => {
  const events = response.result?.events;
  if (events) {
    const types = [...new Set(events.map(({ type }) => type))].sort();
    response.result.events = types.flatMap((type) =>
      events.filter((event) => event.type === type),
    );
  }
  return response;
};

/** Drops `undefined` fields, as the native JSON leaves them out. */
export const defined = (value) => JSON.parse(JSON.stringify(value));

export const nativeDevice = async (cli, userId, deviceId, init = {}) => {
  const respond = (method, params = {}) =>
    cli.call({ method, userId, deviceId, params });
  const call = async (method, params) => {
    const response = await respond(method, params);
    if (response.error)
      throw new Error(`${method}: ${JSON.stringify(response.error)}`);
    return response.result;
  };
  const description = await call('init', init);
  let closed = false;
  return {
    kind: 'native',
    userId,
    deviceId,
    identityKeys: description.identityKeys,
    description,
    respond,
    outgoingRequests: () => call('outgoingRequests'),
    // The whole answer, so a comparison of it counts (scripts/native-crypto-harness.mjs).
    markRequestAsSent: async (requestId, requestType, response) => {
      const answer = await respond('markRequestAsSent', {
        requestId,
        requestType,
        response,
      });
      if (answer.error)
        throw new Error(`markRequestAsSent: ${JSON.stringify(answer.error)}`);
      return answer;
    },
    receiveSyncChanges: (toDeviceEvents, oneTimeKeysCounts) =>
      call('receiveSyncChanges', {
        toDeviceEvents,
        changedDevices: { changed: [], left: [] },
        oneTimeKeysCounts,
        unusedFallbackKeys: [],
      }),
    receiveSyncChangesMsc4186: (toDeviceEvents, oneTimeKeysCounts) =>
      respond('receiveSyncChangesMsc4186', {
        toDeviceEvents,
        changedDevices: { changed: [], left: [] },
        oneTimeKeysCounts,
        unusedFallbackKeys: [],
      }),
    updateTrackedUsers: (users) => call('updateTrackedUsers', { users }),
    getMissingSessions: (users) => call('getMissingSessions', { users }),
    shareRoomKey: (roomId, users, sharingStrategy, historyVisibility) =>
      call('shareRoomKey', {
        roomId,
        users,
        encryptionSettings: defined({ sharingStrategy, historyVisibility }),
      }),
    encryptStateEvent: (roomId, eventType, stateKey, content) =>
      respond('encryptStateEvent', { roomId, eventType, stateKey, content }),
    invalidateGroupSession: (roomId) =>
      respond('invalidateGroupSession', { roomId }),
    getRoomSettings: (roomId) => respond('getRoomSettings', { roomId }),
    setRoomSettings: (roomId, roomSettings) =>
      respond('setRoomSettings', { roomId, roomSettings }),
    roomKeyRequestsEnabled: (enabled) =>
      respond('roomKeyRequestsEnabled', defined({ enabled })),
    getSecretsFromInbox: (secretName) =>
      respond('getSecretsFromInbox', { secretName }),
    deleteSecretsFromInbox: (secretName) =>
      respond('deleteSecretsFromInbox', { secretName }),
    pushSecretToVerifiedDevices: (secretName) =>
      respond('pushSecretToVerifiedDevices', { secretName }),
    exportSecretsBundle: () => respond('exportSecretsBundle'),
    importSecretsBundle: (bundle) => respond('importSecretsBundle', { bundle }),
    buildRoomKeyBundle: (roomId) => respond('buildRoomKeyBundle', { roomId }),
    shareRoomKeyBundleData: (user, roomId, url, info, sharingStrategy) =>
      respond(
        'shareRoomKeyBundleData',
        defined({
          userId: user,
          roomId,
          url,
          mediaEncryptionInfo: info,
          sharingStrategy,
        }),
      ),
    getReceivedRoomKeyBundleData: (roomId, inviter) =>
      respond('getReceivedRoomKeyBundleData', { roomId, inviter }),
    // The shim passes the fields of the bundle data it was handed.
    receiveRoomKeyBundle: (data, encryptedBundle) =>
      respond('receiveRoomKeyBundle', {
        roomId: data.roomId,
        inviter: data.senderUser,
        url: data.url,
        encryptedBundle,
      }),
    getPendingKeyBundleDetailsForRoom: (roomId) =>
      respond('getPendingKeyBundleDetailsForRoom', { roomId }),
    getAllRoomsPendingKeyBundles: () => respond('getAllRoomsPendingKeyBundles'),
    storeRoomPendingKeyBundle: (roomId, inviter) =>
      respond('storeRoomPendingKeyBundle', { roomId, inviter }),
    clearRoomPendingKeyBundle: (roomId) =>
      respond('clearRoomPendingKeyBundle', { roomId }),
    hasDownloadedAllRoomKeys: (roomId) =>
      respond('hasDownloadedAllRoomKeys', { roomId }),
    setHasDownloadedAllRoomKeys: (roomId) =>
      respond('setHasDownloadedAllRoomKeys', { roomId }),
    createDehydratedDevice: (initialDeviceDisplayName, dehydratedDeviceKey) =>
      respond('createDehydratedDevice', {
        initialDeviceDisplayName,
        dehydratedDeviceKey,
      }),
    getDehydratedDeviceKey: () => respond('getDehydratedDeviceKey'),
    saveDehydratedDeviceKey: (dehydratedDeviceKey) =>
      respond('saveDehydratedDeviceKey', { dehydratedDeviceKey }),
    rehydrateDevice: (dehydratedDeviceKey, id, deviceData) =>
      respond('rehydrateDevice', {
        dehydratedDeviceKey,
        deviceId: id,
        deviceData,
      }),
    receiveRehydratedEvents: (id, toDeviceEvents) =>
      respond('receiveRehydratedEvents', { deviceId: id, toDeviceEvents }),
    dropRehydratedDevice: (id) =>
      respond('dropRehydratedDevice', { deviceId: id }),
    encryptRoomEvent: (roomId, eventType, content) =>
      call('encryptRoomEvent', { roomId, eventType, content }),
    decryptRoomEvent: (event, roomId) =>
      respond('decryptRoomEvent', { event, roomId, decryptionSettings }),
    getRoomEventEncryptionInfo: (event, roomId) =>
      respond('getRoomEventEncryptionInfo', { event, roomId }),
    pollEvents: async () => byType(await respond('pollEvents')),
    exportRoomKeys: () => respond('exportRoomKeys'),
    importExportedRoomKeys: (exportedRoomKeys) =>
      respond('importExportedRoomKeys', { exportedRoomKeys }),
    importBackedUpRoomKeys: (backedUpRoomKeys, backupVersion) =>
      respond('importBackedUpRoomKeys', { backedUpRoomKeys, backupVersion }),
    roomKeyCounts: () => respond('roomKeyCounts'),
    backupRoomKeys: () => respond('backupRoomKeys'),
    getBackupKeys: () => respond('getBackupKeys'),
    saveBackupDecryptionKey: (decryptionKeyBase64, version) =>
      respond('saveBackupDecryptionKey', { decryptionKeyBase64, version }),
    enableBackupV1: (publicKeyBase64, version) =>
      respond('enableBackupV1', { publicKeyBase64, version }),
    disableBackup: () => respond('disableBackup'),
    isBackupEnabled: () => respond('isBackupEnabled'),
    verifyBackup: (backupInfo) => respond('verifyBackup', { backupInfo }),
    sign: (message) => respond('sign', { message }),
    trackedUsers: () => respond('trackedUsers'),
    markAllTrackedUsersAsDirty: () => respond('markAllTrackedUsersAsDirty'),
    queryKeysForUsers: (users) => respond('queryKeysForUsers', { users }),
    getDevice: (user, id) =>
      respond('getDevice', { userId: user, deviceId: id }),
    // Native answers in no order, WASM sorted below: the shim keys them by device ID.
    getUserDevices: async (user) => {
      const answer = await respond('getUserDevices', { userId: user });
      answer.result?.sort((a, b) => a.deviceId.localeCompare(b.deviceId));
      return answer;
    },
    getIdentity: (user) => respond('getIdentity', { userId: user }),
    setLocalTrust: (user, id, localState) =>
      respond('setLocalTrust', { userId: user, deviceId: id, localState }),
    verifyDevice: (user, id) =>
      respond('verifyDevice', { userId: user, deviceId: id }),
    encryptToDeviceEvent: (user, id, eventType, content) =>
      respond('encryptToDeviceEvent', {
        userId: user,
        deviceId: id,
        eventType,
        content,
      }),
    verifyIdentity: (user) => respond('verifyIdentity', { userId: user }),
    withdrawVerification: (user) =>
      respond('withdrawVerification', { userId: user }),
    pinCurrentMasterKey: (user) =>
      respond('pinCurrentMasterKey', { userId: user }),
    resetCrossSigning: () => respond('resetCrossSigning'),
    commitCrossSigningReset: (resetId) =>
      respond('commitCrossSigningReset', { resetId }),
    crossSigningStatus: () => respond('crossSigningStatus'),
    exportCrossSigningKeys: () => respond('exportCrossSigningKeys'),
    importCrossSigningKeys: (keys) => respond('importCrossSigningKeys', keys),
    // Verification: the other user and the flow ID address each object.
    getVerificationRequest: (user, flowId) =>
      respond('getVerificationRequest', { userId: user, flowId }),
    getVerificationRequests: (user) =>
      respond('getVerificationRequests', { userId: user }),
    getVerification: (user, flowId) =>
      respond('getVerification', { userId: user, flowId }),
    receiveVerificationEvent: (event, roomId) =>
      respond('receiveVerificationEvent', { event, roomId }),
    requestDeviceVerification: (user, id, methods, ed25519Key) =>
      respond(
        'requestDeviceVerification',
        defined({ userId: user, deviceId: id, methods, ed25519Key }),
      ),
    requestIdentityVerification: (params) =>
      respond('requestIdentityVerification', defined(params)),
    verificationRequestContent: (user, methods) =>
      respond('verificationRequestContent', defined({ userId: user, methods })),
    acceptVerificationRequest: (user, flowId, methods) =>
      respond(
        'acceptVerificationRequest',
        defined({ userId: user, flowId, methods }),
      ),
    cancelVerificationRequest: (user, flowId) =>
      respond('cancelVerificationRequest', { userId: user, flowId }),
    startSas: (user, flowId) => respond('startSas', { userId: user, flowId }),
    generateQrCode: (user, flowId) =>
      respond('generateQrCode', { userId: user, flowId }),
    scanQrCode: (user, flowId, data) =>
      respond('scanQrCode', { userId: user, flowId, data }),
    acceptSas: (user, flowId) => respond('acceptSas', { userId: user, flowId }),
    confirmSas: (user, flowId, decimals) =>
      respond('confirmSas', defined({ userId: user, flowId, decimals })),
    cancelSas: (user, flowId, code) =>
      respond('cancelSas', defined({ userId: user, flowId, code })),
    cancelQr: (user, flowId, code) =>
      respond('cancelQr', defined({ userId: user, flowId, code })),
    confirmQrScanning: (user, flowId) =>
      respond('confirmQrScanning', { userId: user, flowId }),
    reciprocateQr: (user, flowId) =>
      respond('reciprocateQr', { userId: user, flowId }),
    qrCodeBytes: (user, flowId) =>
      respond('qrCodeBytes', { userId: user, flowId }),
    async close() {
      if (!closed) await call('close');
      closed = true;
    },
  };
};
