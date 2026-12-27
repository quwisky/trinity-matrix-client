import { TestBed } from '@angular/core/testing';
import { Capacitor } from '@capacitor/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOST_CAPABILITY_NEGOTIATOR,
  HostCapabilitiesService,
  type HostCapabilityManifest,
  type HostCapabilityNegotiator,
  unavailableHostManifest,
} from '@trinity/runtime/host';
import { NEVER, Subject, firstValueFrom, of } from 'rxjs';
import { secureStoragePlugin } from '@trinity/capacitor-app-lock';
import { SecureStorageService } from './secure-storage.service';
import { desktopBridgeFixture } from '@trinity/testing';

// In-memory @capacitor/preferences + the native keychain plugin (hoisted so the
// vi.mock factories can see them).
const { prefs, nativeStore, wrappingKeys } = vi.hoisted(() => ({
  prefs: new Map<string, string>(),
  nativeStore: new Map<string, string>(),
  wrappingKeys: new Map<string, CryptoKey>(),
}));
// jsdom ships no IndexedDB; the web store keys' wrapping keys are held here.
vi.mock('./crypto-store-wrapping-keys', () => ({
  loadWrappingKey: async (id: string) => wrappingKeys.get(id),
  deleteWrappingKey: async (id: string) => {
    wrappingKeys.delete(id);
  },
}));
vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({
      value: prefs.get(key) ?? null,
    }),
    set: async ({ key, value }: { key: string; value: string }) => {
      prefs.set(key, value);
    },
    remove: async ({ key }: { key: string }) => {
      prefs.delete(key);
    },
    keys: async () => ({ keys: [...prefs.keys()] }),
  },
}));
vi.mock('@trinity/capacitor-app-lock', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  secureStoragePlugin: {
    get: async ({ key }: { key: string }) => ({
      value: nativeStore.get(key) ?? null,
    }),
    set: async ({ key, value }: { key: string; value: string }) => {
      nativeStore.set(key, value);
    },
    remove: async ({ key }: { key: string }) => {
      nativeStore.delete(key);
    },
    clear: async () => {
      nativeStore.clear();
    },
  },
}));

function deferredValue<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe('SecureStorageService', () => {
  beforeEach(() => {
    prefs.clear();
    nativeStore.clear();
    wrappingKeys.clear();
  });
  afterEach(() => vi.restoreAllMocks());

  function service(): SecureStorageService {
    TestBed.configureTestingModule({ providers: [SecureStorageService] });
    return TestBed.inject(SecureStorageService);
  }

  it('selects the non-secure web backend when no keychain is available', async () => {
    // jsdom: no trinityDesktop bridge and not a native platform → web fallback.
    expect(await service().isSecure()).toBe(false);
  });

  it('round-trips under a namespaced Preferences key, and removes', async () => {
    const s = service();
    await s.set('accessToken', 'tok');
    expect(await s.get('accessToken')).toBe('tok');
    expect(prefs.get('secure.accessToken')).toBe('tok'); // namespaced, no collision

    await s.remove('accessToken');
    expect(await s.get('accessToken')).toBeNull();
  });

  it('uses the native keychain backend on a native platform', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.spyOn(Capacitor, 'isPluginAvailable').mockReturnValue(true);
    const s = service();

    expect(await s.isSecure()).toBe(true);
    await s.set('accessToken', 'tok');
    expect(nativeStore.get('accessToken')).toBe('tok'); // keychain, not Preferences
    expect(prefs.get('secure.accessToken')).toBeUndefined();
    expect(await s.get('accessToken')).toBe('tok');

    await s.remove('accessToken');
    expect(await s.get('accessToken')).toBeNull();
  });

  describe('read', () => {
    /** Install a desktop bridge whose keychain is available and whose read returns `reply`. */
    function desktopReading(reply: unknown, available = true): void {
      (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
        desktopBridgeFixture({
          capabilities: {
            secureStore: {
              isAvailable: vi.fn().mockResolvedValue(available),
              get: vi.fn().mockResolvedValue(null),
              read: vi.fn().mockResolvedValue(reply),
              set: vi.fn().mockResolvedValue(true),
              delete: vi.fn().mockResolvedValue(undefined),
            } as never,
          },
        });
    }
    afterEach(() => {
      delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
    });

    it.each([
      [
        { kind: 'present', value: 'v' },
        { kind: 'present', value: 'v' },
      ],
      [{ kind: 'absent' }, { kind: 'absent' }],
      [{ kind: 'unavailable' }, { kind: 'unavailable' }],
      // An untrusted reply that is not one of the three is never taken as absent.
      [{ kind: 'present' }, { kind: 'unavailable' }],
      [null, { kind: 'unavailable' }],
    ])(
      'passes the desktop keychain read %j through as %j',
      async (reply, read) => {
        desktopReading(reply);

        expect(await service().read('k')).toEqual(read);
      },
    );

    it('reads through get on a desktop shell without read, never claiming absent', async () => {
      const get = vi
        .fn()
        .mockResolvedValueOnce('v')
        .mockResolvedValueOnce(null);
      (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
        desktopBridgeFixture({
          capabilities: {
            secureStore: {
              isAvailable: vi.fn().mockResolvedValue(true),
              get,
              set: vi.fn().mockResolvedValue(true),
              delete: vi.fn().mockResolvedValue(undefined),
            },
          },
        });
      const s = service();

      expect(await s.read('k')).toEqual({ kind: 'present', value: 'v' });
      // Its get also returns null for an entry it cannot decrypt.
      expect(await s.read('k')).toEqual({ kind: 'unavailable' });
    });

    it('reads natively: an entry, no entry, or a keychain error as unavailable', async () => {
      vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
      vi.spyOn(Capacitor, 'isPluginAvailable').mockReturnValue(true);
      const s = service();
      nativeStore.set('k', 'v');

      expect(await s.read('k')).toEqual({ kind: 'present', value: 'v' });
      expect(await s.read('missing')).toEqual({ kind: 'absent' });
      const get = vi.spyOn(secureStoragePlugin, 'get');
      get.mockRejectedValueOnce({ code: 'storage-unavailable' });
      expect(await s.read('k')).toEqual({ kind: 'unavailable' });
      // A malformed answer is never taken as a missing entry.
      get.mockResolvedValueOnce({ value: 7 } as never);
      expect(await s.read('k')).toEqual({ kind: 'unavailable' });
      get.mockResolvedValueOnce(undefined as never);
      expect(await s.read('k')).toEqual({ kind: 'unavailable' });
    });

    it('reads the plain web store: no entry is absent', async () => {
      const s = service();
      await s.set('k', 'v');

      expect(await s.read('k')).toEqual({ kind: 'present', value: 'v' });
      expect(await s.read('missing')).toEqual({ kind: 'absent' });
    });

    it('says unavailable, not absent, when a desktop keychain fell back to the web store', async () => {
      // The keychain may hold the entry; it just cannot be reached this session.
      desktopReading({ kind: 'unavailable' }, false);

      expect(await service().read('missing')).toEqual({ kind: 'unavailable' });
    });

    it('says absent on a desktop without a usable keychain that never held the entry', async () => {
      desktopReading({ kind: 'absent' }, false);

      expect(await service().read('missing')).toEqual({ kind: 'absent' });
    });

    it('says unavailable when no backend can be selected yet', async () => {
      (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
        desktopBridgeFixture({
          capabilities: {
            secureStore: {
              isAvailable: vi.fn().mockRejectedValue(new Error('no ipc yet')),
            } as never,
          },
        });

      expect(await service().read('k')).toEqual({ kind: 'unavailable' });
    });
  });

  describe('storing without a keychain', () => {
    function desktop(
      available: boolean,
      set: (key: string, value: string) => Promise<boolean> = async () => true,
      held: Record<string, string> = {},
    ) {
      const secureStore = {
        isAvailable: vi.fn().mockResolvedValue(available),
        set: vi.fn(set),
        read: vi.fn(async (key: string) =>
          key in held
            ? { kind: 'present', value: held[key] }
            : { kind: 'absent' },
        ),
        delete: vi.fn(async (key: string) => {
          delete held[key];
        }),
      };
      (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
        desktopBridgeFixture({
          capabilities: { secureStore: secureStore as never },
        });
      return secureStore;
    }
    afterEach(() => {
      delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
    });

    it('is reported only where a host keychain could not be used', async () => {
      expect(await service().withoutKeychain()).toBe(false);
      TestBed.resetTestingModule();

      desktop(true);
      expect(await service().withoutKeychain()).toBe(false);
      TestBed.resetTestingModule();

      desktop(false);
      const s = service();
      expect(await s.isSecure()).toBe(false);
      expect(await s.withoutKeychain()).toBe(true);
    });

    it('warns only about secrets that are actually stored unprotected', async () => {
      // Saved with a keyring, then a launch without one: nothing was written in plaintext.
      desktop(false);
      const s = service();
      expect(await s.withoutKeychain()).toBe(true);
      expect(await s.storesUnprotectedSecrets()).toBe(false);

      await s.set('matrix.accessToken:@me:hs', 'tok');
      expect(await s.storesUnprotectedSecrets()).toBe(true);
    });

    it('reads a secret the shell can open without its keychain, and warns until it is gone', async () => {
      const token = 'matrix.accessToken:@me:hs';
      desktop(false, undefined, { [token]: 'tok' });
      const s = service();

      expect(await s.read(token)).toEqual({ kind: 'present', value: 'tok' });
      expect(await s.get(token)).toBe('tok');
      expect(await s.storesUnprotectedSecrets()).toBe(true);

      await s.remove(token);
      expect(await s.storesUnprotectedSecrets()).toBe(false);
    });

    it('never reports the web store, where no keychain exists', async () => {
      const s = service();
      await s.set('matrix.accessToken:@me:hs', 'tok');
      expect(await s.storesUnprotectedSecrets()).toBe(false);
    });

    it('moves secrets left unprotected into the keychain once it is back', async () => {
      prefs.set('secure.matrix.accessToken:@me:hs', 'tok');
      const store = desktop(true);
      const s = service();

      expect(await s.storesUnprotectedSecrets()).toBe(false);
      expect(store.set).toHaveBeenCalledWith(
        'matrix.accessToken:@me:hs',
        'tok',
      );
      expect(prefs.has('secure.matrix.accessToken:@me:hs')).toBe(false);
    });

    it('stores a moved crypto store key unwrapped, as the keychain expects it', async () => {
      const raw = crypto.getRandomValues(new Uint8Array(32));
      const wrappingKey = await crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      );
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = new Uint8Array(
        await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrappingKey, raw),
      );
      wrappingKeys.set('trinity-crypto:@me:hs:DEV', wrappingKey);
      prefs.set(
        'secure.matrix.cryptoStoreKey:trinity-crypto:@me:hs:DEV',
        btoa(String.fromCharCode(...iv, ...sealed)),
      );
      const store = desktop(true);

      await service().isSecure();

      expect(store.set).toHaveBeenCalledWith(
        'matrix.cryptoStoreKey:trinity-crypto:@me:hs:DEV',
        btoa(String.fromCharCode(...raw)),
      );
      expect(prefs.size).toBe(0);
      expect(wrappingKeys.size).toBe(0);
    });

    it('keeps the keychain’s own value and drops the leftover beside it', async () => {
      prefs.set('secure.matrix.accessToken:@me:hs', 'stale');
      const store = desktop(true, async () => true, {
        'matrix.accessToken:@me:hs': 'newer',
      });

      expect(await service().storesUnprotectedSecrets()).toBe(false);

      expect(store.set).not.toHaveBeenCalled();
      expect(prefs.size).toBe(0);
    });

    it('leaves no older copy in the keychain when a secret is replaced without it', async () => {
      const held = { token: 'of the old device', other: 'kept' };
      desktop(false, undefined, held);
      await service().set('token', 'of the new device');
      expect(held).toEqual({ other: 'kept' });

      // The next launch has its keychain back.
      TestBed.resetTestingModule();
      const store = desktop(true, undefined, held);
      await service().isSecure();
      expect(store.set).toHaveBeenCalledExactlyOnceWith(
        'token',
        'of the new device',
      );
    });

    it('removes a secret from the keychain it cannot open too', async () => {
      const held = { token: 'tok' };
      prefs.set('secure.token', 'tok');
      desktop(false, undefined, held);

      await service().remove('token');

      expect(held).toEqual({});
      expect(prefs.size).toBe(0);
    });

    it('stores and removes nothing when the keychain keeps its copy', async () => {
      prefs.set('secure.token', 'before');
      desktop(false, undefined, { token: 'old' }).delete.mockRejectedValue(
        new Error('nothing deleted'),
      );
      const s = service();

      await expect(s.set('token', 'new')).rejects.toThrow();
      await expect(s.remove('token')).rejects.toThrow();
      expect(prefs.get('secure.token')).toBe('before');
    });

    it('drops a wrapped store key whose wrapping key is gone, so no warning stays', async () => {
      prefs.set(
        'secure.matrix.cryptoStoreKey:trinity-crypto:@me:hs:DEV',
        btoa('not unwrappable'),
      );
      const store = desktop(true);

      expect(await service().storesUnprotectedSecrets()).toBe(false);

      expect(store.set).not.toHaveBeenCalled();
      expect(prefs.size).toBe(0);
    });

    it('keeps an unprotected secret the keychain would not take', async () => {
      prefs.set('secure.matrix.accessToken:@me:hs', 'tok');
      desktop(true, async () => false);

      await service().isSecure();

      expect(prefs.get('secure.matrix.accessToken:@me:hs')).toBe('tok');
    });

    it('remembers on this device that the person was told, or agreed', async () => {
      const s = service();
      expect(await s.unprotectedStorageAcknowledged()).toBeNull();

      await s.acknowledgeUnprotectedStorage('notified');
      expect(await s.unprotectedStorageAcknowledged()).toBe('notified');

      await s.acknowledgeUnprotectedStorage('consented');
      expect(await s.unprotectedStorageAcknowledged()).toBe('consented');

      prefs.set('trinity.secure-storage.unprotected', 'something else');
      expect(await s.unprotectedStorageAcknowledged()).toBeNull();
    });
  });

  it('retries backend selection after a rejected one, instead of latching it', async () => {
    // L3: the memo caches a promise, and a rejection is a value — so a probe that failed
    // once (on desktop, `createWindow()` loads the renderer before the secure-store IPC
    // handler is registered) used to reject every get/set for the whole page lifetime.
    const isAvailable = vi
      .fn()
      .mockRejectedValueOnce(new Error('no ipc handler yet'))
      .mockResolvedValue(true);
    const store = {
      isAvailable,
      get: vi.fn().mockResolvedValue('tok'),
      set: vi.fn().mockResolvedValue(true),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
      desktopBridgeFixture({ capabilities: { secureStore: store } });
    try {
      const s = service();

      await expect(s.get('accessToken')).rejects.toThrow('no ipc handler yet');

      // The retry reaches the keychain the race denied the first call.
      expect(await s.get('accessToken')).toBe('tok');
      expect(await s.isSecure()).toBe(true);
      expect(isAvailable).toHaveBeenCalledTimes(2); // re-probed, not replayed
    } finally {
      delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
    }
  });

  it('rejects instead of latching the unprotected store while the desktop negotiation is failing', async () => {
    // The preload answers "not available" for an ungranted store, as during a failed
    // negotiation; the keychain itself is fine and holds the token.
    let granted = false;
    const store = {
      isAvailable: vi.fn(async () => granted),
      get: vi.fn(async () => (granted ? 'tok' : null)),
      read: vi.fn(async () => ({ kind: 'absent' })),
      set: vi.fn(async () => granted),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
      desktopBridgeFixture({ capabilities: { secureStore: store } });
    const negotiate = vi
      .fn(() => {
        granted = true;
        return of(unavailableHostManifest('not-supported'));
      })
      .mockReturnValueOnce(of(unavailableHostManifest('host-rejected')));
    TestBed.configureTestingModule({
      providers: [
        SecureStorageService,
        {
          provide: HOST_CAPABILITY_NEGOTIATOR,
          useValue: { manifest: negotiate },
        },
      ],
    });
    const host = TestBed.inject(HostCapabilitiesService);
    const s = TestBed.inject(SecureStorageService);
    try {
      await firstValueFrom(host.manifest());

      await expect(s.get('accessToken')).rejects.toThrow();
      await expect(s.set('accessToken', 'new')).rejects.toThrow();
      await expect(s.remove('accessToken')).rejects.toThrow();
      await expect(s.clearAll()).rejects.toThrow();
      expect(await s.read('accessToken')).toEqual({ kind: 'unavailable' });
      expect(prefs.size).toBe(0);

      await firstValueFrom(host.manifest());

      expect(await s.get('accessToken')).toBe('tok');
      expect(await s.isSecure()).toBe(true);
      expect(await s.withoutKeychain()).toBe(false);
    } finally {
      delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
    }
  });

  describe('a desktop whose host negotiation has not succeeded', () => {
    afterEach(() => {
      delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
    });

    function desktop(
      isAvailable: () => Promise<boolean>,
      manifest: HostCapabilityNegotiator['manifest'],
    ): { s: SecureStorageService; host: HostCapabilitiesService } {
      (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
        desktopBridgeFixture({
          capabilities: {
            secureStore: {
              isAvailable: vi.fn(isAvailable),
              get: vi.fn().mockResolvedValue('tok'),
              read: vi.fn(async () => ({ kind: 'absent' })),
              set: vi.fn().mockResolvedValue(true),
              delete: vi.fn().mockResolvedValue(undefined),
            },
          },
        });
      TestBed.configureTestingModule({
        providers: [
          SecureStorageService,
          { provide: HOST_CAPABILITY_NEGOTIATOR, useValue: { manifest } },
        ],
      });
      return {
        s: TestBed.inject(SecureStorageService),
        host: TestBed.inject(HostCapabilitiesService),
      };
    }

    it('rejects while the first negotiation is still in flight, then uses the keychain', async () => {
      // The preload answers "not available" until a negotiation grants the store.
      let granted = false;
      const answer = new Subject<HostCapabilityManifest>();
      const { s, host } = desktop(
        async () => granted,
        () => answer,
      );
      const negotiated = firstValueFrom(host.manifest());

      await expect(s.get('accessToken')).rejects.toThrow();
      await expect(s.set('accessToken', 'new')).rejects.toThrow();
      expect(await s.read('accessToken')).toEqual({ kind: 'unavailable' });
      expect(prefs.size).toBe(0);

      granted = true;
      answer.next(unavailableHostManifest('not-supported'));
      await negotiated;

      expect(await s.get('accessToken')).toBe('tok');
      expect(await s.isSecure()).toBe(true);
    });

    it('still falls back, with its warning signal, on a desktop the host says has no keyring', async () => {
      const { s, host } = desktop(
        async () => false,
        () => of(unavailableHostManifest('not-supported')),
      );
      await firstValueFrom(host.manifest());

      await s.set('accessToken', 'tok');

      expect(prefs.get('secure.accessToken')).toBe('tok');
      expect(await s.withoutKeychain()).toBe(true);
      // Its keychain may still hold entries only the registry can name.
      expect(s.removesByNameOnly()).toBe(true);
      expect(await s.awaitingHost()).toBe(false);
    });

    it('does not take a "not available" asked before the host answered as the host’s answer', async () => {
      const probe = deferredValue<boolean>();
      const negotiate = vi
        .fn(() => of(unavailableHostManifest('not-supported')))
        .mockReturnValueOnce(of(unavailableHostManifest('host-rejected')));
      const { s, host } = desktop(() => probe.promise, negotiate);
      await firstValueFrom(host.manifest());

      const read = s.get('accessToken');
      // The retry answers while the probe sent during the failure is still out.
      await firstValueFrom(host.manifest());
      probe.resolve(false);

      await expect(read).rejects.toThrow();
      expect(prefs.size).toBe(0);
    });

    it('reports the keychain as awaiting the host, asking the host again first', async () => {
      const negotiate = vi
        .fn(() => of(unavailableHostManifest('not-supported')))
        .mockReturnValueOnce(of(unavailableHostManifest('host-rejected')))
        .mockReturnValueOnce(of(unavailableHostManifest('host-rejected')));
      const { s, host } = desktop(async () => true, negotiate);
      await firstValueFrom(host.manifest());

      expect(await s.awaitingHost()).toBe(true);
      expect(await s.awaitingHost()).toBe(false);
      expect(negotiate).toHaveBeenCalledTimes(3);
    });

    it('knows its secrets go by name only while the keyring prompt is still open', () => {
      const { s } = desktop(
        () => new Promise<boolean>(() => undefined),
        () => of(unavailableHostManifest('not-supported')),
      );

      expect(s.removesByNameOnly()).toBe(true);
    });

    it('stops waiting for a host that does not answer', async () => {
      vi.useFakeTimers();
      try {
        const { s } = desktop(
          async () => false,
          () => NEVER,
        );
        const awaiting = s.awaitingHost();
        await vi.advanceTimersByTimeAsync(3000);
        expect(await awaiting).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('is never awaiting a host off desktop', async () => {
      expect(await service().awaitingHost()).toBe(false);
    });
  });

  describe('clearAll', () => {
    it('sweeps the keychain and says it did, on native', async () => {
      vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
      vi.spyOn(Capacitor, 'isPluginAvailable').mockReturnValue(true);
      const s = service();
      await s.set('accessToken', 'tok');

      await expect(s.clearAll()).resolves.toBe(true);
      expect(nativeStore.size).toBe(0);
    });

    it('reports false on web, where there is nothing to sweep', async () => {
      // Web keys live in Preferences, which the factory reset clears as a group — and the
      // `false` is what tells the caller its own per-key removals were the whole story.
      const s = service();
      await s.set('accessToken', 'tok');

      await expect(s.clearAll()).resolves.toBe(false);
      expect(prefs.get('secure.accessToken')).toBe('tok'); // untouched by this call
    });

    it('fails when the keychain refuses the sweep', async () => {
      vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
      vi.spyOn(Capacitor, 'isPluginAvailable').mockReturnValue(true);
      vi.spyOn(secureStoragePlugin, 'clear').mockRejectedValueOnce({
        code: 'storage-unavailable',
      });

      await expect(service().clearAll()).rejects.toEqual({
        code: 'storage-unavailable',
      });
    });
  });
});
