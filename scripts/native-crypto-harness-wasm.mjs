/**
 * The WASM device of the native crypto harness (native-crypto-harness.mjs): the WASM package
 * behind the interface the native device has, answering in the native crate's JSON shapes.
 */
import * as wasm from '@matrix-org/matrix-sdk-crypto-wasm';
import { byType, defined } from './native-crypto-harness-native.mjs';

const REQUEST_FIELDS = [
  'id',
  'type',
  'body',
  'event_type',
  'txn_id',
  'room_id',
  'version',
];
export const plain = (request) =>
  Object.fromEntries(
    REQUEST_FIELDS.filter((field) => request[field] !== undefined).map(
      (field) => [field, request[field]],
    ),
  );

/** The WASM getters, read into the native crate's JSON shapes (native/crypto/README.md). */
export const fromWasm = {
  shield: ({ color, code, message }) => ({ color, code, message }),
  encryptionInfo: (info) => ({
    sender: info.sender.toString(),
    senderDevice: info.senderDevice?.toString(),
    forwarder: info.forwarder?.toString(),
    forwarderDevice: info.forwarderDevice?.toString(),
    senderCurve25519Key: info.senderCurve25519Key,
    senderClaimedEd25519Key: info.senderClaimedEd25519Key,
    shieldState: {
      lax: fromWasm.shield(info.shieldState(false)),
      strict: fromWasm.shield(info.shieldState(true)),
    },
  }),
  decrypted: (decrypted) => ({
    ...fromWasm.encryptionInfo(decrypted),
    event: decrypted.event,
    forwardingCurve25519KeyChain: decrypted.forwardingCurve25519KeyChain,
  }),
  error: (error) =>
    error instanceof wasm.MegolmDecryptionError
      ? {
          code: 'MegolmDecryptionError',
          message: error.description,
          details: {
            code: error.code,
            description: error.description,
            withheldCode: error.withheldCode,
            maybe_withheld: error.maybe_withheld,
          },
        }
      : { code: 'CryptoError', message: String(error.message ?? error) },
  toDevice: (event) => ({
    type: event.type,
    rawEvent: event.rawEvent,
    encryptionInfo: event.encryptionInfo && {
      senderCurve25519Key: event.encryptionInfo.senderCurve25519Key,
      sender: event.encryptionInfo.sender.toString(),
      senderDevice: event.encryptionInfo.senderDevice?.toString(),
      isSenderVerified: event.encryptionInfo.isSenderVerified(),
    },
    utdInfo: event.utdInfo && { reason: event.utdInfo.reason },
  }),
  importResult: (result, lastProgress) => ({
    importedCount: result.importedCount,
    totalCount: result.totalCount,
    keys: Object.fromEntries(
      [...result.keys()].map(([room, senders]) => [
        room,
        Object.fromEntries(
          [...senders].map(([sender, sessions]) => [sender, [...sessions]]),
        ),
      ]),
    ),
    lastProgress,
  }),
  roomKeyInfo: (info) => ({
    algorithm: info.algorithm,
    roomId: info.roomId.toString(),
    senderKey: info.senderKey.toBase64(),
    sessionId: info.sessionId,
  }),
  withheldInfo: (info) => ({
    sender: info.sender.toString(),
    algorithm: info.algorithm,
    withheldCode: info.withheldCode,
    roomId: info.roomId.toString(),
    sessionId: info.sessionId,
  }),
  /** A `Device` snapshot: every getter matrix-js-sdk reads, plus the trust state. */
  device: (device) => ({
    userId: device.userId.toString(),
    deviceId: device.deviceId.toString(),
    displayName: device.displayName,
    keys: Object.fromEntries(
      [...device.keys].map(([id, key]) => [id.toString(), key.toBase64()]),
    ),
    algorithms: device.algorithms,
    signatures: Object.fromEntries(
      Object.keys(JSON.parse(device.signatures.asJSON())).map((signer) => [
        signer,
        Object.fromEntries(
          [...device.signatures.get(new wasm.UserId(signer))].map(
            ([id, maybe]) => [
              id,
              {
                isValid: maybe.isValid(),
                signature: maybe.signature?.toBase64(),
                invalidSignatureSource: maybe.invalidSignatureSource,
              },
            ],
          ),
        ),
      ]),
    ),
    isVerified: device.isVerified(),
    isCrossSigningTrusted: device.isCrossSigningTrusted(),
    isCrossSignedByOwner: device.isCrossSignedByOwner(),
    isLocallyTrusted: device.isLocallyTrusted(),
    isBlacklisted: device.isBlacklisted(),
    localTrustState: device.localTrustState,
    isDeleted: device.isDeleted(),
    isDehydrated: device.isDehydrated,
  }),
  /** An `OwnUserIdentity` or `OtherUserIdentity` snapshot. */
  identity: (identity) => {
    const own = identity instanceof wasm.OwnUserIdentity;
    return {
      kind: own ? 'own' : 'other',
      isVerified: identity.isVerified(),
      wasPreviouslyVerified: identity.wasPreviouslyVerified(),
      hasVerificationViolation: identity.hasVerificationViolation(),
      masterKey: identity.masterKey,
      selfSigningKey: identity.selfSigningKey,
      ...(own
        ? { userSigningKey: identity.userSigningKey }
        : { identityNeedsUserApproval: identity.identityNeedsUserApproval() }),
    };
  },
  cancelInfo: (info) =>
    info && {
      cancelCode: info.cancelCode(),
      reason: info.reason(),
      cancelledbyUs: info.cancelledbyUs(),
    },
  /** A `VerificationRequest` snapshot: every getter, `timeRemainingMillis` as a deadline. */
  verificationRequest: (request) =>
    defined({
      kind: 'request',
      ownUserId: request.ownUserId.toString(),
      otherUserId: request.otherUserId.toString(),
      flowId: request.flowId,
      phase: request.phase(),
      isPassive: request.isPassive(),
      isReady: request.isReady(),
      isDone: request.isDone(),
      isCancelled: request.isCancelled(),
      isSelfVerification: request.isSelfVerification(),
      weStarted: request.weStarted(),
      timedOut: request.timedOut(),
      expiresAtMs: Date.now() + request.timeRemainingMillis(),
      otherDeviceId: request.otherDeviceId?.toString(),
      roomId: request.roomId?.toString(),
      cancelInfo: fromWasm.cancelInfo(request.cancelInfo),
      // The getter throws on a method WASM does not know.
      theirSupportedMethods: (() => {
        try {
          return request.theirSupportedMethods;
        } catch (error) {
          return { throws: String(error.message ?? error) };
        }
      })(),
      ourSupportedMethods: request.ourSupportedMethods,
      verification: fromWasm.verification(request.getVerification()),
    }),
  /** A `Sas` or `Qr` snapshot, or `undefined`. */
  verification: (verification) => {
    if (verification instanceof wasm.Sas) return fromWasm.sas(verification);
    if (verification instanceof wasm.Qr) return fromWasm.qr(verification);
    return undefined;
  },
  sas: (sas) =>
    defined({
      kind: 'sas',
      userId: sas.userId.toString(),
      deviceId: sas.deviceId.toString(),
      otherUserId: sas.otherUserId.toString(),
      otherDeviceId: sas.otherDeviceId.toString(),
      flowId: sas.flowId,
      supportsEmoji: sas.supportsEmoji(),
      startedFromRequest: sas.startedFromRequest(),
      isSelfVerification: sas.isSelfVerification(),
      haveWeConfirmed: sas.haveWeConfirmed(),
      hasBeenAccepted: sas.hasBeenAccepted(),
      weStarted: sas.weStarted(),
      timedOut: sas.timedOut(),
      canBePresented: sas.canBePresented(),
      isDone: sas.isDone(),
      isCancelled: sas.isCancelled(),
      roomId: sas.roomId?.toString(),
      cancelInfo: fromWasm.cancelInfo(sas.cancelInfo()),
      emoji: sas
        .emoji()
        ?.map(({ symbol, description }) => ({ symbol, description })),
      emojiIndex: sas.emojiIndex() && [...sas.emojiIndex()],
      decimals: sas.decimals() && [...sas.decimals()],
    }),
  qr: (qr) =>
    defined({
      kind: 'qr',
      state: qr.state(),
      hasBeenScanned: qr.hasBeenScanned(),
      hasBeenConfirmed: qr.hasBeenConfirmed(),
      userId: qr.userId.toString(),
      otherUserId: qr.otherUserId.toString(),
      otherDeviceId: qr.otherDeviceId.toString(),
      weStarted: qr.weStarted(),
      isDone: qr.isDone(),
      isCancelled: qr.isCancelled(),
      isSelfVerification: qr.isSelfVerification(),
      reciprocated: qr.reciprocated(),
      flowId: qr.flowId,
      roomId: qr.roomId?.toString(),
      cancelInfo: fromWasm.cancelInfo(qr.cancelInfo()),
    }),
  /** An outgoing verification request (`ToDeviceRequest` or `RoomMessageRequest`), or null. */
  outgoing: (request) => (request ? plain(request) : null),
  pendingBundle: (details) => ({
    roomId: details.roomId.toString(),
    inviterId: details.inviterId.toString(),
    inviteAcceptedAtMillis: details.inviteAcceptedAtMillis,
  }),
  crossSigningStatus: ({ hasMaster, hasSelfSigning, hasUserSigning }) => ({
    hasMaster,
    hasSelfSigning,
    hasUserSigning,
  }),
  /** `{ result }` or `{ error }`, as a native call answers. */
  async response(run, map = (result) => result ?? null) {
    try {
      return defined({ result: map(await run()) });
    } catch (error) {
      return defined({ error: fromWasm.error(error) });
    }
  },
};

export const wasmDevice = async (userId, deviceId) => {
  const machine = await wasm.OlmMachine.initialize(
    new wasm.UserId(userId),
    new wasm.DeviceId(deviceId),
  );
  const users = (list) => list.map((user) => new wasm.UserId(user));
  const room = (roomId) => new wasm.RoomId(roomId);
  // The callbacks stand in for the native queue.
  const events = [];
  machine.registerRoomKeyUpdatedCallback(async (infos) => {
    events.push({
      type: 'roomKeysReceived',
      keys: infos.map(fromWasm.roomKeyInfo),
    });
  });
  machine.registerRoomKeysWithheldCallback(async (infos) => {
    events.push({
      type: 'roomKeysWithheld',
      keys: infos.map(fromWasm.withheldInfo),
    });
  });
  machine.registerUserIdentityUpdatedCallback(async (userId) => {
    events.push({ type: 'userIdentityUpdated', userId: userId.toString() });
  });
  machine.registerDevicesUpdatedCallback(async (userIds) => {
    events.push({ type: 'devicesUpdated', userIds: [...userIds].sort() });
  });
  // WASM also passes the value, which matrix-js-sdk ignores; the native event has the name only.
  const secretValues = [];
  machine.registerReceiveSecretCallback(async (name, value) => {
    events.push({ type: 'secretReceived', name });
    secretValues.push(value);
  });
  /** The `RehydratedDevice` held, as matrix-js-sdk holds it until `free()`. */
  let rehydrated;
  const dehydrationKey = (base64) =>
    wasm.DehydratedDeviceKey.createKeyFromArray(
      new Uint8Array(Buffer.from(base64, 'base64')),
    );
  const withDehydratedDevices = async (run) => {
    const devices = machine.dehydratedDevices();
    try {
      return await run(devices);
    } finally {
      devices.free();
    }
  };
  // WASM runs change callbacks on its own promise chain, some time after the call. The
  // native crate queues a call's events before it returns: let the callbacks run first, so
  // both see the objects as the call left them.
  const callbacksRun = () => new Promise((done) => setTimeout(done, 0));
  const respond = async (run, map) => {
    const answer = await fromWasm.response(run, map);
    await callbacksRun();
    return answer;
  };
  // WASM's object methods; native resolves the object by its keys on each call.
  const onDevice = async (user, id) => {
    const found = await machine.getDevice(
      new wasm.UserId(user),
      new wasm.DeviceId(id),
    );
    if (!found) throw new Error(`unknown device ${user} ${id}`);
    return found;
  };
  const onIdentity = async (user) => {
    const found = await machine.getIdentity(new wasm.UserId(user));
    if (!found) throw new Error(`unknown identity ${user}`);
    return found;
  };
  // Verification objects as matrix-js-sdk holds them: the request first seen for a flow, and
  // the latest Sas or Qr (matrix-js-sdk switches its verifier when the request changes). Change
  // callbacks follow the native crate's watches: one live callback per object key, replaced
  // when the object is handed out again or its request changes while it holds one, and ended
  // with the object. (A replaced object gets no more events, so nothing else needs ending.)
  /** The `UncommittedCrossSigningReset` objects handed out, by the `resetId` given for each. */
  const resets = [];
  const held = new Map();
  const live = new Map();
  const heldKey = (user, flowId, kind) => `${user}|${flowId}|${kind}`;
  const kindOf = (object) =>
    object instanceof wasm.VerificationRequest
      ? 'request'
      : object instanceof wasm.Sas
        ? 'sas'
        : 'qr';
  const over = (object) => object.isDone() || object.isCancelled();
  const seen = (object) => {
    if (!object) return object;
    const kind = kindOf(object);
    const user = object.otherUserId.toString();
    const flowId = object.flowId;
    const watchKey = `${user}|${flowId}|${kind === 'request'}`;
    if (kind !== 'request' || !held.has(heldKey(user, flowId, kind)))
      held.set(heldKey(user, flowId, kind), object);
    if (over(object)) return object;
    const token = {};
    live.set(watchKey, token);
    object.registerChangesCallback(async () => {
      if (live.get(watchKey) !== token) return;
      if (kind === 'request') {
        events.push({
          type: 'verificationRequestChanged',
          request: fromWasm.verificationRequest(object),
        });
        if (over(object)) {
          live.delete(watchKey);
        } else if (object.getVerification()) {
          seen(object.getVerification());
        }
      } else {
        events.push({
          type: 'verificationChanged',
          verification: fromWasm.verification(object),
        });
        if (over(object)) live.delete(watchKey);
      }
    });
    return object;
  };
  const userIdOf = (user) => new wasm.UserId(user);
  const onRequest = (user, flowId) => {
    const found =
      held.get(heldKey(user, flowId, 'request')) ??
      machine.getVerificationRequest(userIdOf(user), flowId);
    if (!found) throw new Error(`unknown verification request ${flowId}`);
    return seen(found);
  };
  const onVerification = (kind, type) => (user, flowId) => {
    const found =
      held.get(heldKey(user, flowId, kind)) ??
      machine.getVerification(userIdOf(user), flowId);
    if (!(found instanceof type)) throw new Error(`no ${kind} for ${flowId}`);
    return seen(found);
  };
  const onSas = onVerification('sas', wasm.Sas);
  const onQr = onVerification('qr', wasm.Qr);
  const outgoing = fromWasm.outgoing;
  let closed = false;
  return {
    kind: 'wasm',
    userId,
    deviceId,
    machine,
    identityKeys: {
      ed25519: machine.identityKeys.ed25519.toBase64(),
      curve25519: machine.identityKeys.curve25519.toBase64(),
    },
    outgoingRequests: async () => (await machine.outgoingRequests()).map(plain),
    markRequestAsSent: async (id, type, response) => {
      const result = await machine.markRequestAsSent(id, type, response);
      await callbacksRun();
      return { result };
    },
    receiveSyncChanges: async (toDeviceEvents, counts) => {
      const received = await machine.receiveSyncChanges(
        toDeviceEvents,
        new wasm.DeviceLists(),
        new Map(Object.entries(counts)),
        new Set(),
      );
      await callbacksRun();
      return received.map((event) => defined(fromWasm.toDevice(event)));
    },
    receiveSyncChangesMsc4186: (toDeviceEvents, counts) =>
      respond(
        () =>
          machine.receiveSyncChangesMsc4186(
            toDeviceEvents,
            new wasm.DeviceLists(),
            new Map(Object.entries(counts)),
            new Set(),
          ),
        (received) =>
          received.map((event) => defined(fromWasm.toDevice(event))),
      ),
    secretValues,
    updateTrackedUsers: async (list) =>
      (await machine.updateTrackedUsers(users(list))) ?? null,
    getMissingSessions: async (list) => {
      const request = await machine.getMissingSessions(users(list));
      return request ? plain(request) : null;
    },
    shareRoomKey: async (roomId, list, sharingStrategy, historyVisibility) => {
      const settings = new wasm.EncryptionSettings();
      if (historyVisibility !== undefined)
        settings.historyVisibility = historyVisibility;
      if (sharingStrategy) {
        // A constructor name, or a WASM CollectStrategy as matrix-js-sdk builds it.
        settings.sharingStrategy =
          typeof sharingStrategy === 'string'
            ? wasm.CollectStrategy[sharingStrategy]()
            : sharingStrategy;
      }
      return (
        await machine.shareRoomKey(room(roomId), users(list), settings)
      ).map(plain);
    },
    encryptRoomEvent: (roomId, eventType, content) =>
      machine.encryptRoomEvent(room(roomId), eventType, content),
    encryptStateEvent: (roomId, eventType, stateKey, content) =>
      respond(() =>
        machine.encryptStateEvent(room(roomId), eventType, stateKey, content),
      ),
    invalidateGroupSession: (roomId) =>
      respond(() => machine.invalidateGroupSession(room(roomId))),
    getRoomSettings: (roomId) =>
      respond(
        () => machine.getRoomSettings(room(roomId)),
        (settings) =>
          settings
            ? defined({
                algorithm: settings.algorithm,
                encryptStateEvents: settings.encryptStateEvents,
                onlyAllowTrustedDevices: settings.onlyAllowTrustedDevices,
                sessionRotationPeriodMs: settings.sessionRotationPeriodMs,
                sessionRotationPeriodMessages:
                  settings.sessionRotationPeriodMessages,
              })
            : null,
      ),
    setRoomSettings: (roomId, fields) =>
      respond(() => {
        const settings = new wasm.RoomSettings();
        Object.assign(settings, fields);
        return machine.setRoomSettings(room(roomId), settings);
      }),
    roomKeyRequestsEnabled: (enabled) =>
      respond(() => {
        if (enabled !== undefined) machine.roomKeyRequestsEnabled = enabled;
        return machine.roomKeyRequestsEnabled;
      }),
    getSecretsFromInbox: (name) =>
      respond(
        () => machine.getSecretsFromInbox(name),
        (set) => [...set].sort(),
      ),
    deleteSecretsFromInbox: (name) =>
      respond(() => machine.deleteSecretsFromInbox(name)),
    pushSecretToVerifiedDevices: (name) =>
      respond(() => machine.pushSecretToVerifiedDevices(name)),
    exportSecretsBundle: () =>
      respond(
        () => machine.exportSecretsBundle(),
        (bundle) => {
          const json = bundle.to_json();
          bundle.free();
          return json;
        },
      ),
    importSecretsBundle: (json) =>
      respond(() =>
        machine.importSecretsBundle(wasm.SecretsBundle.from_json(json)),
      ),
    buildRoomKeyBundle: (roomId) =>
      respond(
        () => machine.buildRoomKeyBundle(room(roomId)),
        (attachment) =>
          attachment
            ? {
                encryptedData: Buffer.from(attachment.encryptedData).toString(
                  'base64',
                ),
                mediaEncryptionInfo: attachment.mediaEncryptionInfo,
              }
            : null,
      ),
    shareRoomKeyBundleData: (user, roomId, url, info, strategy) =>
      respond(
        () =>
          machine.shareRoomKeyBundleData(
            new wasm.UserId(user),
            room(roomId),
            url,
            info,
            wasm.CollectStrategy[strategy](),
          ),
        (requests) => requests.map(plain),
      ),
    getReceivedRoomKeyBundleData: (roomId, inviter) =>
      respond(
        () =>
          machine.getReceivedRoomKeyBundleData(
            room(roomId),
            new wasm.UserId(inviter),
          ),
        (data) => {
          if (!data) return null;
          const view = {
            senderUser: data.senderUser.toString(),
            roomId: data.roomId.toString(),
            url: data.url,
            encryptionInfo: data.encryptionInfo,
          };
          data.free();
          return view;
        },
      ),
    // receiveRoomKeyBundle consumes the bundle data: fetched for each call, as matrix-js-sdk does.
    receiveRoomKeyBundle: (view, encryptedBundle) =>
      respond(async () =>
        machine.receiveRoomKeyBundle(
          await machine.getReceivedRoomKeyBundleData(
            room(view.roomId),
            new wasm.UserId(view.senderUser),
          ),
          new Uint8Array(Buffer.from(encryptedBundle, 'base64')),
        ),
      ),
    getPendingKeyBundleDetailsForRoom: (roomId) =>
      respond(
        () => machine.getPendingKeyBundleDetailsForRoom(room(roomId)),
        (details) => (details ? fromWasm.pendingBundle(details) : null),
      ),
    getAllRoomsPendingKeyBundles: () =>
      respond(
        () => machine.getAllRoomsPendingKeyBundles(),
        (all) =>
          all
            .map(fromWasm.pendingBundle)
            .sort((a, b) => a.roomId.localeCompare(b.roomId)),
      ),
    storeRoomPendingKeyBundle: (roomId, inviter) =>
      respond(() =>
        machine.storeRoomPendingKeyBundle(
          room(roomId),
          new wasm.UserId(inviter),
        ),
      ),
    clearRoomPendingKeyBundle: (roomId) =>
      respond(() => machine.clearRoomPendingKeyBundle(room(roomId))),
    hasDownloadedAllRoomKeys: (roomId) =>
      respond(() => machine.hasDownloadedAllRoomKeys(room(roomId))),
    setHasDownloadedAllRoomKeys: (roomId) =>
      respond(() => machine.setHasDownloadedAllRoomKeys(room(roomId))),
    createDehydratedDevice: (name, key) =>
      respond(async () => {
        const created = await withDehydratedDevices((devices) =>
          devices.create(),
        );
        try {
          const request = await created.keysForUpload(
            name,
            dehydrationKey(key),
          );
          return { body: request.body };
        } finally {
          created.free();
        }
      }),
    getDehydratedDeviceKey: () =>
      respond(async () => {
        const key = await withDehydratedDevices((devices) =>
          devices.getDehydratedDeviceKey(),
        );
        return key ? key.toBase64() : null;
      }),
    saveDehydratedDeviceKey: (key) =>
      respond(() =>
        withDehydratedDevices((devices) =>
          devices.saveDehydratedDeviceKey(dehydrationKey(key)),
        ),
      ),
    rehydrateDevice: (key, id, deviceData) =>
      respond(async () => {
        rehydrated?.free();
        rehydrated = undefined;
        rehydrated = await withDehydratedDevices((devices) =>
          devices.rehydrate(
            dehydrationKey(key),
            new wasm.DeviceId(id),
            deviceData,
          ),
        );
        return null;
      }),
    receiveRehydratedEvents: (_id, toDeviceEvents) =>
      respond(
        () => rehydrated.receiveEvents(toDeviceEvents),
        (infos) => infos.map(fromWasm.roomKeyInfo),
      ),
    dropRehydratedDevice: () =>
      respond(() => {
        rehydrated.free();
      }),
    decryptRoomEvent: (event, roomId) =>
      respond(
        () =>
          machine.decryptRoomEvent(
            event,
            room(roomId),
            new wasm.DecryptionSettings(wasm.TrustRequirement.Untrusted),
          ),
        fromWasm.decrypted,
      ),
    getRoomEventEncryptionInfo: (event, roomId) =>
      respond(
        () => machine.getRoomEventEncryptionInfo(event, room(roomId)),
        fromWasm.encryptionInfo,
      ),
    // The callbacks run from WASM's own promise chain: let it settle first.
    pollEvents: async () => {
      await new Promise((settled) => setTimeout(settled, 10));
      return byType({ result: { events: events.splice(0), dropped: 0 } });
    },
    exportRoomKeys: () => respond(() => machine.exportRoomKeys(() => true)),
    // The listeners record their last call, which native returns as `lastProgress`.
    importExportedRoomKeys: (keys) => {
      let last = null;
      return respond(
        () =>
          machine.importExportedRoomKeys(keys, (...args) => {
            last = args.map(Number);
          }),
        (result) => fromWasm.importResult(result, last),
      );
    },
    importBackedUpRoomKeys: (rooms, version) => {
      let last = null;
      return respond(
        () =>
          machine.importBackedUpRoomKeys(
            new Map(
              Object.entries(rooms).map(([roomId, sessions]) => [
                room(roomId),
                new Map(Object.entries(sessions)),
              ]),
            ),
            (...args) => {
              last = args.map(Number);
            },
            version,
          ),
        // WASM reports failures only to its listener, which it calls once per valid key.
        (result) => ({
          ...fromWasm.importResult(result, last),
          failures: last?.[2],
        }),
      );
    },
    roomKeyCounts: () =>
      respond(
        () => machine.roomKeyCounts(),
        ({ total, backedUp }) => ({ total, backedUp }),
      ),
    backupRoomKeys: () =>
      respond(
        () => machine.backupRoomKeys(),
        (request) => (request ? plain(request) : null),
      ),
    getBackupKeys: () =>
      respond(
        () => machine.getBackupKeys(),
        (keys) => ({
          decryptionKeyBase64: keys.decryptionKey?.toBase64(),
          backupVersion: keys.backupVersion,
        }),
      ),
    saveBackupDecryptionKey: (key, version) =>
      respond(() =>
        machine.saveBackupDecryptionKey(
          wasm.BackupDecryptionKey.fromBase64(key),
          version,
        ),
      ),
    enableBackupV1: (key, version) =>
      respond(() => machine.enableBackupV1(key, version)),
    disableBackup: () => respond(() => machine.disableBackup()),
    isBackupEnabled: () => respond(() => machine.isBackupEnabled()),
    verifyBackup: (info) =>
      respond(
        () => machine.verifyBackup(info),
        (verification) => ({
          deviceState: verification.deviceState,
          userState: verification.userState,
          trusted: verification.trusted(),
        }),
      ),
    sign: (message) =>
      respond(
        () => machine.sign(message),
        (signatures) => JSON.parse(signatures.asJSON()),
      ),
    markAllTrackedUsersAsDirty: () =>
      respond(() => machine.markAllTrackedUsersAsDirty()),
    trackedUsers: () =>
      respond(
        () => machine.trackedUsers(),
        (set) => [...set].map(String).sort(),
      ),
    queryKeysForUsers: (list) =>
      respond(() => plain(machine.queryKeysForUsers(users(list)))),
    getDevice: (user, id) =>
      respond(
        () => machine.getDevice(new wasm.UserId(user), new wasm.DeviceId(id)),
        (found) => (found ? fromWasm.device(found) : null),
      ),
    getUserDevices: (user) =>
      respond(
        () => machine.getUserDevices(new wasm.UserId(user)),
        (found) =>
          found
            .devices()
            .map(fromWasm.device)
            .sort((a, b) => a.deviceId.localeCompare(b.deviceId)),
      ),
    getIdentity: (user) =>
      respond(
        () => machine.getIdentity(new wasm.UserId(user)),
        (found) => (found ? fromWasm.identity(found) : null),
      ),
    setLocalTrust: (user, id, state) =>
      respond(async () => (await onDevice(user, id)).setLocalTrust(state)),
    verifyDevice: (user, id) =>
      respond(async () => plain(await (await onDevice(user, id)).verify())),
    encryptToDeviceEvent: (user, id, eventType, content) =>
      respond(async () =>
        (await onDevice(user, id)).encryptToDeviceEvent(eventType, content),
      ),
    verifyIdentity: (user) =>
      respond(async () => plain(await (await onIdentity(user)).verify())),
    withdrawVerification: (user) =>
      respond(async () => (await onIdentity(user)).withdrawVerification()),
    pinCurrentMasterKey: (user) =>
      respond(async () => (await onIdentity(user)).pinCurrentMasterKey()),
    resetCrossSigning: () =>
      respond(
        () => machine.resetCrossSigning(),
        (reset) => {
          resets.push(reset);
          return {
            resetId: resets.length - 1,
            uploadSigningKeysRequest: {
              body: reset.uploadSigningKeysRequest.body,
            },
          };
        },
      ),
    commitCrossSigningReset: (resetId) =>
      respond(async () => plain(await resets[resetId].commit())),
    crossSigningStatus: () =>
      respond(() => machine.crossSigningStatus(), fromWasm.crossSigningStatus),
    exportCrossSigningKeys: () =>
      respond(
        () => machine.exportCrossSigningKeys(),
        (keys) =>
          keys
            ? {
                masterKey: keys.masterKey,
                self_signing_key: keys.self_signing_key,
                userSigningKey: keys.userSigningKey,
              }
            : null,
      ),
    importCrossSigningKeys: ({ masterKey, selfSigningKey, userSigningKey }) =>
      respond(
        () =>
          machine.importCrossSigningKeys(
            masterKey,
            selfSigningKey,
            userSigningKey,
          ),
        fromWasm.crossSigningStatus,
      ),
    getVerificationRequest: (user, flowId) =>
      respond(
        () => machine.getVerificationRequest(userIdOf(user), flowId),
        (found) => (found ? fromWasm.verificationRequest(seen(found)) : null),
      ),
    getVerificationRequests: (user) =>
      respond(
        () => machine.getVerificationRequests(userIdOf(user)),
        (found) =>
          found
            .map((it) => fromWasm.verificationRequest(seen(it)))
            .sort((a, b) => a.flowId.localeCompare(b.flowId)),
      ),
    getVerification: (user, flowId) =>
      respond(
        () => machine.getVerification(userIdOf(user), flowId),
        (found) => (found ? fromWasm.verification(seen(found)) : null),
      ),
    receiveVerificationEvent: (event, roomId) =>
      respond(() => machine.receiveVerificationEvent(event, room(roomId))),
    requestDeviceVerification: (user, id, methods) =>
      respond(async () => {
        const [request, toDevice] = (
          await onDevice(user, id)
        ).requestVerification(methods);
        return [fromWasm.verificationRequest(seen(request)), plain(toDevice)];
      }),
    requestIdentityVerification: ({
      userId: user,
      methods,
      roomId,
      requestEventId,
    }) =>
      respond(async () => {
        const identity = await onIdentity(user);
        if (identity instanceof wasm.OwnUserIdentity) {
          const [request, toDevice] =
            await identity.requestVerification(methods);
          return [fromWasm.verificationRequest(seen(request)), plain(toDevice)];
        }
        return fromWasm.verificationRequest(
          seen(
            identity.requestVerification(
              room(roomId),
              new wasm.EventId(requestEventId),
              methods,
            ),
          ),
        );
      }),
    verificationRequestContent: (user, methods) =>
      respond(async () =>
        (await onIdentity(user)).verificationRequestContent(methods),
      ),
    acceptVerificationRequest: (user, flowId, methods) =>
      respond(() => {
        const request = onRequest(user, flowId);
        return outgoing(
          methods ? request.acceptWithMethods(methods) : request.accept(),
        );
      }),
    cancelVerificationRequest: (user, flowId) =>
      respond(() => outgoing(onRequest(user, flowId).cancel())),
    startSas: (user, flowId) =>
      respond(async () => {
        const started = await onRequest(user, flowId).startSas();
        if (!started) return null;
        const [sas, request] = started;
        return [fromWasm.sas(seen(sas)), plain(request)];
      }),
    generateQrCode: (user, flowId) =>
      respond(async () => {
        const qr = await onRequest(user, flowId).generateQrCode();
        return qr ? fromWasm.qr(seen(qr)) : null;
      }),
    scanQrCode: (user, flowId, data) =>
      respond(async () => {
        const qr = await onRequest(user, flowId).scanQrCode(
          wasm.QrCodeScan.fromBytes(
            new Uint8ClampedArray(Buffer.from(data, 'base64')),
          ),
        );
        return qr ? fromWasm.qr(seen(qr)) : null;
      }),
    acceptSas: (user, flowId) =>
      respond(() => outgoing(onSas(user, flowId).accept())),
    confirmSas: (user, flowId) =>
      respond(async () =>
        (await onSas(user, flowId).confirm()).map((request) => plain(request)),
      ),
    cancelSas: (user, flowId, code) =>
      respond(() => {
        const sas = onSas(user, flowId);
        return outgoing(code ? sas.cancelWithCode(code) : sas.cancel());
      }),
    cancelQr: (user, flowId, code) =>
      respond(() => {
        const qr = onQr(user, flowId);
        return outgoing(code ? qr.cancelWithCode(code) : qr.cancel());
      }),
    confirmQrScanning: (user, flowId) =>
      respond(() => outgoing(onQr(user, flowId).confirmScanning())),
    reciprocateQr: (user, flowId) =>
      respond(() => outgoing(onQr(user, flowId).reciprocate())),
    qrCodeBytes: (user, flowId) =>
      respond(() =>
        Buffer.from(onQr(user, flowId).toBytes()).toString('base64'),
      ),
    close() {
      if (!closed) machine.close();
      closed = true;
    },
  };
};
