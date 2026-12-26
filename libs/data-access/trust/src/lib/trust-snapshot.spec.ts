import { describe, expect, it, vi } from 'vitest';
import type {
  TrustCryptoApi,
  TrustMatrixClient,
} from '@trinity/data-access/matrix-client';
import {
  holdsCrossSigningIdentity,
  identityHeldElsewhere,
  readTrustSnapshot,
} from './trust-snapshot';

interface AccountState {
  crossSigningReady?: boolean;
  secretStorageReady?: boolean;
  backupVersion?: string | null;
  defaultKeyId?: string | null;
  deviceVerified?: boolean;
  /** Whether the key stored here opens the active backup; false when it is another's. */
  opensBackup?: boolean;
  publicKeysOnDevice?: boolean;
  keysInSecretStorage?: boolean;
  privates?: { master: boolean; selfSigning: boolean; userSigning: boolean };
}

function account(state: AccountState = {}) {
  const privates = state.privates ?? {
    master: false,
    selfSigning: false,
    userSigning: false,
  };
  const crypto = {
    isCrossSigningReady: vi.fn(async () => state.crossSigningReady ?? false),
    isSecretStorageReady: vi.fn(async () => state.secretStorageReady ?? false),
    getActiveSessionBackupVersion: vi.fn(
      async () => state.backupVersion ?? null,
    ),
    getKeyBackupInfo: vi.fn(async () => ({ version: state.backupVersion })),
    isKeyBackupTrusted: vi.fn(async () => ({
      trusted: true,
      matchesDecryptionKey: state.opensBackup ?? true,
    })),
    getDeviceVerificationStatus: vi.fn(async () => ({
      crossSigningVerified: state.deviceVerified ?? false,
    })),
    getCrossSigningStatus: vi.fn(async () => ({
      publicKeysOnDevice: state.publicKeysOnDevice ?? false,
      privateKeysInSecretStorage: state.keysInSecretStorage ?? false,
      privateKeysCachedLocally: {
        masterKey: privates.master,
        selfSigningKey: privates.selfSigning,
        userSigningKey: privates.userSigning,
      },
    })),
  };
  const client = {
    getDeviceId: () => 'DEVICE',
    getUserId: () => '@me:hs',
    secretStorage: {
      getDefaultKeyId: vi.fn(async () => state.defaultKeyId ?? null),
    },
  };
  return {
    client: client as unknown as TrustMatrixClient,
    crypto: crypto as unknown as TrustCryptoApi,
  };
}

const ALL_PRIVATES = { master: true, selfSigning: true, userSigning: true };

describe('readTrustSnapshot', () => {
  it('is ready when cross-signing and secret storage are both ready', async () => {
    const { client, crypto } = account({
      crossSigningReady: true,
      secretStorageReady: true,
      backupVersion: '3',
      deviceVerified: true,
      defaultKeyId: 'k',
    });

    await expect(readTrustSnapshot(client, crypto)).resolves.toEqual({
      status: 'ready',
      keyBackupActive: true,
      thisDeviceVerified: true,
      identityElsewhere: false,
      canSignUsers: false,
      recoveryHoldsKeys: false,
    });
  });

  it.each([
    ['is not signed by the identity it holds', { deviceVerified: false }],
    ['lacks the key to the active backup', { opensBackup: false }],
  ])('needs recovery while this device %s', async (_what, lack) => {
    const { client, crypto } = account({
      crossSigningReady: true,
      secretStorageReady: true,
      backupVersion: '3',
      deviceVerified: true,
      defaultKeyId: 'k',
      ...lack,
    });

    await expect(readTrustSnapshot(client, crypto)).resolves.toMatchObject({
      status: 'needs-recovery',
    });
  });

  // Asking for the backup would send a request, and this read has to work offline.
  it('does not ask about a backup that is not active', async () => {
    const { client, crypto } = account({ defaultKeyId: 'k' });
    await readTrustSnapshot(client, crypto);
    expect(crypto.getKeyBackupInfo).not.toHaveBeenCalled();
  });

  // A default key with no cross-signing secrets behind it: the recovery key is refused.
  it('says whether the recovery key can supply the cross-signing keys', async () => {
    const complete = account({ defaultKeyId: 'k', keysInSecretStorage: true });
    const unfinished = account({ defaultKeyId: 'k' });

    await expect(
      readTrustSnapshot(complete.client, complete.crypto),
    ).resolves.toMatchObject({
      status: 'needs-recovery',
      recoveryHoldsKeys: true,
    });
    await expect(
      readTrustSnapshot(unfinished.client, unfinished.crypto),
    ).resolves.toMatchObject({
      status: 'needs-recovery',
      recoveryHoldsKeys: false,
    });
  });

  // `ready` says nothing about it: a device verified by emoji on an account with recovery
  // is ready without the key, and one holding every key with no recovery is not ready.
  it('can sign other users exactly when it holds the private user-signing key', async () => {
    const ready = account({
      crossSigningReady: true,
      secretStorageReady: true,
      deviceVerified: true,
      defaultKeyId: 'k',
    });
    const holder = account({
      crossSigningReady: true,
      publicKeysOnDevice: true,
      privates: ALL_PRIVATES,
    });

    await expect(
      readTrustSnapshot(ready.client, ready.crypto),
    ).resolves.toMatchObject({ status: 'ready', canSignUsers: false });
    await expect(
      readTrustSnapshot(holder.client, holder.crypto),
    ).resolves.toMatchObject({ status: 'needs-setup', canSignUsers: true });
  });

  it('needs recovery when the account has secret storage this device has not unlocked', async () => {
    const { client, crypto } = account({
      defaultKeyId: 'k',
      publicKeysOnDevice: true,
    });

    await expect(readTrustSnapshot(client, crypto)).resolves.toMatchObject({
      status: 'needs-recovery',
    });
  });

  it('needs verification when another device published an identity and there is no recovery', async () => {
    const { client, crypto } = account({ publicKeysOnDevice: true });

    await expect(readTrustSnapshot(client, crypto)).resolves.toMatchObject({
      status: 'needs-verification',
      thisDeviceVerified: false,
      identityElsewhere: true,
    });
    expect(crypto.getCrossSigningStatus).toHaveBeenCalledOnce();
  });

  it('needs setup when the account has no identity at all', async () => {
    const { client, crypto } = account();

    await expect(readTrustSnapshot(client, crypto)).resolves.toMatchObject({
      status: 'needs-setup',
    });
  });

  it('needs setup when this device holds the identity and only recovery is missing', async () => {
    // A device that completed setup: its privates verify the published identity.
    const { client, crypto } = account({
      publicKeysOnDevice: true,
      privates: ALL_PRIVATES,
      crossSigningReady: true,
      deviceVerified: true,
    });

    await expect(readTrustSnapshot(client, crypto)).resolves.toMatchObject({
      status: 'needs-setup',
      identityElsewhere: false,
    });
  });

  // A reset cancelled at the password prompt rotates all three privates in the olm
  // machine and never uploads them, so the own identity does not verify against them.
  // Those privates are not the identity: offering setup here would store them in 4S.
  it('does not count privates that fail to verify the published identity as holding it', async () => {
    const { client, crypto } = account({
      publicKeysOnDevice: true,
      privates: ALL_PRIVATES,
      crossSigningReady: false,
    });

    await expect(readTrustSnapshot(client, crypto)).resolves.toMatchObject({
      status: 'needs-verification',
      identityElsewhere: true,
    });
  });

  it('says a verified device holding stranded privates still lacks the identity', async () => {
    const { client, crypto } = account({
      publicKeysOnDevice: true,
      privates: ALL_PRIVATES,
      crossSigningReady: false,
      deviceVerified: true,
    });

    await expect(readTrustSnapshot(client, crypto)).resolves.toMatchObject({
      thisDeviceVerified: true,
      identityElsewhere: true,
    });
  });

  it('propagates a failed crypto read instead of reporting needs-setup', async () => {
    const { client, crypto } = account({ publicKeysOnDevice: true });
    vi.mocked(crypto.getCrossSigningStatus).mockRejectedValue(
      new Error('olm machine closed'),
    );

    await expect(readTrustSnapshot(client, crypto)).rejects.toThrow(
      'olm machine closed',
    );
  });

  it('propagates a failed readiness read instead of reporting needs-setup', async () => {
    const { client, crypto } = account();
    vi.mocked(crypto.isCrossSigningReady).mockRejectedValue(
      new Error('store unavailable'),
    );

    await expect(readTrustSnapshot(client, crypto)).rejects.toThrow(
      'store unavailable',
    );
  });

  it('does not ask a device that is already verified to verify again', async () => {
    const { client, crypto } = account({
      publicKeysOnDevice: true,
      deviceVerified: true,
    });

    await expect(readTrustSnapshot(client, crypto)).resolves.toMatchObject({
      status: 'needs-setup',
      thisDeviceVerified: true,
    });
  });

  // A device verified by another one, on an Account without secret storage, never
  // receives the cross-signing privates (matrix-js-sdk 43 does not request missing
  // secrets after verification). Setup here would replace the identity, so consumers
  // need to know that only the holding device can set up recovery.
  it('says the identity is held elsewhere when a verified device lacks its private keys', async () => {
    const { client, crypto } = account({
      publicKeysOnDevice: true,
      deviceVerified: true,
    });

    await expect(readTrustSnapshot(client, crypto)).resolves.toMatchObject({
      status: 'needs-setup',
      thisDeviceVerified: true,
      identityElsewhere: true,
    });
  });

  it('does not say the identity is held elsewhere when there is none or this device holds it', async () => {
    const none = account({ deviceVerified: true });
    const held = account({
      publicKeysOnDevice: true,
      deviceVerified: true,
      privates: ALL_PRIVATES,
      crossSigningReady: true,
    });

    await expect(
      readTrustSnapshot(none.client, none.crypto),
    ).resolves.toMatchObject({
      status: 'needs-setup',
      identityElsewhere: false,
    });
    await expect(
      readTrustSnapshot(held.client, held.crypto),
    ).resolves.toMatchObject({
      status: 'needs-setup',
      identityElsewhere: false,
    });
  });

  it('only reports the identity as held elsewhere when the account has no recovery', async () => {
    // With secret storage the privates are reachable through recovery, so "elsewhere"
    // would mislead: the answer there is the recovery key, not the other device.
    const { client, crypto } = account({
      defaultKeyId: 'k',
      publicKeysOnDevice: true,
    });

    await expect(readTrustSnapshot(client, crypto)).resolves.toMatchObject({
      status: 'needs-recovery',
      identityElsewhere: false,
    });
  });
});

describe('identityHeldElsewhere', () => {
  it('is true when this device holds only some of the private keys', async () => {
    const { crypto } = account({
      publicKeysOnDevice: true,
      privates: { master: true, selfSigning: false, userSigning: true },
    });

    expect(
      identityHeldElsewhere(await crypto.getCrossSigningStatus(), false),
    ).toBe(true);
  });

  it('is true when this device holds all three privates but they do not match', async () => {
    const { crypto } = account({
      publicKeysOnDevice: true,
      privates: ALL_PRIVATES,
    });

    expect(
      identityHeldElsewhere(await crypto.getCrossSigningStatus(), false),
    ).toBe(true);
  });

  it('is false when this device holds the matching private keys', async () => {
    const { crypto } = account({
      publicKeysOnDevice: true,
      privates: ALL_PRIVATES,
    });

    expect(
      identityHeldElsewhere(await crypto.getCrossSigningStatus(), true),
    ).toBe(false);
  });

  it('is false when the account has no published identity', async () => {
    const { crypto } = account({ privates: ALL_PRIVATES });

    expect(
      identityHeldElsewhere(await crypto.getCrossSigningStatus(), false),
    ).toBe(false);
  });
});

describe('holdsCrossSigningIdentity', () => {
  const status = (
    master: boolean,
    selfSigning: boolean,
    userSigning: boolean,
  ) =>
    ({
      publicKeysOnDevice: true,
      privateKeysInSecretStorage: false,
      privateKeysCachedLocally: {
        masterKey: master,
        selfSigningKey: selfSigning,
        userSigningKey: userSigning,
      },
    }) as Parameters<typeof holdsCrossSigningIdentity>[0];

  it('is true only when all three private keys are cached locally', () => {
    expect(holdsCrossSigningIdentity(status(true, true, true), true)).toBe(
      true,
    );
    expect(holdsCrossSigningIdentity(status(true, true, false), true)).toBe(
      false,
    );
    expect(holdsCrossSigningIdentity(status(false, false, false), true)).toBe(
      false,
    );
  });

  it('is false for a full set of privates the published identity does not verify', () => {
    expect(holdsCrossSigningIdentity(status(true, true, true), false)).toBe(
      false,
    );
  });
});
