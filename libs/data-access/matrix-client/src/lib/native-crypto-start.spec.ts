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
) {
  return startCrypto(
    MatrixClientStartupError,
    async () => host,
    session,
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
  }) as unknown as NativeCryptoHost & { install: ReturnType<typeof vi.fn> };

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
});
