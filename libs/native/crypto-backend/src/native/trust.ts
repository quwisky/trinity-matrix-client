// Devices, user identities and backup keys on the native crate. The crate answers each with a
// snapshot of every getter matrix-js-sdk reads (native/crypto/README.md); the stand-ins below
// and in identity.ts answer those reads synchronously from it and forward every method as a call
// that carries the key the snapshot was read with, so the crate refuses (`StaleObject`) to act
// on a device or identity that changed since.
//
// What is live, as in matrix-sdk-crypto 0.19.1 under WASM: an object's own change is. WASM's
// `Device.setLocalTrust`, `OwnUserIdentity.verify` and `withdrawVerification`, and
// `OtherUserIdentity.pinCurrentMasterKey` and `withdrawVerification` update the trust state the
// same object holds (shared `Arc`s), so a read after them answers the new state; each of these
// stand-ins reads its object again before its promise resolves, and a stand-in whose device or
// identity is gone or has another key by then is spent: its reads throw. `Device.verify` and
// `OtherUserIdentity.verify` only sign (trust follows from the next key query), so WASM's object
// keeps its answers and so does the stand-in. A change made elsewhere (a key query after a sync,
// another object of the same device) does not reach either: WASM builds each object from the
// store's data when it is read, and the persistent stores give a new copy each time (only an
// in-memory store would share a device's local trust between its objects). So a holder must read
// a device or identity again after `devicesUpdated` or `userIdentityUpdated`, on both backends;
// matrix-js-sdk reads them again for each trust question.
import {
  BackupDecryptionKey,
  BackupKeys,
  type CollectStrategy,
  Device,
  DeviceId,
  DeviceKey,
  DeviceKeyId,
  type EncryptionAlgorithm,
  type LocalTrust,
  MaybeSignature,
  RequestType,
  Signature,
  Signatures,
  type SignatureUploadRequest,
  type ToDeviceRequest,
  UncommittedCrossSigningReset,
  UploadSigningKeysRequest,
  UserDevices,
  UserId,
  type VerificationMethod,
  type VerificationRequest,
} from '@matrix-org/matrix-sdk-crypto-wasm-real';

import { type RequestJson, strategyName, toRequest } from './convert';
import { standIn, wasmValue } from './guard';
import { checked, isObject, NativeCryptoError } from './types';
import type { Verifications } from './verification';

/** A call on the machine the object came from (its reload and loss rules apply). */
export type MachineCall = (
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown>;

type MaybeSignatureJson =
  | { readonly isValid: true; readonly signature: string }
  | { readonly isValid: false; readonly invalidSignatureSource: string };

export interface DeviceJson {
  readonly userId: string;
  readonly deviceId: string;
  readonly displayName?: string;
  readonly keys: Readonly<Record<string, string>>;
  readonly algorithms: readonly EncryptionAlgorithm[];
  readonly signatures: Readonly<
    Record<string, Readonly<Record<string, MaybeSignatureJson>>>
  >;
  readonly isVerified: boolean;
  readonly isCrossSigningTrusted: boolean;
  readonly isCrossSignedByOwner: boolean;
  readonly isLocallyTrusted: boolean;
  readonly isBlacklisted: boolean;
  readonly localTrustState: LocalTrust;
  readonly isDeleted: boolean;
  readonly isDehydrated: boolean;
}

const DEVICE_FLAGS = [
  'isVerified',
  'isCrossSigningTrusted',
  'isCrossSignedByOwner',
  'isLocallyTrusted',
  'isBlacklisted',
  'isDeleted',
  'isDehydrated',
] as const;

const isStringRecord = (value: unknown) =>
  isObject(value) &&
  Object.values(value).every((entry) => typeof entry === 'string');

const isSignature = (value: unknown) =>
  isObject(value) &&
  (value['isValid'] === true
    ? typeof value['signature'] === 'string'
    : value['isValid'] === false &&
      typeof value['invalidSignatureSource'] === 'string');

export const isDevice = (value: unknown): boolean =>
  isObject(value) &&
  typeof value['userId'] === 'string' &&
  typeof value['deviceId'] === 'string' &&
  (value['displayName'] === undefined ||
    typeof value['displayName'] === 'string') &&
  isStringRecord(value['keys']) &&
  Array.isArray(value['algorithms']) &&
  value['algorithms'].every((algorithm) => typeof algorithm === 'number') &&
  isObject(value['signatures']) &&
  Object.values(value['signatures']).every(
    (bySigner) =>
      isObject(bySigner) && Object.values(bySigner).every(isSignature),
  ) &&
  // WASM `LocalTrust`: Verified, BlackListed, Ignored, Unset.
  [0, 1, 2, 3].includes(value['localTrustState'] as number) &&
  DEVICE_FLAGS.every((flag) => typeof value[flag] === 'boolean');

const isToDevice = (value: unknown) =>
  isObject(value) &&
  value['type'] === RequestType.ToDevice &&
  typeof value['body'] === 'string';

/** `[request snapshot, to-device request]`, as WASM's tuple; the request is the registry's. */
export const startedOnDevice = (
  method: string,
  answer: unknown,
  verifications: Verifications,
): [VerificationRequest, ToDeviceRequest] => {
  const [request, toDevice] = checked<[unknown, RequestJson]>(
    method,
    answer,
    (value) =>
      Array.isArray(value) && value.length === 2 && isToDevice(value[1]),
  );
  return [
    verifications.request(request, method),
    toRequest(toDevice) as ToDeviceRequest,
  ];
};

export const methodsParam = (methods?: VerificationMethod[] | null) =>
  methods ? { methods } : {};

/** A `SignatureUploadRequest` as `verifyDevice` and `verifyIdentity` answer it (no `id`). */
export const isSignatureUpload = (value: unknown) =>
  isObject(value) &&
  value['type'] === RequestType.SignatureUpload &&
  typeof value['body'] === 'string';

/** A read of a stand-in whose object changed under it after its own call: no stale answer. */
export const spent = (member: string, what: string): NativeCryptoError =>
  new NativeCryptoError(
    member,
    'StaleObject',
    `the ${what} changed or is gone since its last call; read it again`,
  );

const maybeSignature = (json: MaybeSignatureJson): MaybeSignature =>
  wasmValue(MaybeSignature, {
    isValid: () => json.isValid,
    isInvalid: () => !json.isValid,
    signature: json.isValid
      ? wasmValue(Signature, { toBase64: () => json.signature })
      : undefined,
    invalidSignatureSource: json.isValid
      ? undefined
      : json.invalidSignatureSource,
  });

/**
 * WASM `Device`: the getters from the snapshot, the methods as calls with its ed25519 key.
 * Not here (they throw): `getKey`, `firstTimeSeen` and the key getters matrix-js-sdk does not
 * read.
 */
export class NativeDevice {
  /** `undefined` once spent (see the header). */
  #json: DeviceJson | undefined;
  readonly #call: MachineCall;
  readonly #verifications: Verifications;

  public constructor(
    json: DeviceJson,
    call: MachineCall,
    verifications: Verifications,
  ) {
    this.#json = json;
    this.#call = call;
    this.#verifications = verifications;
  }

  #read(member: string): DeviceJson {
    if (!this.#json) throw spent(`Device.${member}`, 'device');
    return this.#json;
  }

  /** The device the call acts on, as this snapshot read it; refused without its ed25519 key. */
  #target(method: string): Record<string, string> {
    const { userId, deviceId, keys } = this.#read(method);
    const ed25519Key = keys[`ed25519:${deviceId}`];
    if (ed25519Key === undefined) {
      throw new NativeCryptoError(
        method,
        'UnexpectedAnswer',
        'the device has no ed25519 key',
      );
    }
    return { userId, deviceId, ed25519Key };
  }

  /** Reads the device again after its own change; spent unless it is still the same device. */
  async #refresh(target: Record<string, string>): Promise<void> {
    const { userId, deviceId, ed25519Key } = target;
    try {
      const next = await this.#call('getDevice', { userId, deviceId });
      this.#json =
        isDevice(next) &&
        (next as DeviceJson).keys[`ed25519:${deviceId}`] === ed25519Key
          ? (next as DeviceJson)
          : undefined;
    } catch {
      this.#json = undefined;
    }
  }

  public get userId(): UserId {
    return new UserId(this.#read('userId').userId);
  }

  public get deviceId(): DeviceId {
    return new DeviceId(this.#read('deviceId').deviceId);
  }

  public get displayName(): string | undefined {
    return this.#read('displayName').displayName;
  }

  public get keys(): Map<DeviceKeyId, DeviceKey> {
    return new Map(
      Object.entries(this.#read('keys').keys).map(([id, key]) => [
        new DeviceKeyId(id),
        wasmValue(DeviceKey, { toBase64: () => key }),
      ]),
    );
  }

  public get algorithms(): EncryptionAlgorithm[] {
    return [...this.#read('algorithms').algorithms];
  }

  /** Only `get(signer)` is answered, the one member matrix-js-sdk reads. */
  public get signatures(): Signatures {
    const signatures = this.#read('signatures').signatures;
    return wasmValue(Signatures, {
      get: (signer: UserId) => {
        const bySigner = signatures[signer.toString()];
        return bySigner
          ? new Map(
              Object.entries(bySigner).map(([id, json]) => [
                id,
                maybeSignature(json),
              ]),
            )
          : undefined;
      },
    });
  }

  public get localTrustState(): LocalTrust {
    return this.#read('localTrustState').localTrustState;
  }

  public get isDehydrated(): boolean {
    return this.#read('isDehydrated').isDehydrated;
  }

  public isVerified(): boolean {
    return this.#read('isVerified').isVerified;
  }

  public isCrossSigningTrusted(): boolean {
    return this.#read('isCrossSigningTrusted').isCrossSigningTrusted;
  }

  public isCrossSignedByOwner(): boolean {
    return this.#read('isCrossSignedByOwner').isCrossSignedByOwner;
  }

  public isLocallyTrusted(): boolean {
    return this.#read('isLocallyTrusted').isLocallyTrusted;
  }

  public isBlacklisted(): boolean {
    return this.#read('isBlacklisted').isBlacklisted;
  }

  public isDeleted(): boolean {
    return this.#read('isDeleted').isDeleted;
  }

  /** Resolves once this object answers the new trust, as WASM's does. */
  public async setLocalTrust(localState: LocalTrust): Promise<null> {
    const target = this.#target('setLocalTrust');
    try {
      await this.#call('setLocalTrust', { ...target, localState });
    } finally {
      // Upstream changes the object before it saves, so a failed save leaves it changed too.
      await this.#refresh(target);
    }
    return null;
  }

  public async verify(): Promise<SignatureUploadRequest> {
    return toRequest(
      checked<RequestJson>(
        'verifyDevice',
        await this.#call('verifyDevice', this.#target('verifyDevice')),
        isSignatureUpload,
      ),
    ) as SignatureUploadRequest;
  }

  /**
   * Synchronous in WASM: matrix-js-sdk awaits it through the repository's patch. It starts a flow
   * and changes nothing on the device, so the snapshot is not read again (the request is mirrored
   * in verification.ts).
   */
  public async requestVerification(
    methods?: VerificationMethod[] | null,
  ): Promise<[VerificationRequest, ToDeviceRequest]> {
    return startedOnDevice(
      'requestDeviceVerification',
      await this.#call('requestDeviceVerification', {
        ...this.#target('requestDeviceVerification'),
        ...methodsParam(methods),
      }),
      this.#verifications,
    );
  }

  /** A replaced device rejects (`StaleObject`): matrix-js-sdk's batch then fails, as for any one failed device. */
  public async encryptToDeviceEvent(
    eventType: string,
    content: unknown,
    shareStrategy?: CollectStrategy | null,
  ): Promise<string> {
    return checked<string>(
      'encryptToDeviceEvent',
      await this.#call('encryptToDeviceEvent', {
        ...this.#target('encryptToDeviceEvent'),
        eventType,
        content,
        ...(shareStrategy
          ? { shareStrategy: strategyName(shareStrategy) }
          : {}),
      }),
      (value) => typeof value === 'string',
    );
  }

  /** Owns no wasm memory. */
  public free(): void {
    return undefined;
  }
}
standIn(NativeDevice, Device);

/** WASM `UserDevices`: the device snapshots one `getUserDevices` answered. */
export class NativeUserDevices {
  readonly #devices: readonly NativeDevice[];

  public constructor(devices: readonly NativeDevice[]) {
    this.#devices = devices;
  }

  public devices(): Device[] {
    return [...this.#devices] as unknown as Device[];
  }

  public free(): void {
    return undefined;
  }
}
standIn(NativeUserDevices, UserDevices);

/**
 * WASM `BackupKeys`. It holds the key as a real `BackupDecryptionKey` (wasm memory, as WASM's
 * object does) and hands out a copy on each read, as WASM's getter does: matrix-js-sdk frees
 * the decryptors it builds from one. `free` releases it.
 */
export class NativeBackupKeys {
  #key: BackupDecryptionKey | undefined;
  readonly #version: string | undefined;

  public constructor(key: BackupDecryptionKey | undefined, version?: string) {
    this.#key = key;
    this.#version = version;
  }

  public get decryptionKey(): BackupDecryptionKey | undefined {
    return this.#key && BackupDecryptionKey.fromBase64(this.#key.toBase64());
  }

  public get backupVersion(): string | undefined {
    return this.#version;
  }

  public free(): void {
    this.#key?.free();
    this.#key = undefined;
  }
}
standIn(NativeBackupKeys, BackupKeys);

export interface CrossSigningResetJson {
  readonly resetId: number;
  readonly uploadSigningKeysRequest: { readonly body: string };
}

export const isCrossSigningReset = (value: unknown): boolean =>
  isObject(value) &&
  typeof value['resetId'] === 'number' &&
  isObject(value['uploadSigningKeysRequest']) &&
  typeof value['uploadSigningKeysRequest']['body'] === 'string';

/**
 * WASM `UncommittedCrossSigningReset`: the new identity the crate holds under `resetId` until
 * `commit` stores it. The crate refuses a reset that a later one replaced or that was lost
 * with its machine, so the keys stored are the ones this object's request uploaded.
 */
export class NativeUncommittedCrossSigningReset {
  readonly #call: MachineCall;
  readonly #json: CrossSigningResetJson;
  #committed = false;

  public constructor(call: MachineCall, json: CrossSigningResetJson) {
    this.#call = call;
    this.#json = json;
  }

  public get uploadSigningKeysRequest(): UploadSigningKeysRequest {
    return new UploadSigningKeysRequest(
      this.#json.uploadSigningKeysRequest.body,
    );
  }

  public async commit(): Promise<SignatureUploadRequest> {
    if (this.#committed) {
      throw new Error('The cross-signing reset has already been committed');
    }
    this.#committed = true;
    return toRequest(
      checked<RequestJson>(
        'commitCrossSigningReset',
        await this.#call('commitCrossSigningReset', {
          resetId: this.#json.resetId,
        }),
        isSignatureUpload,
      ),
    ) as SignatureUploadRequest;
  }

  /** Owns no wasm memory; the crate drops an uncommitted reset with the next one or the machine. */
  public free(): void {
    return undefined;
  }
}
standIn(NativeUncommittedCrossSigningReset, UncommittedCrossSigningReset);
