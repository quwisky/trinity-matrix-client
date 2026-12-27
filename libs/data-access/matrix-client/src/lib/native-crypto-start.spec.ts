import type { NativeCryptoHost } from '@trinity/platform-native';
import type { MatrixSession } from '@trinity/util/matrix';
import type { MatrixClient } from 'matrix-js-sdk';
import { describe, expect, it, vi } from 'vitest';
import { MatrixClientStartupError } from './account-start-failure';
import { startCrypto } from './native-crypto-start';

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
  storeGone: () => Promise<boolean> = async () => false,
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
    storeGone,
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
  it('installs the shim on a native host, then opens the store', async () => {
    const host = nativeHost();
    const open = vi.fn(async () => undefined);
    await start(host, SESSION, open);
    expect(host.install).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(null);
  });

  it('opens the store on WASM where crypto is not native', async () => {
    const open = vi.fn(async () => undefined);
    await start(null, SESSION, open);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('asks to sign in again for a phone session with no native store, opening nothing', async () => {
    const host = nativeHost();
    host.keyLost.mockResolvedValue(true);
    const open = vi.fn(async () => undefined);
    await expect(start(host, SESSION, open)).rejects.toMatchObject({
      failure: 'crypto-store-key-lost',
    });
    expect(host.install).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('asks to sign in again when an existing device has lost its WASM store, opening nothing', async () => {
    const open = vi.fn(async () => undefined);
    await expect(
      start(null, SESSION, open, undefined, false, async () => true),
    ).rejects.toMatchObject({ failure: 'crypto-store-key-lost' });
    expect(open).not.toHaveBeenCalled();
  });

  it('retries when the WASM store cannot be looked for right now, opening nothing', async () => {
    const open = vi.fn(async () => undefined);
    await expect(
      start(null, SESSION, open, undefined, false, () =>
        Promise.reject(new DOMException('no', 'UnknownError')),
      ),
    ).rejects.toMatchObject({ failure: 'crypto-store-unavailable' });
    expect(open).not.toHaveBeenCalled();
  });

  it('creates a WASM store for a new device without looking for one', async () => {
    const open = vi.fn(async () => undefined);
    await start(null, SESSION, open, undefined, true, async () => true);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('says which backend ran', async () => {
    await expect(start(nativeHost(), SESSION)).resolves.toBe(true);
    await expect(start(null, SESSION)).resolves.toBe(false);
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
        start(nativeHost(), SESSION, () =>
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
        start(nativeHost(), SESSION, () => Promise.reject(error)),
      ).rejects.toMatchObject({ failure: 'crypto-store-unavailable' });
    }
  });

  it('reports a host check that failed as temporary, opening nothing', async () => {
    const open = vi.fn(async () => undefined);
    await expect(
      startCrypto(
        MatrixClientStartupError,
        () => Promise.reject(new Error('bridge')),
        SESSION,
        false,
        () => null,
        new Map(),
        { next: vi.fn() },
        () => null,
        vi.fn(),
        Promise.resolve(null),
        async () => false,
        open,
      ),
    ).rejects.toMatchObject({ failure: 'crypto-store-unavailable' });
    expect(open).not.toHaveBeenCalled();
  });

  it('reports a shim that could not be installed as temporary', async () => {
    const host = nativeHost();
    host.install.mockRejectedValueOnce(new Error('chunk failed to load'));
    await expect(start(host, SESSION)).rejects.toMatchObject({
      failure: 'crypto-store-unavailable',
    });
  });

  it('keeps a native store error that is not temporary a crypto failure', async () => {
    await expect(
      start(nativeHost(), SESSION, () =>
        Promise.reject(Object.assign(new Error('db'), { code: 'StoreError' })),
      ),
    ).rejects.toMatchObject({ failure: 'crypto-failure' });
  });

  it('refuses a restored native store that is missing or whose key is gone, creating nothing', async () => {
    const host = nativeHost();
    host.keyLost.mockResolvedValueOnce(true);
    const open = vi.fn(async () => undefined);
    await expect(start(host, SESSION, open)).rejects.toMatchObject({
      failure: 'crypto-store-key-lost',
    });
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
    await expect(start(host, SESSION, open)).rejects.toMatchObject({
      failure: 'crypto-store-unavailable',
    });
    expect(open).not.toHaveBeenCalled();
  });

  it('creates a new device’s store without asking whether it exists', async () => {
    const host = nativeHost();
    host.keyLost.mockResolvedValue(true);
    const open = vi.fn(async () => undefined);
    await start(host, SESSION, open, undefined, true);
    expect(host.keyLost).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });
});
