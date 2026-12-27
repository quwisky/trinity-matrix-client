import {
  ALICE,
  ALICE_STORED,
  BOB,
  migrateLegacyAlice,
  prefs,
  save,
  setup,
} from './session-storage.spec-harness';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AccountRecord } from './session-storage.service';
import { SecureStorageService } from './secure-storage.service';
import { nativeCryptoHost } from './native-crypto';
import type { MatrixSession } from '@trinity/util/matrix';

describe('SessionStorageService', () => {
  beforeEach(() => prefs.clear());
  afterEach(() => vi.unstubAllGlobals());

  describe('reclaiming a superseded crypto store on a device change', () => {
    /** Stub browser IndexedDB (absent under jsdom) and expose its deleteDatabase spy. */
    function stubIndexedDb() {
      const deleteDatabase = vi.fn();
      vi.stubGlobal('indexedDB', { deleteDatabase });
      return deleteDatabase;
    }

    it('deletes the old device store when a re-save brings a new device id', async () => {
      const deleteDatabase = stubIndexedDb();
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE)); // DEV1 → trinity-crypto:@alice:hs:DEV1
      await firstValueFrom(save(svc, { ...ALICE, deviceId: 'DEV1b' }));

      // The superseded DEV1 store (both its IndexedDB databases) is reclaimed so it
      // doesn't leak — the account already moved to its DEV1b store.
      expect(deleteDatabase).toHaveBeenCalledWith(
        'trinity-crypto:@alice:hs:DEV1::matrix-sdk-crypto',
      );
      expect(deleteDatabase).toHaveBeenCalledWith(
        'trinity-crypto:@alice:hs:DEV1::matrix-sdk-crypto-meta',
      );
    });

    it('clears the old store only when the new device signs in', async () => {
      const deleteDatabase = stubIndexedDb();
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));
      // A server-ended session: its token is dropped, and a same-device sign-in changes nothing.
      await firstValueFrom(svc.invalidateToken(ALICE.userId));
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(svc.invalidateToken(ALICE.userId));
      expect(deleteDatabase).not.toHaveBeenCalled();

      await firstValueFrom(save(svc, { ...ALICE, deviceId: 'DEV1b' }));

      expect(deleteDatabase).toHaveBeenCalledWith(
        'trinity-crypto:@alice:hs:DEV1::matrix-sdk-crypto',
      );
      const [record] = await firstValueFrom(svc.list());
      expect(record.deviceId).toBe('DEV1b');
    });

    it('gives a store without a key an encrypted successor when the device changes', async () => {
      stubIndexedDb();
      const { svc, secure, keys } = setup();
      await migrateLegacyAlice(svc, secure);

      await firstValueFrom(save(svc, { ...ALICE, deviceId: 'DEV1b' }));

      const [record] = await firstValueFrom(svc.list());
      expect(record.cryptoStoreKeyed).toBe(true);
      expect(keys.create).toHaveBeenCalledWith(
        'trinity-crypto:@alice:hs:DEV1b',
      );
    });

    it('leaves the store untouched on a same-device re-save (token rotation)', async () => {
      const deleteDatabase = stubIndexedDb();
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, { ...ALICE, accessToken: 'rotated' }));

      expect(deleteDatabase).not.toHaveBeenCalled();
    });

    it('does not delete anything for a brand-new account (no prior store)', async () => {
      const deleteDatabase = stubIndexedDb();
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));

      expect(deleteDatabase).not.toHaveBeenCalled();
    });

    it('still completes the save when deleteDatabase throws (best-effort)', async () => {
      vi.stubGlobal('indexedDB', {
        deleteDatabase: vi.fn(() => {
          throw new Error('blocked');
        }),
      });
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));

      // A reclaim that throws must never fail the re-login it rides along with.
      const stored = await firstValueFrom(
        save(svc, { ...ALICE, deviceId: 'DEV1b' }),
      );
      expect(stored.cryptoPrefix).toBe('trinity-crypto:@alice:hs:DEV1b');
    });

    it('reclaims the SDK default store when a migrated legacy account changes device', async () => {
      const deleteDatabase = stubIndexedDb();
      const { svc, secure } = setup();
      await migrateLegacyAlice(svc, secure); // DEV1, no prefix → SDK default store
      await firstValueFrom(save(svc, { ...ALICE, deviceId: 'DEV1b' }));

      expect(deleteDatabase).toHaveBeenCalledWith(
        'matrix-js-sdk::matrix-sdk-crypto',
      );
      expect(deleteDatabase).toHaveBeenCalledWith(
        'matrix-js-sdk::matrix-sdk-crypto-meta',
      );
    });
  });

  describe('crypto store keys', () => {
    const ALICE_PREFIX = 'trinity-crypto:@alice:hs:DEV1';

    /** The registry's account ids at this moment, as a key removal would see them. */
    function registeredIds(): string[] {
      const registry = JSON.parse(prefs.get('matrix.accounts') ?? '{}') as {
        accounts?: { userId: string }[];
      };
      return (registry.accounts ?? []).map((a) => a.userId);
    }

    it('creates a key named by the new store, and records that the store is keyed', async () => {
      const { svc, keys } = setup();

      const stored = await firstValueFrom(save(svc, ALICE));

      expect(keys.store.get(ALICE_PREFIX)).toHaveLength(32);
      expect(stored.cryptoStoreKeyed).toBe(true);
      const [record] = await firstValueFrom(svc.list());
      expect(record.cryptoStoreKeyed).toBe(true);
    });

    it("refuses a sign-in whose store would be another account's, and changes nothing", async () => {
      const deleteDatabase = vi.fn();
      vi.stubGlobal('indexedDB', { deleteDatabase });
      const { svc, keys, secure } = setup();
      await firstValueFrom(save(svc, ALICE));
      const aliceKey = keys.store.get(ALICE_PREFIX);

      await expect(
        firstValueFrom(
          save(svc, {
            baseUrl: 'https://hs',
            userId: '@alice',
            deviceId: 'hs:DEV1',
            accessToken: 'other-token',
          }),
        ),
      ).rejects.toThrow(/already belongs to another account/);

      expect(keys.create).toHaveBeenCalledOnce();
      expect(keys.store.get(ALICE_PREFIX)).toBe(aliceKey);
      expect(registeredIds()).toEqual(['@alice:hs']);
      expect(secure.store.has('matrix.accessToken:@alice')).toBe(false);
      expect(deleteDatabase).not.toHaveBeenCalled();
    });

    it.each([
      ['its token', 'token'],
      ['the registry', 'registry'],
    ] as const)(
      'removes the key it created when saving %s fails, so the same sign-in can retry',
      async (_case, failing) => {
        const { svc, keys } = setup();
        const secure = TestBed.inject(SecureStorageService);
        const once = new Error('write failed');
        if (failing === 'token') {
          vi.mocked(secure.set).mockRejectedValueOnce(once);
        } else {
          const { Preferences } = await import('@capacitor/preferences');
          vi.spyOn(Preferences, 'set').mockRejectedValueOnce(once);
        }

        await expect(firstValueFrom(save(svc, ALICE))).rejects.toBe(once);
        expect(keys.store.has(ALICE_PREFIX)).toBe(false);

        await expect(firstValueFrom(save(svc, ALICE))).resolves.toEqual(
          ALICE_STORED,
        );
        expect(keys.store.has(ALICE_PREFIX)).toBe(true);
      },
    );

    it("puts the stored device's tokens back when a new device's save fails", async () => {
      const { svc, secure } = setup();
      await firstValueFrom(save(svc, { ...ALICE, refreshToken: 'alice-r1' }));
      const { Preferences } = await import('@capacitor/preferences');
      vi.spyOn(Preferences, 'set').mockRejectedValueOnce(
        new Error('write failed'),
      );

      await expect(
        firstValueFrom(
          save(svc, { ...ALICE, deviceId: 'DEV1b', accessToken: 'new-token' }),
        ),
      ).rejects.toThrow('write failed');

      const [record] = await firstValueFrom(svc.list());
      expect(record.deviceId).toBe('DEV1');
      expect(secure.store.get('matrix.accessToken:@alice:hs')).toBe(
        'alice-token-xyz',
      );
      expect(secure.store.get('matrix.refreshToken:@alice:hs')).toBe(
        'alice-r1',
      );
    });

    it("leaves a signed-out record without tokens when a new device's save fails", async () => {
      const { svc, secure } = setup();
      await firstValueFrom(save(svc, { ...ALICE, refreshToken: 'alice-r1' }));
      await firstValueFrom(svc.invalidateToken(ALICE.userId));
      const { Preferences } = await import('@capacitor/preferences');
      vi.spyOn(Preferences, 'set').mockRejectedValueOnce(
        new Error('write failed'),
      );

      await expect(
        firstValueFrom(
          save(svc, { ...ALICE, deviceId: 'DEV1b', accessToken: 'new-token' }),
        ),
      ).rejects.toThrow('write failed');

      expect(secure.store.has('matrix.accessToken:@alice:hs')).toBe(false);
      expect(secure.store.has('matrix.refreshToken:@alice:hs')).toBe(false);
    });

    it("keeps tokens it could not read when a new device's save fails", async () => {
      const { svc, secure } = setup();
      await firstValueFrom(save(svc, { ...ALICE, refreshToken: 'alice-r1' }));
      const secureStorage = TestBed.inject(SecureStorageService);
      // A locked keychain answers "nothing" on a plain get and "unavailable" on a read.
      vi.spyOn(secureStorage, 'get').mockResolvedValue(null);
      vi.spyOn(secureStorage, 'read').mockResolvedValue({
        kind: 'unavailable',
      });
      vi.spyOn(secureStorage, 'set').mockRejectedValue(new Error('locked'));

      await expect(
        firstValueFrom(
          save(svc, { ...ALICE, deviceId: 'DEV1b', accessToken: 'new-token' }),
        ),
      ).rejects.toThrow('locked');

      expect(secure.store.get('matrix.accessToken:@alice:hs')).toBe(
        'alice-token-xyz',
      );
      expect(secure.store.get('matrix.refreshToken:@alice:hs')).toBe(
        'alice-r1',
      );
    });

    it('keeps an existing key when a store key cannot be created', async () => {
      const { svc, keys } = setup();
      keys.store.set(ALICE_PREFIX, new Uint8Array(32));
      const existing = keys.store.get(ALICE_PREFIX);

      await expect(firstValueFrom(save(svc, ALICE))).rejects.toThrow();

      expect(keys.remove).not.toHaveBeenCalled();
      expect(keys.store.get(ALICE_PREFIX)).toBe(existing);
    });

    it('reuses the key on a same-device re-login instead of making a new one', async () => {
      const { svc, keys } = setup();
      await firstValueFrom(save(svc, ALICE));
      const first = keys.store.get(ALICE_PREFIX);

      await firstValueFrom(save(svc, { ...ALICE, accessToken: 'rotated' }));

      expect(keys.create).toHaveBeenCalledOnce();
      expect(keys.store.get(ALICE_PREFIX)).toBe(first);
    });

    it('gives a new device its own key and deletes the old store key after the registry moves on', async () => {
      const { svc, keys } = setup();
      await firstValueFrom(save(svc, ALICE));
      keys.remove.mockImplementation(async (id) => {
        // The registry already points at the new store when the old key goes.
        const [record] = await firstValueFrom(svc.list());
        expect(record.cryptoPrefix).toBe('trinity-crypto:@alice:hs:DEV1b');
        keys.store.delete(id);
      });

      await firstValueFrom(save(svc, { ...ALICE, deviceId: 'DEV1b' }));

      expect(keys.store.has('trinity-crypto:@alice:hs:DEV1b')).toBe(true);
      expect(keys.store.has(ALICE_PREFIX)).toBe(false);
    });

    it('gives each account its own key', async () => {
      const { svc, keys } = setup();

      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, BOB));

      expect(keys.store.get(ALICE_PREFIX)).not.toEqual(
        keys.store.get('trinity-crypto:@bob:other:DEV2'),
      );
    });

    it('registers nothing when the key cannot be stored', async () => {
      const { svc, keys } = setup();
      keys.create.mockRejectedValueOnce(new Error('keychain unavailable'));

      await expect(firstValueFrom(save(svc, ALICE))).rejects.toThrow();

      // Registering the account without its key would let a restart open the new
      // store unencrypted.
      expect(await firstValueFrom(svc.list())).toEqual([]);
    });

    it('keeps the stored device and its tokens when the new device key cannot be stored', async () => {
      const { svc, secure, keys } = setup();
      await firstValueFrom(
        save(svc, { ...ALICE, refreshToken: 'alice-refresh' }),
      );
      const [before] = await firstValueFrom(svc.list());
      keys.create.mockRejectedValueOnce(new Error('keychain unavailable'));

      await expect(
        firstValueFrom(
          save(svc, { ...ALICE, deviceId: 'DEV1b', accessToken: 'new-token' }),
        ),
      ).rejects.toThrow('keychain unavailable');

      expect(await firstValueFrom(svc.list())).toEqual([before]);
      expect(secure.store.get('matrix.accessToken:@alice:hs')).toBe(
        ALICE.accessToken,
      );
      expect(secure.store.get('matrix.refreshToken:@alice:hs')).toBe(
        'alice-refresh',
      );
      expect(keys.store.has(ALICE_PREFIX)).toBe(true);
    });

    it('leaves an existing store without a key: a migrated account keeps its store as it is', async () => {
      const { svc, secure, keys } = setup();
      await migrateLegacyAlice(svc, secure);

      await firstValueFrom(save(svc, { ...ALICE, accessToken: 'rotated' }));

      expect(keys.create).not.toHaveBeenCalled();
      const [record] = await firstValueFrom(svc.list());
      expect(record.cryptoStoreKeyed).toBeUndefined();
    });

    it('keeps the key when a soft logout drops the token, so re-auth reopens the store', async () => {
      const { svc, keys } = setup();
      await firstValueFrom(save(svc, ALICE));

      await firstValueFrom(svc.invalidateToken('@alice:hs'));

      expect(keys.store.has(ALICE_PREFIX)).toBe(true);
    });

    it('deletes the key on remove only after the registry forgets the account', async () => {
      const { svc, keys } = setup();
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, BOB));
      const seenAtRemoval: string[][] = [];
      keys.remove.mockImplementation(async (id) => {
        seenAtRemoval.push(registeredIds());
        keys.store.delete(id);
      });

      await firstValueFrom(svc.remove('@alice:hs'));

      expect(keys.store.has(ALICE_PREFIX)).toBe(false);
      expect(keys.store.has('trinity-crypto:@bob:other:DEV2')).toBe(true);
      expect(seenAtRemoval).toEqual([['@bob:other']]);
    });

    it('still removes the account when deleting its key fails', async () => {
      const { svc, keys } = setup();
      await firstValueFrom(save(svc, ALICE));
      keys.remove.mockRejectedValue(new Error('keychain unavailable'));

      await firstValueFrom(svc.remove('@alice:hs'));

      expect(registeredIds()).toEqual([]);
    });

    it('deletes every account key on clear and clearAll, after the registry is gone', async () => {
      const { svc, keys } = setup();
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, BOB));
      const seenAtRemoval: string[][] = [];
      keys.remove.mockImplementation(async (id) => {
        seenAtRemoval.push(registeredIds());
        keys.store.delete(id);
      });
      await firstValueFrom(svc.clear());
      expect(keys.store.size).toBe(0);
      expect(seenAtRemoval).toEqual([[], []]);

      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(svc.clearAll());
      expect(keys.store.size).toBe(0);
    });

    it('the orphan sweep deletes the key of an orphaned store and keeps a live one', async () => {
      const { svc, keys } = setup();
      await firstValueFrom(save(svc, { ...ALICE, deviceId: 'DEV1b' }));
      // A key left behind with its old-device store, e.g. by a crash mid re-login.
      keys.store.set(ALICE_PREFIX, new Uint8Array(32));
      keys.store.set('trinity-crypto:@ghost:hs:GDEV', new Uint8Array(32));
      vi.stubGlobal('indexedDB', {
        databases: vi
          .fn()
          .mockResolvedValue([
            { name: `${ALICE_PREFIX}::matrix-sdk-crypto` },
            { name: `${ALICE_PREFIX}::matrix-sdk-crypto-meta` },
            { name: 'trinity-crypto:@ghost:hs:GDEV::matrix-sdk-crypto' },
            { name: 'trinity-crypto:@alice:hs:DEV1b::matrix-sdk-crypto' },
          ]),
        deleteDatabase: vi.fn(),
      });

      await firstValueFrom(svc.sweepOrphanedCryptoStores());

      expect(keys.store.has(ALICE_PREFIX)).toBe(false);
      expect(keys.store.has('trinity-crypto:@ghost:hs:GDEV')).toBe(false);
      expect(keys.store.has('trinity-crypto:@alice:hs:DEV1b')).toBe(true);
    });

    describe('reusableDeviceId', () => {
      it('keeps the device of a store without a key', async () => {
        const { svc, secure } = setup();
        await migrateLegacyAlice(svc, secure);
        const record = await firstValueFrom(svc.record('@alice:hs'));

        expect(
          await firstValueFrom(svc.reusableDeviceId(record as AccountRecord)),
        ).toBe('DEV1');
      });

      it('keeps the device while its store key still reads back', async () => {
        const { svc } = setup();
        await firstValueFrom(save(svc, ALICE));
        const record = await firstValueFrom(svc.record('@alice:hs'));

        expect(
          await firstValueFrom(svc.reusableDeviceId(record as AccountRecord)),
        ).toBe('DEV1');
      });

      it('gives up the device when the store key is missing, so sign-in makes a new one', async () => {
        const { svc, keys } = setup();
        await firstValueFrom(save(svc, ALICE));
        keys.read.mockResolvedValue({ kind: 'missing' });
        const record = await firstValueFrom(svc.record('@alice:hs'));

        expect(
          await firstValueFrom(svc.reusableDeviceId(record as AccountRecord)),
        ).toBeNull();
      });

      it('keeps the device while the keychain is unavailable, so its store is never replaced', async () => {
        const { svc, keys } = setup();
        await firstValueFrom(save(svc, ALICE));
        keys.read.mockResolvedValue({ kind: 'unavailable' });
        const record = await firstValueFrom(svc.record('@alice:hs'));

        expect(
          await firstValueFrom(svc.reusableDeviceId(record as AccountRecord)),
        ).toBe('DEV1');
      });

      it('gives up the device once its store is gone, but not on a phone', async () => {
        const { svc } = setup();
        await firstValueFrom(save(svc, ALICE));
        await firstValueFrom(svc.confirmCryptoStore('@alice:hs', 'DEV1'));
        const record = await firstValueFrom(svc.record('@alice:hs'));
        vi.stubGlobal('indexedDB', { databases: async () => [] });

        expect(
          await firstValueFrom(svc.reusableDeviceId(record as AccountRecord)),
        ).toBeNull();

        vi.mocked(nativeCryptoHost).mockResolvedValue(
          {} as Awaited<ReturnType<typeof nativeCryptoHost>>,
        );
        expect(
          await firstValueFrom(svc.reusableDeviceId(record as AccountRecord)),
        ).toBe('DEV1');
      });
    });

    describe('cryptoStoreGone', () => {
      const databases = (...names: string[]) =>
        vi.stubGlobal('indexedDB', {
          databases: async () => names.map((name) => ({ name, version: 1 })),
        });

      it('tells a store that was opened once and is gone from one never opened', async () => {
        const { svc } = setup();
        await firstValueFrom(save(svc, ALICE));
        const load = () =>
          firstValueFrom(svc.load('@alice:hs')) as Promise<MatrixSession>;
        databases();

        // A first start cut short left no store, and no keys anyone knows.
        expect(await svc.cryptoStoreGone(await load())).toBe(false);

        await firstValueFrom(svc.confirmCryptoStore('@alice:hs', 'DEV1'));
        expect(await svc.cryptoStoreGone(await load())).toBe(true);

        databases('trinity-crypto:@alice:hs:DEV1::matrix-sdk-crypto');
        expect(await svc.cryptoStoreGone(await load())).toBe(false);
      });

      it('finds the default store of an account saved before stores had a prefix', async () => {
        const { svc, secure } = setup();
        await migrateLegacyAlice(svc, secure);
        const session = (await firstValueFrom(svc.load())) as MatrixSession;

        databases('matrix-js-sdk::matrix-sdk-crypto');
        expect(await svc.cryptoStoreGone(session)).toBe(false);
        databases('matrix-js-sdk:trinity-sync:@alice:hs');
        expect(await svc.cryptoStoreGone(session)).toBe(true);
      });

      it('confirms the store only for the device that opened it', async () => {
        const { svc } = setup();
        await firstValueFrom(save(svc, ALICE));

        await firstValueFrom(svc.confirmCryptoStore('@alice:hs', 'OLD'));
        await firstValueFrom(svc.confirmCryptoStore('@gone:hs', 'DEV1'));

        expect(await firstValueFrom(svc.list())).toEqual([
          expect.objectContaining({
            userId: '@alice:hs',
            cryptoStorePending: true,
          }),
        ]);
      });
    });
  });

  describe('sweepOrphanedCryptoStores', () => {
    /** Stub browser IndexedDB with a fixed database listing; expose deleteDatabase. */
    function stubIndexedDbWith(names: string[]) {
      const deleteDatabase = vi.fn();
      const databases = vi
        .fn()
        .mockResolvedValue(names.map((name) => ({ name })));
      vi.stubGlobal('indexedDB', { databases, deleteDatabase });
      return deleteDatabase;
    }

    it('asks a native host to sweep the native stores no saved account names', async () => {
      const { svc } = setup({ nativeBridge: true, nativeCrypto: true });
      await firstValueFrom(save(svc, ALICE));
      const sweep = vi.fn(async () => undefined);
      vi.mocked(nativeCryptoHost).mockResolvedValue({
        sweep,
      } as unknown as Awaited<ReturnType<typeof nativeCryptoHost>>);
      stubIndexedDbWith([]);

      await firstValueFrom(svc.sweepOrphanedCryptoStores());

      expect(sweep).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            userId: ALICE.userId,
            deviceId: ALICE.deviceId,
          }),
        ],
        false,
      );
    });

    it('never sweeps native stores when no saved session list was read', async () => {
      // Android loads an unreadable or corrupt preferences file as empty, without an error:
      // that must not read as "no sessions" and delete every native store.
      const { svc } = setup({ nativeBridge: true, nativeCrypto: true });
      const sweep = vi.fn(async () => undefined);
      vi.mocked(nativeCryptoHost).mockResolvedValue({
        sweep,
      } as unknown as Awaited<ReturnType<typeof nativeCryptoHost>>);
      stubIndexedDbWith([]);

      await firstValueFrom(svc.sweepOrphanedCryptoStores());

      expect(sweep).not.toHaveBeenCalled();
    });

    it('sweeps every native store only after reading a saved, empty session list', async () => {
      const { svc } = setup({ nativeBridge: true, nativeCrypto: true });
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(svc.clear());
      // Written empty, not removed, only where crypto is native: a missing value is what an
      // unreadable Android preferences file reads as.
      expect(JSON.parse(prefs.get('matrix.accounts') ?? '')).toEqual({
        activeUserId: null,
        accounts: [],
      });
      const sweep = vi.fn(async () => undefined);
      vi.mocked(nativeCryptoHost).mockResolvedValue({
        sweep,
      } as unknown as Awaited<ReturnType<typeof nativeCryptoHost>>);
      stubIndexedDbWith([]);

      await firstValueFrom(svc.sweepOrphanedCryptoStores());

      expect(sweep).toHaveBeenCalledWith([], true);
    });

    it('deletes a crypto store no signed-in account owns (a pre-fix orphan)', async () => {
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE)); // registers @alice, device-scoped store
      const deleteDatabase = stubIndexedDbWith([
        'trinity-crypto:@ghost:hs::matrix-sdk-crypto',
        'trinity-crypto:@ghost:hs::matrix-sdk-crypto-meta',
      ]);

      await firstValueFrom(svc.sweepOrphanedCryptoStores());

      expect(deleteDatabase).toHaveBeenCalledWith(
        'trinity-crypto:@ghost:hs::matrix-sdk-crypto',
      );
      expect(deleteDatabase).toHaveBeenCalledWith(
        'trinity-crypto:@ghost:hs::matrix-sdk-crypto-meta',
      );
    });

    it("never deletes a signed-in account's own crypto store", async () => {
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE)); // trinity-crypto:@alice:hs:DEV1
      const deleteDatabase = stubIndexedDbWith([
        'trinity-crypto:@alice:hs:DEV1::matrix-sdk-crypto',
        'trinity-crypto:@alice:hs:DEV1::matrix-sdk-crypto-meta',
      ]);

      await firstValueFrom(svc.sweepOrphanedCryptoStores());

      expect(deleteDatabase).not.toHaveBeenCalled();
    });

    it('spares the SDK default store while a migrated legacy account still uses it', async () => {
      const { svc, secure } = setup();
      await migrateLegacyAlice(svc, secure); // undefined prefix → SDK default store
      const deleteDatabase = stubIndexedDbWith([
        'matrix-js-sdk::matrix-sdk-crypto',
        'matrix-js-sdk::matrix-sdk-crypto-meta',
      ]);

      await firstValueFrom(svc.sweepOrphanedCryptoStores());

      expect(deleteDatabase).not.toHaveBeenCalled();
    });

    it('ignores databases that are neither a crypto store nor a sync store', async () => {
      const { svc } = setup();
      const deleteDatabase = stubIndexedDbWith([
        'some-unrelated-db',
        // Not a real sync-store name: the SDK prefixes what it is given, so an on-disk
        // sync store is `matrix-js-sdk:trinity-sync:…`. This bare form belongs to nobody.
        'trinity-sync:@ghost:hs',
      ]);

      await firstValueFrom(svc.sweepOrphanedCryptoStores());

      expect(deleteDatabase).not.toHaveBeenCalled();
    });

    it('deletes an orphaned message-sync store, so a blocked wipe self-heals', async () => {
      // The factory reset can leave a sync store behind when a second tab holds it open.
      // A cold start is exactly when nothing holds a connection, so this is where that
      // residue gets reclaimed — and sync stores were previously never swept at all.
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));
      const deleteDatabase = stubIndexedDbWith([
        'matrix-js-sdk:trinity-sync:@ghost:hs',
      ]);

      await firstValueFrom(svc.sweepOrphanedCryptoStores());

      expect(deleteDatabase).toHaveBeenCalledWith(
        'matrix-js-sdk:trinity-sync:@ghost:hs',
      );
    });

    it("never deletes a signed-in account's own sync store", async () => {
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));
      const deleteDatabase = stubIndexedDbWith([
        'matrix-js-sdk:trinity-sync:@alice:hs',
      ]);

      await firstValueFrom(svc.sweepOrphanedCryptoStores());

      expect(deleteDatabase).not.toHaveBeenCalled();
    });

    it("keeps a registered account's snapshot and deletes an orphaned one", async () => {
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));
      const deleteDatabase = stubIndexedDbWith([
        'trinity-sliding-sync:@alice:hs',
        'trinity-sliding-sync:@ghost:hs',
      ]);

      await firstValueFrom(svc.sweepOrphanedCryptoStores());

      expect(deleteDatabase.mock.calls).toEqual([
        ['trinity-sliding-sync:@ghost:hs'],
      ]);
    });

    it('is a no-op where indexedDB.databases() is unavailable (e.g. Firefox)', async () => {
      const deleteDatabase = vi.fn();
      vi.stubGlobal('indexedDB', { deleteDatabase }); // no databases()
      const { svc } = setup();

      await firstValueFrom(svc.sweepOrphanedCryptoStores());

      expect(deleteDatabase).not.toHaveBeenCalled();
    });

    it('resolves without throwing when databases() rejects (best-effort)', async () => {
      const deleteDatabase = vi.fn();
      vi.stubGlobal('indexedDB', {
        databases: vi.fn().mockRejectedValue(new Error('nope')),
        deleteDatabase,
      });
      const { svc } = setup();

      await expect(
        firstValueFrom(svc.sweepOrphanedCryptoStores()),
      ).resolves.toBeUndefined();
      expect(deleteDatabase).not.toHaveBeenCalled();
    });
  });
});
