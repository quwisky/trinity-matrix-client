import { describe, expect, it, vi } from 'vitest';
import { deleteNativeCryptoStore, nativeCryptoHost } from './native-crypto';

describe('native crypto host', () => {
  it('runs on WASM off the phone apps without loading the plugin', async () => {
    expect(await nativeCryptoHost()).toBeNull();
  });

  it.each(['android', 'ios'])('asks the plugin in the %s app', async (os) => {
    vi.resetModules();
    vi.doMock('@capacitor/core', () => ({
      Capacitor: { isNativePlatform: () => true, getPlatform: () => os },
    }));
    const host = { install: vi.fn() };
    vi.doMock('./native-crypto-host', () => ({ connect: async () => host }));
    const fresh = await import('./native-crypto');
    expect(await fresh.nativeCryptoHost()).toBe(host);
    vi.doUnmock('@capacitor/core');
    vi.doUnmock('./native-crypto-host');
  });

  it('deletes a store as a no-op where crypto is not native, never rejecting', async () => {
    await expect(
      deleteNativeCryptoStore({ userId: '@a:hs', deviceId: 'D' }),
    ).resolves.toBeUndefined();
  });

  it('deletes a store best-effort where crypto is native', async () => {
    vi.resetModules();
    vi.doMock('@capacitor/core', () => ({
      Capacitor: { isNativePlatform: () => true },
    }));
    const deleteStore = vi.fn(async () => {
      throw new Error('gone');
    });
    vi.doMock('./native-crypto-host', () => ({
      connect: async () => ({ deleteStore }),
    }));
    const fresh = await import('./native-crypto');
    await expect(
      fresh.deleteNativeCryptoStore({ userId: '@a:hs', deviceId: 'D' }),
    ).resolves.toBeUndefined();
    expect(deleteStore).toHaveBeenCalledWith({
      userId: '@a:hs',
      deviceId: 'D',
    });
    vi.doUnmock('@capacitor/core');
    vi.doUnmock('./native-crypto-host');
  });
});
