// User identities on the native crate: the stand-ins answer matrix-js-sdk's reads from the
// crate's snapshot and forward every method with the public master key the snapshot was read
// with. What is live and when a stand-in is spent: the header of trust.ts.
import {
  type EventId,
  OtherUserIdentity,
  OwnUserIdentity,
  type RoomId,
  type SignatureUploadRequest,
  type ToDeviceRequest,
  type VerificationMethod,
  type VerificationRequest,
} from '@matrix-org/matrix-sdk-crypto-wasm-real';

import { type RequestJson, toRequest } from './convert';
import { standIn } from './guard';
import {
  isSignatureUpload,
  type MachineCall,
  methodsParam,
  spent,
  startedOnDevice,
} from './trust';
import { checked, isObject, NativeCryptoError } from './types';
import type { Verifications } from './verification';

export interface IdentityJson {
  readonly kind: 'own' | 'other';
  readonly isVerified: boolean;
  readonly wasPreviouslyVerified: boolean;
  readonly hasVerificationViolation: boolean;
  readonly masterKey: string;
  readonly selfSigningKey: string;
  readonly userSigningKey?: string;
  readonly identityNeedsUserApproval?: boolean;
}

export const isIdentity = (value: unknown): boolean =>
  isObject(value) &&
  ['isVerified', 'wasPreviouslyVerified', 'hasVerificationViolation'].every(
    (flag) => typeof value[flag] === 'boolean',
  ) &&
  typeof value['masterKey'] === 'string' &&
  typeof value['selfSigningKey'] === 'string' &&
  (value['kind'] === 'own'
    ? typeof value['userSigningKey'] === 'string'
    : value['kind'] === 'other' &&
      typeof value['identityNeedsUserApproval'] === 'boolean');

type OwnJson = IdentityJson & { readonly userSigningKey: string };
type OtherJson = IdentityJson & { readonly identityNeedsUserApproval: boolean };

/** What an identity stand-in calls through. */
export interface IdentityContext {
  readonly call: MachineCall;
  readonly verifications: Verifications;
}

/** The snapshot an identity stand-in answers from, and its calls. */
class IdentitySnapshot<T extends IdentityJson> {
  /** `undefined` once spent (see the header). */
  #json: T | undefined;
  readonly #userId: string;
  readonly #call: MachineCall;
  readonly #owner: string;
  public readonly verifications: Verifications;

  public constructor(
    json: T,
    userId: string,
    context: IdentityContext,
    owner: string,
  ) {
    this.#json = json;
    this.#userId = userId;
    this.#call = context.call;
    this.verifications = context.verifications;
    this.#owner = owner;
  }

  /** A call that only reads or starts something: no change to this object's state. */
  public send(
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    return this.#call(method, { ...this.target(method), ...params });
  }

  public read(member: string): T {
    if (!this.#json) throw spent(`${this.#owner}.${member}`, 'identity');
    return this.#json;
  }

  /**
   * The identity a call acts on, as the snapshot read it: its user and the public master key
   * (the one key of the `masterKey` JSON); refused when the snapshot holds none.
   */
  public target(method: string): Record<string, string> {
    const masterKey = publicMasterKey(this.read(method).masterKey);
    if (masterKey === undefined) {
      throw new NativeCryptoError(
        method,
        'UnexpectedAnswer',
        'the identity has no master key',
      );
    }
    return { userId: this.#userId, masterKey };
  }

  /** A call that changes the object's own state: read again, as WASM's object shows it. */
  public async change(method: string): Promise<void> {
    const target = this.target(method);
    try {
      await this.#call(method, target);
    } finally {
      // Upstream changes the object before it saves, so a failed save leaves it changed too.
      await this.#refresh(target);
    }
  }

  /**
   * Signs. The own identity is marked verified on the object before it signs (`refresh`), so
   * it is read again whether signing succeeds or fails.
   */
  public async verify(refresh: boolean): Promise<SignatureUploadRequest> {
    const target = this.target('verifyIdentity');
    try {
      return toRequest(
        checked<RequestJson>(
          'verifyIdentity',
          await this.#call('verifyIdentity', target),
          isSignatureUpload,
        ),
      ) as SignatureUploadRequest;
    } finally {
      if (refresh) await this.#refresh(target);
    }
  }

  /** Spent unless the user still has an identity of this kind under the same master key. */
  async #refresh(target: Record<string, string>): Promise<void> {
    const kind = this.#json?.kind;
    try {
      const next = await this.#call('getIdentity', { userId: this.#userId });
      this.#json =
        isIdentity(next) &&
        (next as IdentityJson).kind === kind &&
        publicMasterKey((next as IdentityJson).masterKey) ===
          target['masterKey']
          ? (next as T)
          : undefined;
    } catch {
      this.#json = undefined;
    }
  }
}

function publicMasterKey(masterKeyJson: string): string | undefined {
  try {
    const keys = (JSON.parse(masterKeyJson) as { keys?: unknown }).keys;
    const key = isObject(keys) ? Object.values(keys)[0] : undefined;
    return typeof key === 'string' ? key : undefined;
  } catch {
    return undefined;
  }
}

/**
 * WASM `OwnUserIdentity` (matrix-js-sdk tells the kinds apart with `instanceof`). Not here:
 * `trustsOurOwnDevice`.
 */
export class NativeOwnUserIdentity {
  readonly #snapshot: IdentitySnapshot<OwnJson>;

  public constructor(json: OwnJson, userId: string, context: IdentityContext) {
    this.#snapshot = new IdentitySnapshot(
      json,
      userId,
      context,
      'OwnUserIdentity',
    );
  }

  /** A to-device request to the user's other devices; the identity itself does not change. */
  public async requestVerification(
    methods?: VerificationMethod[] | null,
  ): Promise<[VerificationRequest, ToDeviceRequest]> {
    return startedOnDevice(
      'requestIdentityVerification',
      await this.#snapshot.send(
        'requestIdentityVerification',
        methodsParam(methods),
      ),
      this.#snapshot.verifications,
    );
  }

  public get masterKey(): string {
    return this.#snapshot.read('masterKey').masterKey;
  }

  public get selfSigningKey(): string {
    return this.#snapshot.read('selfSigningKey').selfSigningKey;
  }

  public get userSigningKey(): string {
    return this.#snapshot.read('userSigningKey').userSigningKey;
  }

  public isVerified(): boolean {
    return this.#snapshot.read('isVerified').isVerified;
  }

  public wasPreviouslyVerified(): boolean {
    return this.#snapshot.read('wasPreviouslyVerified').wasPreviouslyVerified;
  }

  public hasVerificationViolation(): boolean {
    return this.#snapshot.read('hasVerificationViolation')
      .hasVerificationViolation;
  }

  /** WASM marks the own identity verified on the object itself, then signs. */
  public verify(): Promise<SignatureUploadRequest> {
    return this.#snapshot.verify(true);
  }

  public withdrawVerification(): Promise<void> {
    return this.#snapshot.change('withdrawVerification');
  }

  public free(): void {
    return undefined;
  }
}
standIn(NativeOwnUserIdentity, OwnUserIdentity);

/**
 * WASM `OtherUserIdentity`; it has no `userSigningKey`, which matrix-js-sdk tests with `in`.
 * `requestVerification` and `verificationRequestContent` are synchronous in WASM: matrix-js-sdk
 * awaits them through the repository's patch.
 */
export class NativeOtherUserIdentity {
  readonly #snapshot: IdentitySnapshot<OtherJson>;

  public constructor(
    json: OtherJson,
    userId: string,
    context: IdentityContext,
  ) {
    this.#snapshot = new IdentitySnapshot(
      json,
      userId,
      context,
      'OtherUserIdentity',
    );
  }

  /** The content of the `m.room.message` that starts a verification in a DM. */
  public async verificationRequestContent(
    methods?: VerificationMethod[] | null,
  ): Promise<string> {
    return checked<string>(
      'verificationRequestContent',
      await this.#snapshot.send(
        'verificationRequestContent',
        methodsParam(methods),
      ),
      (value) => typeof value === 'string',
    );
  }

  /** The request for the DM message sent with `verificationRequestContent`'s content. */
  public async requestVerification(
    roomId: RoomId,
    requestEventId: EventId,
    methods?: VerificationMethod[] | null,
  ): Promise<VerificationRequest> {
    return this.#snapshot.verifications.request(
      await this.#snapshot.send('requestIdentityVerification', {
        roomId: roomId.toString(),
        requestEventId: requestEventId.toString(),
        ...methodsParam(methods),
      }),
      'requestIdentityVerification',
    );
  }

  public get masterKey(): string {
    return this.#snapshot.read('masterKey').masterKey;
  }

  public get selfSigningKey(): string {
    return this.#snapshot.read('selfSigningKey').selfSigningKey;
  }

  public isVerified(): boolean {
    return this.#snapshot.read('isVerified').isVerified;
  }

  public wasPreviouslyVerified(): boolean {
    return this.#snapshot.read('wasPreviouslyVerified').wasPreviouslyVerified;
  }

  public hasVerificationViolation(): boolean {
    return this.#snapshot.read('hasVerificationViolation')
      .hasVerificationViolation;
  }

  public identityNeedsUserApproval(): boolean {
    return this.#snapshot.read('identityNeedsUserApproval')
      .identityNeedsUserApproval;
  }

  /** Only signs: WASM's object keeps its answers until the identity is read again. */
  public verify(): Promise<SignatureUploadRequest> {
    return this.#snapshot.verify(false);
  }

  public withdrawVerification(): Promise<void> {
    return this.#snapshot.change('withdrawVerification');
  }

  public pinCurrentMasterKey(): Promise<void> {
    return this.#snapshot.change('pinCurrentMasterKey');
  }

  public free(): void {
    return undefined;
  }
}
standIn(NativeOtherUserIdentity, OtherUserIdentity);

export function toIdentity(
  json: IdentityJson,
  userId: string,
  context: IdentityContext,
): OwnUserIdentity | OtherUserIdentity {
  return (json.kind === 'own'
    ? new NativeOwnUserIdentity(json as OwnJson, userId, context)
    : new NativeOtherUserIdentity(
        json as OtherJson,
        userId,
        context,
      )) as unknown as OwnUserIdentity | OtherUserIdentity;
}
