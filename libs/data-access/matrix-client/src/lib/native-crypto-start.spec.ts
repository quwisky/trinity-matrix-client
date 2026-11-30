import type { NativeCryptoHost } from '@trinity/platform-native';
import type { MatrixSession } from '@trinity/util/matrix';
import type { MatrixClient } from 'matrix-js-sdk';
import { describe, expect, it, vi } from 'vitest';
import { MatrixClientStartupError } from './account-start-failure';
import {
  CryptoBackendMismatchError,
  cryptoBackendFor,
  startCrypto,
} from './native-crypto-start';

describe('cryptoBackendFor', () => {
  it.each([
    // nativeAvailable, mark, newDevice → backend
    [true, undefined, true, 'native'],
    [true, 'native', true, 'native'],
    [false, undefined, true, 'wasm'],
    [false, 'native', true, 'wasm'],
    [true, 'native', false, 'native'],
    [true, undefined, false, 'refuse'],
    [false, 'native', false, 'refuse'],
    [false, undefined, false, 'wasm'],
  ] as const)(
    'native %s, mark %s, new device %s: %s',
    (nativeAvailable, mark, newDevice, backend) => {
      expect(cryptoBackendFor({ nativeAvailable, mark, newDevice })).toBe(
        backend,
      );
    },
  );

  it('keeps a session saved before the mark existed on WASM', () => {
    const stored = JSON.parse(
      '{"baseUrl":"https://hs","userId":"@a:hs","deviceId":"D","cryptoStoreKeyed":true}',
    ) as { cryptoBackend?: 'native' };
    expect(
      cryptoBackendFor({
        nativeAvailable: false,
        mark: stored.cryptoBackend,
        newDevice: false,
      }),
    ).toBe('wasm');
  });
});

const SESSION = {
  baseUrl: 'https://hs',
  userId: '@a:hs',
  deviceId: 'D',
  accessToken: 't',
} as MatrixSession;

function start(
  host: NativeCryptoHost | null,
  session: MatrixSession,
  open: (key: Uint8Array | null) => Promise<void> = async () => undefined,
  storageKey: Promise<Uint8Array | null> = Promise.resolve(null),
  newDevice = false,
) {
  return startCrypto(
    MatrixClientStartupError,
    async () => host,
    session,
    newDevice,
    () => null,
    new Map<string, { client: MatrixClient }>(),
    { next: vi.fn() },
    () => null,
    vi.fn(),
    storageKey,
    open,
  );
}

const nativeHost = () =>
  ({
    install: vi.fn(async () => undefined),
    onMachineLost: vi.fn(() => () => undefined),
    keyLost: vi.fn(async (): Promise<boolean | null> => false),
  }) as unknown as NativeCryptoHost & {
    install: ReturnType<typeof vi.fn>;
    keyLost: ReturnType<typeof vi.fn>;
  };

describe('startCrypto', () => {
  it('installs the shim for a native session on a native host, then opens the store', async () => {
    const host = nativeHost();
    const open = vi.fn(async () => undefined);
    await start(host, { ...SESSION, cryptoBackend: 'native' }, open);
    expect(host.install).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(null);
  });

  it('opens an unmarked session on WASM where crypto is not native', async () => {
    const open = vi.fn(async () => undefined);
    await start(null, SESSION, open);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('refuses a session made by the other backend, opening nothing', async () => {
    const host = nativeHost();
    const open = vi.fn(async () => undefined);
    const refused = await start(host, SESSION, open).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(MatrixClientStartupError);
    expect((refused as MatrixClientStartupError).failure).toBe(
      'crypto-backend-mismatch',
    );
    expect((refused as MatrixClientStartupError).original).toBeInstanceOf(
      CryptoBackendMismatchError,
    );
    expect(host.install).not.toHaveBeenCalled();
    await expect(
      start(null, { ...SESSION, cryptoBackend: 'native' }, open),
    ).rejects.toMatchObject({
      original: { message: expect.stringMatching(/sign out and in again/) },
    });
    expect(open).not.toHaveBeenCalled();
  });

  it('reports a failed open as a crypto failure, a lost native key as a lost store key, and passes a store key failure on', async () => {
    await expect(
      start(null, SESSION, async () => {
        throw new Error('boom');
      }),
    ).rejects.toMatchObject({ failure: 'crypto-failure' });
    await expect(
      start(null, SESSION, async () => {
        throw Object.assign(new Error('the bridge failed'), {
          code: 'KeyUnavailable',
        });
      }),
    ).rejects.toMatchObject({ failure: 'crypto-store-key-lost' });
    const keyLost = new MatrixClientStartupError('crypto-store-key-lost', null);
    await expect(
      start(null, SESSION, undefined, Promise.reject(keyLost)),
    ).rejects.toBe(keyLost);
  });

  it.each([
    ['StoreUnavailable'],
    ['StoreBusy'],
    ['QueueFull'],
    ['TooManyMachines'],
    ['UnknownMachine'],
  ])(
    'reports the plugin’s temporary %s as a store that cannot be opened right now',
    async (code) => {
      await expect(
        start(nativeHost(), { ...SESSION, cryptoBackend: 'native' }, () =>
          Promise.reject(Object.assign(new Error('bridge'), { code })),
        ),
      ).rejects.toMatchObject({ failure: 'crypto-store-unavailable' });
    },
  );

  it('reports a bridge timeout and a machine lost during the start as temporary', async () => {
    for (const error of [
      Object.assign(new Error('timed out'), {
        name: 'NativeBridgeError',
        kind: 'timedOut',
      }),
      Object.assign(new Error('lost'), { name: 'NativeMachineLostError' }),
    ]) {
      await expect(
        start(nativeHost(), { ...SESSION, cryptoBackend: 'native' }, () =>
          Promise.reject(error),
        ),
      ).rejects.toMatchObject({ failure: 'crypto-store-unavailable' });
    }
  });

  it('reports a host check that failed as temporary, opening nothing', async () => {
    const open = vi.fn(async () => undefined);
    await expect(
      startCrypto(
        MatrixClientStartupError,
        () => Promise.reject(new Error('bridge')),
        { ...SESSION, cryptoBackend: 'native' },
        false,
        () => null,
        new Map(),
        { next: vi.fn() },
        () => null,
        vi.fn(),
        Promise.resolve(null),
        open,
      ),
    ).rejects.toMatchObject({ failure: 'crypto-store-unavailable' });
    expect(open).not.toHaveBeenCalled();
  });

  it('reports a shim that could not be installed as temporary', async () => {
    const host = nativeHost();
    host.install.mockRejectedValueOnce(new Error('chunk failed to load'));
    await expect(
      start(host, { ...SESSION, cryptoBackend: 'native' }),
    ).rejects.toMatchObject({ failure: 'crypto-store-unavailable' });
  });

  it('keeps a native store error that is not temporary a crypto failure', async () => {
    await expect(
      start(nativeHost(), { ...SESSION, cryptoBackend: 'native' }, () =>
        Promise.reject(Object.assign(new Error('db'), { code: 'StoreError' })),
      ),
    ).rejects.toMatchObject({ failure: 'crypto-failure' });
  });

  it('refuses a restored native store that is missing or whose key is gone, creating nothing', async () => {
    const host = nativeHost();
    host.keyLost.mockResolvedValueOnce(true);
    const open = vi.fn(async () => undefined);
    await expect(
      start(host, { ...SESSION, cryptoBackend: 'native' }, open),
    ).rejects.toMatchObject({ failure: 'crypto-store-key-lost' });
    // The start waits for the check as long as for the open it guards.
    expect(host.keyLost).toHaveBeenCalledWith(
      expect.objectContaining({ userId: '@a:hs', deviceId: 'D' }),
      'start',
    );
    expect(host.install).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('retries a restore whose store cannot be checked right now, creating nothing', async () => {
    const host = nativeHost();
    host.keyLost.mockResolvedValueOnce(null);
    const open = vi.fn(async () => undefined);
    await expect(
      start(host, { ...SESSION, cryptoBackend: 'native' }, open),
    ).rejects.toMatchObject({ failure: 'crypto-store-unavailable' });
    expect(open).not.toHaveBeenCalled();
  });

  it('creates a new device’s store without asking whether it exists', async () => {
    const host = nativeHost();
    host.keyLost.mockResolvedValue(true);
    const open = vi.fn(async () => undefined);
    await start(
      host,
      { ...SESSION, cryptoBackend: 'native' },
      open,
      undefined,
      true,
    );
    expect(host.keyLost).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });
});
