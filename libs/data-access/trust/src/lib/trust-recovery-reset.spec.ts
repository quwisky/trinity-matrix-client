import { TestBed } from '@angular/core/testing';
import { ngMocks } from 'ng-mocks';
import { firstValueFrom } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionError, MatrixError } from 'matrix-js-sdk';
import { keysAtOwnReset } from '@trinity/util/matrix';
import { TrustDehydrationService } from './trust-dehydration';
import { TrustUnfinishedWorkService } from './trust-unfinished-work.service';
import {
  savedPreferences,
  setup,
  ssoOnlyUiaError,
  uiaError,
} from './trust.spec-harness';

// PBKDF2 (WebCrypto subtle) isn't available in the test environment, so stub the
// passphrase derivation while keeping the real encode/decode + CryptoEvent.
vi.mock('matrix-js-sdk/lib/crypto-api', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('matrix-js-sdk/lib/crypto-api')>();
  return {
    ...actual,
    deriveRecoveryKeyFromPassphrase: vi.fn(async () => new Uint8Array(32)),
  };
});

/** For a reset that must not need the browser, or whose person cancels there. */
const NO_BROWSER = async () => false;

beforeEach(() => TestBed.resetTestingModule());

describe('resetRecovery', () => {
  it('replaces the identity, then stores it under a NEW recovery key', async () => {
    const { svc, crypto } = setup({
      defaultKeyId: 'old-key',
      recoveryKey: {
        encodedPrivateKey: 'EsTAfterReset',
        privateKey: new Uint8Array(32),
      },
    });

    const shown = await firstValueFrom(
      svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER),
    );

    expect(shown).toBe('EsTAfterReset');
    const options = crypto.bootstrapSecretStorage.mock.calls[0][0];
    // Never the old storage or backup: this device may be unable to open either.
    expect(options).toMatchObject({
      setupNewSecretStorage: true,
      setupNewKeyBackup: true,
    });
    await expect(options.createSecretStorageKey()).resolves.toMatchObject({
      encodedPrivateKey: 'EsTAfterReset',
    });
  });

  it('counts as unfinished work while it runs', async () => {
    const { svc } = setup({ defaultKeyId: 'old-key' });
    const unfinished = TestBed.inject(TrustUnfinishedWorkService);

    const reset = firstValueFrom(
      svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER),
    );
    expect(unfinished.pending()).toBe(true);
    await reset;

    expect(unfinished.pending()).toBe(false);
  });

  it('ends ready: this device sees its new signature only once it reads its keys again', async () => {
    const { svc, crypto } = setup({ defaultKeyId: 'old-key' });
    let reread = false;
    crypto.userHasCrossSigningKeys.mockImplementation(async () => {
      reread = true;
      return true;
    });
    crypto.getDeviceVerificationStatus.mockImplementation(async () => ({
      crossSigningVerified: reread,
    }));

    await firstValueFrom(
      svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER),
    );

    expect(svc.thisDeviceVerified()).toBe(true);
    expect(crypto.crossSignDevice).not.toHaveBeenCalled();
  });

  // Every write but the upload belongs to the steps after it, so what stops the upload
  // leaves the recovery key and the key backup of every device as they were.
  for (const [label, upload, password, kind, recovery] of [
    [
      'the user cancels the password prompt',
      uiaError('upload'),
      null,
      'cancelled',
      'none',
    ],
    [
      'the user cancels the confirmation in the browser',
      ssoOnlyUiaError(),
      'pw',
      'cancelled',
      'none',
    ],
    [
      'the password is wrong every time',
      uiaError('upload'),
      'wrong',
      'permission-denied',
      'retry',
    ],
    [
      'the connection is down',
      new ConnectionError('offline'),
      'pw',
      'server-failure',
      'retry',
    ],
  ] as const) {
    it(`changes nothing when ${label}`, async () => {
      const { svc, crypto, secretStorage, uploadIdentity } = setup({
        defaultKeyId: 'old-key',
      });
      uploadIdentity.mockRejectedValue(upload);

      await expect(
        firstValueFrom(
          svc.resetRecovery('@me:hs', async () => password, NO_BROWSER),
        ),
      ).rejects.toMatchObject({
        operation: 'reset-recovery',
        kind,
        recovery,
        partial: false,
        recoveryKey: null,
      });

      expect(secretStorage.setDefaultKeyId).not.toHaveBeenCalled();
      expect(secretStorage.store).not.toHaveBeenCalled();
      expect(crypto.bootstrapCrossSigning).not.toHaveBeenCalled();
      expect(crypto.bootstrapSecretStorage).not.toHaveBeenCalled();
      expect(crypto.createRecoveryKeyFromPassphrase).not.toHaveBeenCalled();
      expect(crypto.startDehydration).not.toHaveBeenCalled();
    });
  }

  it('asks for the password once, and gives the user three tries', async () => {
    const { svc, uploadIdentity } = setup();
    const prompt = vi.fn().mockResolvedValue('s3cret');

    await firstValueFrom(svc.resetRecovery('@me:hs', prompt, NO_BROWSER));
    expect(prompt).toHaveBeenCalledExactlyOnceWith('@me:hs');
    expect(uploadIdentity).toHaveBeenLastCalledWith(
      expect.objectContaining({ password: 's3cret', session: 'upload' }),
    );

    prompt.mockClear();
    uploadIdentity.mockRejectedValue(uiaError('upload'));
    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', prompt, NO_BROWSER)),
    ).rejects.toThrow();
    expect(prompt).toHaveBeenCalledTimes(3);
  });

  it('puts no time limit on the password prompt', async () => {
    vi.useFakeTimers();
    try {
      const { svc } = setup();
      const shown = firstValueFrom(
        svc.resetRecovery(
          '@me:hs',
          () =>
            new Promise((resolve) => setTimeout(() => resolve('pw'), 600_000)),
          NO_BROWSER,
        ),
      );
      const assertion = expect(shown).resolves.toBe('EsTRecoveryKey');
      await vi.advanceTimersByTimeAsync(600_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('finishes when a step after the published identity fails, and signs this device', async () => {
    // The old identity is gone by then, so stopping would leave the Account without recovery.
    const { svc, crypto } = setup({
      defaultKeyId: 'old-key',
      identityOnServer: true,
      privatesCachedLocally: true,
      crossSigningReady: true,
    });
    crypto.resetEncryption.mockImplementation(async (authorize) => {
      await authorize(async () => ({}));
      throw new ConnectionError('signature upload lost');
    });

    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER)),
    ).resolves.toBe('EsTRecoveryKey');

    expect(crypto.crossSignDevice).toHaveBeenCalledExactlyOnceWith('DEV');
    expect(crypto.bootstrapSecretStorage).toHaveBeenCalledOnce();
  });

  it('hands out no recovery key when this device does not hold the published identity', async () => {
    const { svc, crypto } = setup({
      identityOnServer: true,
      crossSigningReady: false,
    });
    crypto.resetEncryption.mockImplementation(async (authorize) => {
      await authorize(async () => ({}));
      throw new Error('the new keys could not be stored');
    });

    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER)),
    ).rejects.toMatchObject({
      kind: 'partial-update',
      partial: true,
      recoveryKey: null,
    });
    expect(crypto.bootstrapSecretStorage).not.toHaveBeenCalled();
  });

  it('stops waiting for a reset that stalls after the upload, and stores nothing later', async () => {
    vi.useFakeTimers();
    try {
      const { svc, crypto } = setup({ defaultKeyId: 'old-key' });
      crypto.resetEncryption.mockImplementation(async (authorize) => {
        await authorize(async () => ({}));
        await new Promise((resolve) => setTimeout(resolve, 160_000));
      });

      const assertion = expect(
        firstValueFrom(
          svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER),
        ),
      ).rejects.toMatchObject({
        kind: 'partial-update',
        recovery: 'review-security-settings',
        recoveryKey: null,
      });
      await vi.advanceTimersByTimeAsync(200_000);
      await assertion;

      // A key made now would become the Account's without ever being shown.
      expect(crypto.bootstrapSecretStorage).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('recomputes status, so the UI stops reporting the old posture', async () => {
    const { svc } = setup({
      deviceVerified: true,
      crossSigningReady: true,
      secretStorageReady: true,
      defaultKeyId: 'k',
    });

    await firstValueFrom(
      svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER),
    );

    expect(svc.status()).toBe('ready');
  });

  it('still recomputes status when the destructive tail fails', async () => {
    // Past the point of no return the account HAS changed; the one thing left that can
    // still go wrong is the UI going on describing the account it used to be.
    const { svc, crypto } = setup({
      defaultKeyId: 'old-key',
      deviceVerified: true,
    });
    crypto.bootstrapSecretStorage.mockRejectedValue(new Error('network down'));
    crypto.isCrossSigningReady.mockResolvedValue(true);
    crypto.isSecretStorageReady.mockResolvedValue(true);

    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER)),
    ).rejects.toMatchObject({
      operation: 'reset-recovery',
      kind: 'partial-update',
      recovery: 'review-security-settings',
      partial: true,
      // The status reads ready, so this is the only place the new key can still reach the user.
      recoveryKey: 'EsTRecoveryKey',
      message: expect.stringMatching(/save this recovery key/i),
    });

    expect(svc.status()).toBe('ready'); // recomputed, not left stale at 'unknown'
  });

  it('makes a new dehydration key on the next start when the tail fails', async () => {
    // The key saved here is gone from the new secret storage, so a device made with it would
    // collect message keys that the new recovery key can never reach.
    TestBed.configureTestingModule({ providers: [savedPreferences()] });
    const { svc, crypto, client } = setup({ defaultKeyId: 'old-key' });
    crypto.bootstrapSecretStorage.mockRejectedValue(new Error('network down'));
    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER)),
    ).rejects.toMatchObject({ partial: true });
    expect(crypto.startDehydration).not.toHaveBeenCalled();

    await TestBed.inject(TrustDehydrationService).start(
      client as never,
      'resume',
    );

    expect(crypto.startDehydration).toHaveBeenCalledExactlyOnceWith({
      createNewKey: true,
      rehydrate: false,
    });
  });

  it.each([
    ['published', true],
    ['refused', false],
  ])(
    'remembers whom the Account had verified only once the reset is %s',
    async (_case, accepted) => {
      const { svc, crypto, client, uploadIdentity } = setup();
      client.getAccountData.mockReturnValue({
        getContent: () => ({ '@bob:hs': ['!dm:hs'], '@carol:hs': ['!c:hs'] }),
      });
      let identity = 'old';
      crypto.getUserVerificationStatus.mockImplementation(
        async (userId: string) => ({
          isCrossSigningVerified: () =>
            identity === 'old' && userId === '@bob:hs',
        }),
      );
      if (!accepted) uploadIdentity.mockRejectedValue(new Error('refused'));
      crypto.resetEncryption.mockImplementation(async (authorize) => {
        await authorize(uploadIdentity);
        identity = 'new';
      });

      await firstValueFrom(
        svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER),
      ).catch(() => undefined);

      expect((await keysAtOwnReset(crypto)) ?? {}).toEqual(
        accepted ? { '@bob:hs': 'KEY-@bob:hs' } : {},
      );
    },
  );

  it('has no key to hand over when the tail fails before minting one', async () => {
    const { svc, crypto } = setup({ defaultKeyId: 'old-key' });
    crypto.createRecoveryKeyFromPassphrase.mockRejectedValue(new Error('boom'));

    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER)),
    ).rejects.toMatchObject({
      kind: 'partial-update',
      partial: true,
      recoveryKey: null,
    });
  });

  it('gives up on a destructive tail that stops answering, and says it may be half-done', async () => {
    // bootstrapSecretStorage is ~6 echo-waiting account-data writes plus the backup
    // deletions. Each request has the client deadline, but the sequence still needs one
    // whole-operation bound so a stalled sync cannot keep the new 4S key live while its
    // recovery key is never shown.
    vi.useFakeTimers();
    try {
      const { svc, crypto } = setup({
        defaultKeyId: 'old-key',
        deviceVerified: true,
      });
      crypto.bootstrapSecretStorage.mockReturnValue(
        new Promise(() => undefined),
      );
      crypto.isCrossSigningReady.mockResolvedValue(true);
      crypto.isSecretStorageReady.mockResolvedValue(true);

      const failure = firstValueFrom(
        svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER),
      );
      // Not "timed out": a timeout here cannot undo anything the tail already did, so
      // the user has to be told where to look rather than just that it failed.
      const assertion = expect(failure).rejects.toMatchObject({
        operation: 'reset-recovery',
        kind: 'partial-update',
        recovery: 'review-security-settings',
        partial: true,
      });
      await vi.advanceTimersByTimeAsync(200_000);
      await assertion;

      expect(svc.status()).toBe('ready'); // the finally still recomputed it
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits out a slow destructive tail rather than a stalled one', async () => {
    // The budget is deliberately above the ~110s a dead /sync long-poll takes to be
    // noticed (pollTimeout 30s + BUFFER_PERIOD_MS 80s), so a tail the sync loop is about
    // to unblock is not aborted and reported as half-failed.
    vi.useFakeTimers();
    try {
      const { svc, crypto } = setup({ defaultKeyId: 'old-key' });
      crypto.bootstrapSecretStorage.mockReturnValue(
        new Promise((resolve) => setTimeout(resolve, 120_000)),
      );

      const shown = firstValueFrom(
        svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER),
      );
      const assertion = expect(shown).resolves.toBe('EsTRecoveryKey');
      await vi.advanceTimersByTimeAsync(200_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('resetRecovery for an account without a password', () => {
  const oauthError = () =>
    new MatrixError({ flows: [{ stages: ['m.oauth'] }], session: 's' }, 401);

  it('goes on once the person confirmed it on the page of the homeserver', async () => {
    const { svc, uploadIdentity } = setup({ defaultKeyId: 'old-key' });
    uploadIdentity
      .mockRejectedValueOnce(ssoOnlyUiaError())
      .mockRejectedValueOnce(ssoOnlyUiaError()); // said done too early
    const prompt = vi.fn();
    const confirm = vi.fn().mockResolvedValue(true);

    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', prompt, confirm)),
    ).resolves.toBe('EsTRecoveryKey');

    const url = 'https://hs/auth/m.login.sso/fallback/web?session=s';
    expect(confirm.mock.calls).toEqual([
      [{ url, pending: false }],
      [{ url, pending: true }],
    ]);
    expect(uploadIdentity).toHaveBeenLastCalledWith({ session: 's' });
    expect(prompt).not.toHaveBeenCalled();
  });

  it('asks for approval on the page of the OAuth provider, then goes on', async () => {
    const { svc, uploadIdentity } = setup({
      providerManagement: {
        url: 'https://auth.example/account',
        actionsSupported: ['org.matrix.cross_signing_reset'],
      },
    });
    uploadIdentity.mockRejectedValueOnce(oauthError());
    const confirm = vi.fn().mockResolvedValue(true);

    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', vi.fn(), confirm)),
    ).resolves.toBe('EsTRecoveryKey');

    expect(confirm).toHaveBeenCalledExactlyOnceWith({
      url: 'https://auth.example/account?action=org.matrix.cross_signing_reset',
      pending: false,
    });
  });

  it('changes nothing when the OAuth provider has no page for it', async () => {
    const { svc, crypto, uploadIdentity } = setup();
    uploadIdentity.mockRejectedValue(oauthError());
    const confirm = vi.fn();

    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', vi.fn(), confirm)),
    ).rejects.toMatchObject({
      kind: 'provider-action-required',
      recovery: 'open-provider',
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(crypto.bootstrapSecretStorage).not.toHaveBeenCalled();
  });

  it('discards a confirmation given after another account came on screen', async () => {
    const { svc, activeUserId, uploadIdentity } = setup();
    uploadIdentity.mockRejectedValue(ssoOnlyUiaError());

    await expect(
      firstValueFrom(
        svc.resetRecovery('@me:hs', vi.fn(), async () => {
          activeUserId.set('@b:hs');
          return true;
        }),
      ),
    ).rejects.toMatchObject({ kind: 'stale-state' });
    expect(uploadIdentity).toHaveBeenCalledExactlyOnceWith(null);
  });
});

describe('resetRecovery when another account becomes active', () => {
  const SWITCHED = {
    operation: 'reset-recovery',
    kind: 'stale-state',
    message: 'Nothing was reset: you switched account while this was open.',
  };

  it('refuses a reset asked for an account that is no longer on screen', async () => {
    const { svc, crypto, activeUserId } = setup({ defaultKeyId: 'old-key' });
    const prompt = vi.fn().mockResolvedValue('pw');
    activeUserId.set('@b:hs');

    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', prompt, NO_BROWSER)),
    ).rejects.toMatchObject(SWITCHED);

    expect(prompt).not.toHaveBeenCalled();
    expect(crypto.resetEncryption).not.toHaveBeenCalled();
  });

  it('does not ask for a password once the switch lands before the prompt', async () => {
    const { svc, crypto, activeUserId, uploadIdentity } = setup();
    const prompt = vi.fn().mockResolvedValue('pw');
    uploadIdentity.mockImplementation(async () => {
      activeUserId.set('@b:hs');
      throw uiaError('upload');
    });

    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', prompt, NO_BROWSER)),
    ).rejects.toMatchObject(SWITCHED);

    expect(prompt).not.toHaveBeenCalled();
    expect(crypto.bootstrapSecretStorage).not.toHaveBeenCalled();
  });

  it('discards a password typed after the switch, unsent', async () => {
    const { svc, crypto, activeUserId, uploadIdentity } = setup();

    await expect(
      firstValueFrom(
        svc.resetRecovery(
          '@me:hs',
          async () => {
            activeUserId.set('@b:hs');
            return 'password-of-b';
          },
          NO_BROWSER,
        ),
      ),
    ).rejects.toMatchObject(SWITCHED);

    // Only the unauthenticated request: the typed password was never sent.
    expect(uploadIdentity).toHaveBeenCalledExactlyOnceWith(null);
    expect(crypto.bootstrapSecretStorage).not.toHaveBeenCalled();
  });

  it('finishes for the account it started on once the identity is published', async () => {
    const { svc, crypto, matrix, activeUserId } = setup();
    crypto.resetEncryption.mockImplementation(async (authorize) => {
      await authorize(async () => ({}));
      activeUserId.set('@b:hs');
      ngMocks.stubMember(matrix, 'clientFor', (() => null) as never);
    });

    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER)),
    ).resolves.toBe('EsTRecoveryKey');
    expect(crypto.bootstrapSecretStorage).toHaveBeenCalledOnce();
  });

  it('says the account is not signed in when it is on screen without a live client', async () => {
    const { svc, matrix, crypto } = setup();
    ngMocks.stubMember(matrix, 'clientFor', (() => null) as never);
    const prompt = vi.fn().mockResolvedValue('pw');

    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', prompt, NO_BROWSER)),
    ).rejects.toMatchObject({
      operation: 'reset-recovery',
      kind: 'not-ready',
      message: 'Nothing was reset: this account is not signed in.',
    });

    expect(prompt).not.toHaveBeenCalled();
    expect(crypto.resetEncryption).not.toHaveBeenCalled();
  });
});

describe('resetRecovery and the dehydrated device', () => {
  it('starts a new dehydrated device after the reset', async () => {
    const order: string[] = [];
    const { svc, crypto } = setup({ defaultKeyId: 'old-key' });
    crypto.bootstrapSecretStorage.mockImplementation(
      async () => void order.push('storage'),
    );
    crypto.startDehydration.mockImplementation(
      async () => void order.push('dehydration'),
    );

    await firstValueFrom(
      svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER),
    );

    await vi.waitFor(() =>
      expect(crypto.startDehydration).toHaveBeenCalledExactlyOnceWith({
        createNewKey: true,
        rehydrate: false,
      }),
    );
    expect(order).toEqual(['storage', 'dehydration']);
  });

  it('starts no dehydrated device when the reset fails partway', async () => {
    const { svc, crypto } = setup({ defaultKeyId: 'old-key' });
    crypto.bootstrapSecretStorage.mockRejectedValue(new Error('network down'));

    await expect(
      firstValueFrom(svc.resetRecovery('@me:hs', async () => 'pw', NO_BROWSER)),
    ).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve));

    expect(crypto.startDehydration).not.toHaveBeenCalled();
  });
});
