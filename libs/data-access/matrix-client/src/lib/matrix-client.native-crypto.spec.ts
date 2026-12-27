import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { createClient } from 'matrix-js-sdk';
import { firstValueFrom, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CryptoStoreKeyService,
  type NativeCryptoHost,
  SessionStorageService,
  nativeCryptoHost,
} from '@trinity/platform-native';
import type { MatrixSession } from '@trinity/util/matrix';
import {
  type CryptoLostOutcome,
  MatrixClientService,
} from './matrix-client.service';
import { SESSION, fakeClient } from './matrix-client.spec-harness';

vi.mock('@trinity/platform-native', async (importOriginal) => {
  const host = vi.fn(async (): Promise<NativeCryptoHost | null> => null);
  return {
    ...(await importOriginal<typeof import('@trinity/platform-native')>()),
    nativeCryptoHost: host,
    deleteNativeCryptoStore: async (machine: {
      userId: string;
      deviceId: string;
    }) =>
      ((await host())?.deleteStore(machine) ?? Promise.resolve()).then(
        () => 'deleted' as const,
        () => 'failed' as const,
      ),
  };
});

const storeMock = vi.hoisted(() => ({ startup: vi.fn(), destroy: vi.fn() }));

vi.mock('matrix-js-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('matrix-js-sdk')>();
  return {
    ...actual,
    createClient: vi.fn(),
    IndexedDBStore: class {
      startup = storeMock.startup;
      destroy = storeMock.destroy;
    },
  };
});

vi.mock('@trinity/util/matrix', async (importOriginal) => {
  const { of: rxOf } = await import('rxjs');
  return {
    ...(await importOriginal<typeof import('@trinity/util/matrix')>()),
    preloadCryptoWasm: () => rxOf(undefined),
  };
});

const NATIVE: MatrixSession = {
  ...SESSION,
  cryptoPrefix: 'trinity-crypto:@me:hs:DEV',
};

/** A native host whose machine-lost listeners the test can fire. */
function fakeHost() {
  const lost = new Map<string, () => void>();
  const host = {
    install: vi.fn(async () => undefined),
    onMachineLost: vi.fn(
      (userId: string, deviceId: string, listener: () => void) => {
        lost.set(`${userId}|${deviceId}`, listener);
        return () => lost.delete(`${userId}|${deviceId}`);
      },
    ),
    deleteStore: vi.fn(async (_machine: unknown) => undefined),
    keyLost: vi.fn(async () => false),
    sweep: vi.fn(async () => undefined),
    wipeAll: vi.fn(async () => 'deleted' as const),
  } satisfies NativeCryptoHost;
  return { host, lost };
}

function setup(host: NativeCryptoHost | null) {
  const client = fakeClient();
  vi.mocked(createClient).mockReturnValue(client as never);
  TestBed.configureTestingModule({
    providers: [
      MatrixClientService,
      MockProvider(SessionStorageService, {
        cryptoStoreGone: vi.fn(async () => false),
      }),
      MockProvider(CryptoStoreKeyService),
    ],
  });
  vi.mocked(nativeCryptoHost).mockResolvedValue(host);
  const storage = TestBed.inject(SessionStorageService);
  vi.mocked(storage.load).mockReturnValue(of(null));
  vi.mocked(storage.record).mockReturnValue(of(null));
  const storeKeys = TestBed.inject(CryptoStoreKeyService);
  return {
    svc: TestBed.inject(MatrixClientService),
    client,
    storage,
    storeKeys,
  };
}

describe('MatrixClientService on native crypto', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('installs the shim and opens a native session without a store key', async () => {
    const { host } = fakeHost();
    const { svc, client, storeKeys } = setup(host);

    await expect(
      firstValueFrom(svc.restorePersisted(NATIVE, 'activate')),
    ).resolves.toEqual({ kind: 'ready' });

    expect(host.install).toHaveBeenCalledTimes(1);
    expect(storeKeys.read).not.toHaveBeenCalled();
    expect(client.initRustCrypto).toHaveBeenCalledWith({
      cryptoDatabasePrefix: NATIVE.cryptoPrefix,
    });
  });

  it('counts a native store as encrypted: its key is held in native code', async () => {
    const { svc } = setup(fakeHost().host);

    await firstValueFrom(svc.restorePersisted(NATIVE, 'activate'));

    expect(svc.cryptoStoreEncrypted()).toBe(true);
  });

  it('names the crypto device of a native session only', async () => {
    const native = setup(fakeHost().host);
    await firstValueFrom(native.svc.restorePersisted(NATIVE, 'activate'));
    expect(native.svc.nativeDevice(NATIVE.userId)).toBe(NATIVE.deviceId);
    expect(native.svc.nativeDevice('@nobody:hs')).toBeUndefined();

    TestBed.resetTestingModule();
    const wasm = setup(null);
    await firstValueFrom(wasm.svc.restorePersisted(SESSION, 'activate'));
    expect(wasm.svc.nativeDevice(SESSION.userId)).toBeUndefined();
  });

  it('names a live account in its pushes by its sign-in, not its user ID', async () => {
    const { svc } = setup(null);
    await firstValueFrom(
      svc.restorePersisted({ ...SESSION, lineage: 'sign-in-1' }, 'activate'),
    );

    expect(svc.pushTag(SESSION.userId)).toBe('sign-in-1');
    expect(svc.pushTag('@nobody:hs')).toBeUndefined();
  });

  it('asks for a sign-in when a phone session has no native store, and opens nothing', async () => {
    const { host } = fakeHost();
    host.keyLost.mockResolvedValue(true);
    const { svc, client } = setup(host);

    await expect(
      firstValueFrom(svc.restorePersisted(SESSION, 'activate')),
    ).resolves.toEqual({ kind: 'failed', failure: 'crypto-store-key-lost' });

    expect(client.initRustCrypto).not.toHaveBeenCalled();
    expect(host.install).not.toHaveBeenCalled();
    expect(svc.softLoggedOut()).toEqual([SESSION.userId]);
  });

  it('stops the client and reports the account when its machine is lost', async () => {
    const { host, lost } = fakeHost();
    const { svc, client } = setup(host);
    const reported: CryptoLostOutcome[] = [];
    svc.cryptoLost.subscribe((outcome) => reported.push(outcome));
    await firstValueFrom(svc.restorePersisted(NATIVE, 'activate'));
    client.stopClient.mockClear();

    lost.get(`${NATIVE.userId}|${NATIVE.deviceId}`)!();

    expect(client.stopClient).toHaveBeenCalledTimes(1);
    expect(reported).toEqual([
      {
        accountId: NATIVE.userId,
        role: 'active',
        kind: 'failed',
        failure: 'crypto-failure',
      },
    ]);
  });

  it('deletes the native store on sign-out, after the client stopped, and stops listening', async () => {
    const { host, lost } = fakeHost();
    const { svc, client } = setup(host);
    await firstValueFrom(svc.restorePersisted(NATIVE, 'activate'));

    await firstValueFrom(svc.remove(NATIVE.userId));

    await vi.waitFor(() =>
      expect(host.deleteStore).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: NATIVE.userId,
          deviceId: NATIVE.deviceId,
        }),
      ),
    );
    expect(client.stopClient.mock.invocationCallOrder[0]).toBeLessThan(
      host.deleteStore.mock.invocationCallOrder[0],
    );
    expect(lost.size).toBe(0);
  });

  it('deletes the native store on sign-out while clearStores is still blocked', async () => {
    const { host } = fakeHost();
    const { svc, client } = setup(host);
    await firstValueFrom(svc.restorePersisted(NATIVE, 'activate'));
    client.clearStores.mockReturnValue(new Promise(() => undefined));

    await firstValueFrom(svc.remove(NATIVE.userId));

    await vi.waitFor(() =>
      expect(host.deleteStore).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: NATIVE.userId,
          deviceId: NATIVE.deviceId,
        }),
      ),
    );
  });

  it('deletes the native store of a signed-out account that is not running', async () => {
    vi.stubGlobal('indexedDB', { deleteDatabase: vi.fn() });
    const { host } = fakeHost();
    const { svc, storage } = setup(host);
    vi.mocked(storage.record).mockReturnValue(of(NATIVE));

    await firstValueFrom(svc.remove(NATIVE.userId));

    await vi.waitFor(() =>
      expect(host.deleteStore).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: NATIVE.userId,
          deviceId: NATIVE.deviceId,
        }),
      ),
    );
  });

  it('reports a native store it could not delete on sign-out, still removing the account', async () => {
    const { host } = fakeHost();
    host.deleteStore.mockRejectedValue(new Error('StoreUnavailable'));
    const { svc, client } = setup(host);
    await firstValueFrom(svc.restorePersisted(NATIVE, 'activate'));

    await expect(firstValueFrom(svc.remove(NATIVE.userId))).rejects.toThrow(
      /could not be deleted/,
    );
    expect(client.stopClient).toHaveBeenCalled();
    expect(svc.accountIds()).toEqual([]);
  });

  it('reports a native store it could not delete for an account that is not running', async () => {
    vi.stubGlobal('indexedDB', { deleteDatabase: vi.fn() });
    const { host } = fakeHost();
    host.deleteStore.mockRejectedValue(new Error('StoreUnavailable'));
    const { svc, storage } = setup(host);
    vi.mocked(storage.record).mockReturnValue(of(NATIVE));

    await expect(firstValueFrom(svc.remove(NATIVE.userId))).rejects.toThrow(
      /could not be deleted/,
    );
  });
});
