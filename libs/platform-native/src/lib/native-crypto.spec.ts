import { describe, expect, it, vi } from 'vitest';
import { deleteNativeCryptoStore, nativeCryptoHost } from './native-crypto';

describe('native crypto host', () => {
  it('runs on WASM off Android without loading the plugin', async () => {
    expect(await nativeCryptoHost()).toBeNull();
  });

  it('deletes a store as a no-op where crypto is not native, never rejecting', async () => {
    await expect(
      deleteNativeCryptoStore({ userId: '@a:hs', deviceId: 'D' }),
    ).resolves.toBeUndefined();
  });

  it('deletes a store best-effort where crypto is native', async () => {
    vi.resetModules();
    vi.doMock('@capacitor/core', () => ({
      Capacitor: { getPlatform: () => 'android' },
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
