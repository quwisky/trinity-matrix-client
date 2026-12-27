import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrustMatrixClient } from '@trinity/data-access/matrix-client';
import * as wasm from '@matrix-org/matrix-sdk-crypto-wasm';
import { ClientEvent, ConnectionError, MatrixError } from 'matrix-js-sdk';
import { CryptoEvent } from 'matrix-js-sdk/lib/crypto-api';
import { DehydratedDeviceManager } from 'matrix-js-sdk/lib/rust-crypto/DehydratedDeviceManager';
import { ServerSideSecretStorageImpl } from 'matrix-js-sdk/lib/secret-storage';
import {
  TrustDehydrationService,
  type DehydrationStart,
} from './trust-dehydration';
import { savedPreferences, setup } from './trust.spec-harness';

beforeEach(() => TestBed.resetTestingModule());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function start(
  client: unknown,
  how: DehydrationStart = 'resume',
): Promise<void> {
  return TestBed.inject(TrustDehydrationService).start(
    client as TrustMatrixClient,
    how,
  );
}

describe('TrustDehydrationService.start', () => {
  it.each([
    ['resume', { onlyIfKeyCached: true, rehydrate: false }],
    ['unlocked', {}],
    ['new-key', { createNewKey: true, rehydrate: false }],
  ] as const)('passes the %s options', async (how, options) => {
    const { client, crypto } = setup();

    await start(client, how);

    expect(crypto.startDehydration).toHaveBeenCalledExactlyOnceWith(options);
  });

  it('skips a server without MSC3814', async () => {
    const { client, crypto } = setup();
    crypto.isDehydrationSupported.mockResolvedValue(false);

    await start(client);

    expect(crypto.startDehydration).not.toHaveBeenCalled();
  });

  it('skips a server whose support probe fails', async () => {
    const { client, crypto } = setup();
    crypto.isDehydrationSupported.mockRejectedValue(new Error('offline'));

    await expect(start(client)).resolves.toBeUndefined();
    expect(crypto.startDehydration).not.toHaveBeenCalled();
  });

  it('does nothing without crypto', async () => {
    const { client } = setup({ hasCrypto: false });

    await expect(start(client)).resolves.toBeUndefined();
  });

  it('never rejects, and leaves a debug line saying why', async () => {
    const { client, crypto } = setup();
    const failure = new Error('Device dehydration requires cross-signing');
    crypto.startDehydration.mockRejectedValue(failure);
    const debug = vi
      .spyOn(console, 'debug')
      .mockImplementation(() => undefined);

    await expect(start(client)).resolves.toBeUndefined();
    expect(debug).toHaveBeenCalledWith(
      "Couldn't start the dehydrated device.",
      failure,
    );
  });

  it('resumes each client once, however often its Account comes back', async () => {
    const { client, crypto } = setup();

    await start(client, 'resume');
    await start(client, 'resume');
    await start(client, 'unlocked');

    expect(crypto.startDehydration.mock.calls).toEqual([
      [{ onlyIfKeyCached: true, rehydrate: false }],
      [{}],
    ]);
  });

  it('tries a failed resume again the next time its Account comes back', async () => {
    const { client, crypto } = setup();
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    crypto.isDehydrationSupported.mockRejectedValueOnce(new Error('offline'));

    await start(client, 'resume');
    await start(client, 'resume');

    expect(crypto.startDehydration).toHaveBeenCalledExactlyOnceWith({
      onlyIfKeyCached: true,
      rehydrate: false,
    });
  });

  describe('a start that did not finish', () => {
    const REHYDRATES = [{}];
    const REPLACES = [{ onlyIfKeyCached: true, rehydrate: false }];
    const NEW_KEY = [{ createNewKey: true, rehydrate: false }];

    /** A page load on this device: `stored` is what outlives it. */
    function load(stored = new Map<string, string>()) {
      TestBed.resetTestingModule();
      vi.spyOn(console, 'debug').mockImplementation(() => undefined);
      TestBed.configureTestingModule({
        providers: [savedPreferences(stored)],
      });
      return { ...setup(), stored };
    }

    it('a rehydration is taken up when the Account comes back, not replaced', async () => {
      const { client, crypto } = load();
      await start(client, 'resume');
      crypto.startDehydration.mockClear();
      crypto.startDehydration.mockRejectedValueOnce(new Error('offline'));

      await start(client, 'unlocked');
      await start(client, 'resume');
      await start(client, 'resume');

      expect(crypto.startDehydration.mock.calls).toEqual([
        REHYDRATES,
        REHYDRATES,
      ]);
    });

    it('a rehydration is taken up when the server could not even be asked', async () => {
      const { client, crypto } = load();
      crypto.isDehydrationSupported.mockRejectedValueOnce(new Error('offline'));

      await start(client, 'unlocked');
      await start(client, 'resume');

      expect(crypto.startDehydration.mock.calls).toEqual([REHYDRATES]);
    });

    it('a rehydration is taken up after a reload in the middle of it', async () => {
      const first = load();
      first.crypto.startDehydration.mockReturnValue(
        new Promise<void>(() => undefined),
      );
      void start(first.client, 'unlocked');
      await vi.waitFor(() =>
        expect(first.crypto.startDehydration).toHaveBeenCalled(),
      );

      const second = load(first.stored);
      await start(second.client, 'resume');
      expect(second.crypto.startDehydration.mock.calls).toEqual([REHYDRATES]);

      const third = load(first.stored);
      await start(third.client, 'resume');
      expect(third.crypto.startDehydration.mock.calls).toEqual([REPLACES]);
    });

    it('a rehydration is not overtaken by a start for the same client', async () => {
      const { client, crypto } = load();
      let finish = (): void => undefined;
      crypto.startDehydration.mockReturnValueOnce(
        new Promise<void>((resolve) => (finish = resolve)),
      );

      const unlocked = start(client, 'unlocked');
      const resumed = start(client, 'resume');
      await vi.waitFor(() =>
        expect(crypto.startDehydration).toHaveBeenCalledOnce(),
      );
      await new Promise((resolve) => setTimeout(resolve));
      expect(crypto.startDehydration).toHaveBeenCalledOnce();

      finish();
      await Promise.all([unlocked, resumed]);
      expect(crypto.startDehydration.mock.calls).toEqual([
        REHYDRATES,
        REPLACES,
      ]);
    });

    it('a rehydration is forgotten once a reset replaced the device', async () => {
      const { client, crypto } = load();
      crypto.startDehydration.mockRejectedValueOnce(new Error('offline'));
      await start(client, 'unlocked');
      await start(client, 'new-key');
      crypto.startDehydration.mockClear();

      await start(client, 'resume');

      expect(crypto.startDehydration.mock.calls).toEqual([REPLACES]);
    });

    // A resume with the key saved before would upload a device the new recovery key can't open.
    it('a new key is still made when the Account comes back', async () => {
      const { client, crypto } = load();
      crypto.isDehydrationSupported.mockRejectedValueOnce(new Error('offline'));

      await start(client, 'new-key');
      await start(client, 'resume');
      await start(client, 'resume');

      expect(crypto.startDehydration.mock.calls).toEqual([NEW_KEY]);
    });

    it('a new key is still made after reloads, at the latest with the recovery key', async () => {
      const first = load();
      first.crypto.startDehydration.mockRejectedValue(new Error('offline'));
      await start(first.client, 'new-key');

      // The recovery key is not in memory after a reload, so storing the new key fails.
      const second = load(first.stored);
      second.crypto.startDehydration.mockRejectedValue(new Error('no key'));
      await start(second.client, 'resume');
      expect(second.crypto.startDehydration.mock.calls).toEqual([NEW_KEY]);

      const third = load(first.stored);
      await start(third.client, 'unlocked');
      expect(third.crypto.startDehydration.mock.calls).toEqual([NEW_KEY]);

      const fourth = load(first.stored);
      await start(fourth.client, 'resume');
      expect(fourth.crypto.startDehydration.mock.calls).toEqual([REPLACES]);
    });

    // A reset deletes the recovery key the dehydration key was stored with, but not that copy.
    it('a new key is made though the one in secret storage can no longer be opened', async () => {
      await wasm.initAsync();
      const machine = await wasm.OlmMachine.initialize(
        new wasm.UserId('@me:hs'),
        new wasm.DeviceId('DEVICE'),
      );
      await machine.bootstrapCrossSigning(true);
      const recoveryKey = new Uint8Array(32).fill(1);
      const accountData = new Map<string, unknown>();
      const secretStorage = new ServerSideSecretStorageImpl(
        {
          getAccountDataFromServer: async (type: string) =>
            accountData.get(type) ?? null,
          setAccountData: async (type: string, content: unknown) => {
            accountData.set(type, content);
            return {};
          },
        } as never,
        {
          getSecretStorageKey: async ({ keys }) => [
            Object.keys(keys)[0],
            recoveryKey,
          ],
        },
      );
      const addRecoveryKey = async () => {
        const { keyId } = await secretStorage.addKey(
          'm.secret_storage.v1.aes-hmac-sha2',
          { key: recoveryKey },
        );
        await secretStorage.setDefaultKeyId(keyId);
        return keyId;
      };
      const oldKeyId = await addRecoveryKey();
      await secretStorage.store('org.matrix.msc3814', 'old key');
      accountData.set(`m.secret_storage.key.${oldKeyId}`, {});
      const newKeyId = await addRecoveryKey();

      const upload = vi.fn(async () => undefined);
      const manager = new DehydratedDeviceManager(
        { info: vi.fn(), error: vi.fn() } as never,
        machine,
        {
          authedRequest: async () => {
            throw new MatrixError({ errcode: 'M_NOT_FOUND' }, 404);
          },
        } as never,
        { makeOutgoingRequest: upload } as never,
        secretStorage,
      );
      const { client, crypto } = load();
      await TestBed.inject(TrustDehydrationService).oweNewKey(
        client as unknown as TrustMatrixClient,
      );
      crypto.startDehydration.mockImplementation((options) =>
        manager.start(options),
      );

      await start(client, 'unlocked');
      manager.stop();

      expect(upload).toHaveBeenCalledOnce();
      await expect(
        secretStorage.isStored('org.matrix.msc3814'),
      ).resolves.toHaveProperty([newKeyId]);
    });

    it('a new key owed since a start began is still made after that start stored one', async () => {
      const { client, crypto } = load();
      const owe = () =>
        TestBed.inject(TrustDehydrationService).oweNewKey(
          client as unknown as TrustMatrixClient,
        );
      await owe();
      crypto.startDehydration.mockImplementationOnce(async () => {
        await owe();
        keyStored(client);
      });

      await start(client, 'unlocked');
      await start(client, 'resume');

      expect(crypto.startDehydration.mock.calls).toEqual([NEW_KEY, NEW_KEY]);
    });

    /** What the SDK says once a dehydration key is in secret storage and saved on this device. */
    const keyStored = (client: { emit: (event: string) => void }) =>
      client.emit(CryptoEvent.DehydrationKeyCached);

    it('a new key is not made again once stored, though the device was never uploaded', async () => {
      const first = load();
      first.crypto.startDehydration.mockImplementation(() => {
        keyStored(first.client);
        return new Promise<void>(() => undefined);
      });
      void start(first.client, 'new-key');
      await vi.waitFor(() =>
        expect(first.crypto.startDehydration).toHaveBeenCalled(),
      );

      const second = load(first.stored);
      await start(second.client, 'resume');

      expect(second.crypto.startDehydration.mock.calls).toEqual([REPLACES]);
    });

    it('a new key stored before the connection dropped is used by the next try', async () => {
      vi.useFakeTimers();
      const { client, crypto } = load();
      crypto.startDehydration.mockImplementationOnce(async () => {
        keyStored(client);
        throw new ConnectionError('offline');
      });

      const started = start(client, 'new-key');
      await vi.runAllTimersAsync();
      await started;

      expect(crypto.startDehydration.mock.calls).toEqual([NEW_KEY, REPLACES]);
    });

    it('is taken up when syncing recovers from a longer outage, and only then', async () => {
      vi.useFakeTimers();
      const { client, crypto } = load();
      crypto.startDehydration.mockRejectedValue(new ConnectionError('offline'));
      const started = start(client, 'new-key');
      await vi.runAllTimersAsync();
      await started;
      crypto.startDehydration.mockReset();

      client.emit(ClientEvent.Sync, 'SYNCING', 'SYNCING');
      client.emit(ClientEvent.Sync, 'RECONNECTING', 'SYNCING');
      await vi.runAllTimersAsync();
      expect(crypto.startDehydration).not.toHaveBeenCalled();

      client.emit(ClientEvent.Sync, 'SYNCING', 'CATCHUP');
      await vi.runAllTimersAsync();
      client.emit(ClientEvent.Sync, 'SYNCING', 'CATCHUP');
      await vi.runAllTimersAsync();
      expect(crypto.startDehydration.mock.calls).toEqual([NEW_KEY]);
    });

    it('is tried again by itself when the connection drops for a moment', async () => {
      vi.useFakeTimers();
      const { client, crypto } = load();
      crypto.startDehydration.mockRejectedValueOnce(
        new ConnectionError('offline'),
      );

      const started = start(client, 'new-key');
      await vi.runAllTimersAsync();
      await started;

      expect(crypto.startDehydration.mock.calls).toEqual([NEW_KEY, NEW_KEY]);
    });
  });
});
