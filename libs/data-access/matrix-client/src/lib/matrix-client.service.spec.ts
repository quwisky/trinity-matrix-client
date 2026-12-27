import { computed } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import {
  ClientEvent,
  ConnectionError,
  HttpApiEvent,
  MatrixError,
  MatrixEvent,
  RoomEvent,
  SlidingSyncEvent,
  SyncState,
  createClient,
} from 'matrix-js-sdk';
import { Subject, firstValueFrom, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MATRIX_SYNC_PROJECTION_BASELINE,
  MatrixClientService,
  isServerSync,
  type AccessTokenRotation,
} from './matrix-client.service';
import {
  CryptoStoreKeyService,
  FeatureFlagsService,
  SecureStorageService,
  SessionStorageService,
} from '@trinity/platform-native';
import { type ProjectionReadiness } from '@trinity/runtime/projection';
import { SlidingSync, SlidingSyncState } from 'matrix-js-sdk/lib/sliding-sync';
import { SLIDING_SYNC_FEATURE } from './sliding-sync';
import { deleteSnapshotDatabase } from './sliding-sync-start';
import { SecretStorageKeyHolder } from './secret-storage-key-holder';
import { desktopBridgeFixture } from '@trinity/testing';
import {
  slidingSyncSnapshotDbName,
  type MatrixSession,
} from '@trinity/util/matrix';
import {
  SESSION,
  SESSION_B,
  OIDC_SESSION,
  fakeClient,
  setup,
  startAccount,
} from './matrix-client.spec-harness';

// A controllable fake sync store (the real IndexedDBStore needs a browser IDB).
const storeMock = vi.hoisted(() => ({ startup: vi.fn(), destroy: vi.fn() }));

// Keep the real enums (ClientEvent/SyncState) but stub the client factory + store.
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

// In-memory @capacitor/preferences, for the tests that run the real SessionStorageService.
const { prefs } = vi.hoisted(() => ({ prefs: new Map<string, string>() }));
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
  },
}));

// The WASM preload is a no-op in tests (no real crypto engine). preloadCryptoWasm
// now lives in @trinity/util/matrix; partial-mock so its other exports stay real.
vi.mock('@trinity/util/matrix', async (importOriginal) => {
  const { of: rxOf } = await import('rxjs');
  return {
    ...(await importOriginal<typeof import('@trinity/util/matrix')>()),
    preloadCryptoWasm: () => rxOf(undefined),
  };
});

vi.mock('./sliding-sync-start', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('./sliding-sync-start')>();
  return {
    ...original,
    deleteSnapshotDatabase: vi.fn(original.deleteSnapshotDatabase),
  };
});

describe('MatrixClientService', () => {
  let clearHolder: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.mocked(createClient).mockReset();
    storeMock.startup.mockReset().mockResolvedValue(undefined);
    storeMock.destroy.mockReset().mockResolvedValue(undefined);
    // Each account owns its own 4S holder; spy on the class so tests can assert the
    // key is cleared on teardown/failure without reaching into internal instances.
    clearHolder = vi.spyOn(SecretStorageKeyHolder.prototype, 'clear');
  });

  afterEach(() => {
    clearHolder.mockRestore();
    vi.unstubAllGlobals();
  });

  it('creates the client, inits crypto, starts, and publishes on success', async () => {
    const client = fakeClient();
    const { svc } = setup(client);

    await firstValueFrom(startAccount(svc, SESSION));

    expect(createClient).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: 'https://hs.example',
        accessToken: 'tok',
        userId: '@me:hs',
        deviceId: 'DEV',
        localTimeoutMs: 30_000,
      }),
    );
    expect(client.initRustCrypto).toHaveBeenCalledOnce();
    // No per-account prefix on this session → the SDK default store prefix.
    expect(client.initRustCrypto).toHaveBeenCalledWith({
      cryptoDatabasePrefix: undefined,
    });
    expect(client.startClient).toHaveBeenCalledOnce();
    // Members arrive with the events that need them, and in full only for a room in use
    // (#1295): a large room's member list is most of a first sync's bytes and heap.
    expect(client.startClient).toHaveBeenCalledWith(
      expect.objectContaining({ lazyLoadMembers: true }),
    );
    expect(svc.isInitialized).toBe(true);
    expect(svc.instance).toBe(client);
  });

  it('asks for the server versions before it starts crypto and the client', async () => {
    const client = fakeClient();
    let finishCrypto = (): void => undefined;
    client.initRustCrypto.mockReturnValue(
      new Promise<void>((resolve) => (finishCrypto = resolve)),
    );
    const { svc } = setup(client);

    const started = firstValueFrom(startAccount(svc, SESSION));
    await vi.waitFor(() => expect(client.initRustCrypto).toHaveBeenCalled());

    // In flight while crypto opens; startClient() reuses the SDK's memoized request.
    expect(client.getVersions).toHaveBeenCalledOnce();
    expect(client.startClient).not.toHaveBeenCalled();
    finishCrypto();
    await started;
  });

  it('starts the client when the early versions request fails', async () => {
    const client = fakeClient();
    client.getVersions.mockRejectedValue(new Error('offline'));
    const { svc } = setup(client);

    await firstValueFrom(startAccount(svc, SESSION));

    expect(client.startClient).toHaveBeenCalledOnce();
    expect(svc.isInitialized).toBe(true);
  });

  describe('sliding sync', () => {
    const advertised = {
      versions: [],
      unstable_features: { [SLIDING_SYNC_FEATURE]: true },
    };

    function startWith(flagged: boolean, versions: unknown) {
      const client = fakeClient();
      if (versions instanceof Error) {
        client.getVersions.mockRejectedValue(versions);
      } else {
        client.getVersions.mockResolvedValue(versions as never);
      }
      const { svc } = setup(client);
      TestBed.inject(FeatureFlagsService).setSlidingSync(flagged);
      return { client, svc };
    }

    it('starts on sliding sync when flagged and advertised', async () => {
      const { client, svc } = startWith(true, advertised);

      await firstValueFrom(startAccount(svc, SESSION));

      expect(client.startClient).toHaveBeenCalledWith(
        expect.objectContaining({ slidingSync: expect.any(SlidingSync) }),
      );
      expect(svc.slidingSyncFor(SESSION.userId)).toBeInstanceOf(SlidingSync);
    });

    it('falls back to classic sync when not advertised', async () => {
      const { client, svc } = startWith(true, { versions: [] });

      await firstValueFrom(startAccount(svc, SESSION));

      expect(client.startClient.mock.calls[0][0]).not.toHaveProperty(
        'slidingSync',
      );
      expect(svc.slidingSyncFor(SESSION.userId)).toBeNull();
    });

    it('rolls a start back when it is unsubscribed while /versions is pending', async () => {
      const client = fakeClient();
      let release!: () => void;
      client.getVersions.mockReturnValue(
        new Promise((resolve) => {
          release = () => resolve(advertised as never);
        }),
      );
      const { svc } = setup(client);
      TestBed.inject(FeatureFlagsService).setSlidingSync(true);

      startAccount(svc, SESSION).subscribe().unsubscribe();
      release();

      await vi.waitFor(() => expect(client.stopClient).toHaveBeenCalled());
      expect(svc.clientFor(SESSION.userId)).toBeNull();
    });

    it('falls back when /versions cannot be read', async () => {
      const { client, svc } = startWith(true, new Error('offline'));

      await firstValueFrom(startAccount(svc, SESSION));

      expect(client.startClient.mock.calls[0][0]).not.toHaveProperty(
        'slidingSync',
      );
      expect(svc.isInitialized).toBe(true);
    });

    it('keeps classic sync when the flag is off', async () => {
      const { client, svc } = startWith(false, advertised);

      await firstValueFrom(startAccount(svc, SESSION));

      expect(client.startClient.mock.calls[0][0]).not.toHaveProperty(
        'slidingSync',
      );
      expect(svc.slidingSyncFor(SESSION.userId)).toBeNull();
    });

    describe('focusRoom', () => {
      const room = { roomId: '!a:hs', hasEncryptionStateEvent: () => false };

      it('subscribes the open room on a sliding sync account', async () => {
        const { client, svc } = startWith(true, advertised);
        Object.assign(client, { getRoom: vi.fn().mockReturnValue(room) });
        await firstValueFrom(startAccount(svc, SESSION));

        svc.focusRoom('!a:hs');

        expect(
          svc.slidingSyncFor(SESSION.userId)?.getRoomSubscriptions(),
        ).toEqual(new Set(['!a:hs']));
        svc.focusRoom(null);
        expect(
          svc.slidingSyncFor(SESSION.userId)?.getRoomSubscriptions(),
        ).toEqual(new Set());
      });

      it('subscribes a room the client does not hold yet, with the safe subscription', async () => {
        const { client, svc } = startWith(true, advertised);
        Object.assign(client, { getRoom: vi.fn().mockReturnValue(null) });
        await firstValueFrom(startAccount(svc, SESSION));
        const sliding = svc.slidingSyncFor(SESSION.userId)!;
        const use = vi.spyOn(sliding, 'useCustomSubscription');

        svc.focusRoom('!late:hs');

        expect(sliding.getRoomSubscriptions()).toEqual(new Set(['!late:hs']));
        expect(use).toHaveBeenCalledWith('!late:hs', 'encrypted');
      });

      describe('once an unknown room loads', () => {
        const unencrypted = {
          roomId: '!late:hs',
          hasEncryptionStateEvent: () => false,
        };

        function roomArrival(client: ReturnType<typeof fakeClient>) {
          // The newest listener is the one waiting for the room.
          const call = client.on.mock.calls
            .filter(([event]) => event === ClientEvent.Room)
            .at(-1);
          return call?.[1] as (room: unknown) => void;
        }

        it("re-picks an unencrypted room's subscription", async () => {
          const { client, svc } = startWith(true, advertised);
          const getRoom = vi.fn().mockReturnValue(null);
          Object.assign(client, { getRoom });
          await firstValueFrom(startAccount(svc, SESSION));
          const use = vi.spyOn(
            svc.slidingSyncFor(SESSION.userId)!,
            'useCustomSubscription',
          );
          svc.focusRoom('!late:hs');
          getRoom.mockReturnValue(unencrypted);

          roomArrival(client)(unencrypted);

          expect(use).toHaveBeenLastCalledWith('!late:hs', 'unencrypted');
          expect(client.off).toHaveBeenCalledWith(
            ClientEvent.Room,
            expect.any(Function),
          );
        });

        it('does not re-pick after another room was opened', async () => {
          const { client, svc } = startWith(true, advertised);
          const getRoom = vi.fn().mockReturnValue(null);
          Object.assign(client, { getRoom });
          await firstValueFrom(startAccount(svc, SESSION));
          const use = vi.spyOn(
            svc.slidingSyncFor(SESSION.userId)!,
            'useCustomSubscription',
          );
          svc.focusRoom('!late:hs');
          const onRoom = roomArrival(client);
          svc.focusRoom('!other:hs');
          getRoom.mockReturnValue(unencrypted);
          use.mockClear();

          onRoom(unencrypted);

          expect(use).not.toHaveBeenCalled();
        });

        it('does not re-pick on an account that is no longer active', async () => {
          const a = fakeClient();
          const b = fakeClient();
          for (const client of [a, b]) {
            client.getVersions.mockResolvedValue(advertised as never);
            Object.assign(client, { getRoom: vi.fn().mockReturnValue(null) });
          }
          const { svc } = setup(a, b);
          TestBed.inject(FeatureFlagsService).setSlidingSync(true);
          await firstValueFrom(startAccount(svc, SESSION));
          await firstValueFrom(startAccount(svc, SESSION_B));
          svc.setActive(SESSION.userId);
          const use = vi.spyOn(
            svc.slidingSyncFor(SESSION.userId)!,
            'useCustomSubscription',
          );
          svc.focusRoom('!late:hs');
          const onRoom = roomArrival(a);
          svc.setActive(SESSION_B.userId);
          Object.assign(a, { getRoom: vi.fn().mockReturnValue(unencrypted) });
          use.mockClear();

          onRoom(unencrypted);

          expect(use).not.toHaveBeenCalled();
        });
      });

      it('clears the subscription of an account you switched away from', async () => {
        const a = fakeClient();
        const b = fakeClient();
        for (const client of [a, b]) {
          client.getVersions.mockResolvedValue(advertised as never);
          Object.assign(client, { getRoom: vi.fn().mockReturnValue(room) });
        }
        const { svc } = setup(a, b);
        TestBed.inject(FeatureFlagsService).setSlidingSync(true);
        await firstValueFrom(startAccount(svc, SESSION));
        await firstValueFrom(startAccount(svc, SESSION_B));
        svc.setActive(SESSION.userId);
        svc.focusRoom('!a:hs');
        svc.setActive(SESSION_B.userId);

        svc.focusRoom('!b:hs');

        expect(
          svc.slidingSyncFor(SESSION.userId)?.getRoomSubscriptions(),
        ).toEqual(new Set());
        expect(
          svc.slidingSyncFor(SESSION_B.userId)?.getRoomSubscriptions(),
        ).toEqual(new Set(['!b:hs']));
      });

      it('leaves an account without a subscription alone when another account changes room', async () => {
        const a = fakeClient();
        const b = fakeClient();
        for (const client of [a, b]) {
          client.getVersions.mockResolvedValue(advertised as never);
          Object.assign(client, { getRoom: vi.fn().mockReturnValue(room) });
        }
        const { svc } = setup(a, b);
        TestBed.inject(FeatureFlagsService).setSlidingSync(true);
        await firstValueFrom(startAccount(svc, SESSION));
        await firstValueFrom(startAccount(svc, SESSION_B));
        svc.setActive(SESSION_B.userId);
        const resend = vi.spyOn(
          svc.slidingSyncFor(SESSION.userId) as SlidingSync,
          'resend',
        );

        svc.focusRoom('!b:hs');
        svc.focusRoom('!c:hs');

        expect(resend).not.toHaveBeenCalled();
      });

      it("keeps each account's image-pack rooms loaded while the open room changes", async () => {
        const a = fakeClient();
        const b = fakeClient();
        const accounts = [
          { client: a, packRoom: '!packs-a:hs' },
          { client: b, packRoom: '!packs-b:hs' },
        ];
        for (const { client, packRoom } of accounts) {
          client.getVersions.mockResolvedValue(advertised as never);
          Object.assign(client, {
            getRoom: vi
              .fn()
              .mockReturnValue({ ...room, getMyMembership: () => 'join' }),
            getAccountData: () => ({
              getContent: () => ({ rooms: { [packRoom]: { '': {} } } }),
            }),
          });
        }
        const { svc } = setup(a, b);
        TestBed.inject(FeatureFlagsService).setSlidingSync(true);
        await firstValueFrom(startAccount(svc, SESSION));
        await firstValueFrom(startAccount(svc, SESSION_B));
        for (const { client } of accounts) {
          for (const [event, listener] of client.on.mock.calls) {
            if (event !== ClientEvent.AccountData) continue;
            (listener as (e: unknown) => void)({
              getType: () => 'm.image_pack.rooms',
              getContent: () => ({}),
            });
          }
        }
        const roomsOf = (userId: string) =>
          svc.slidingSyncFor(userId)?.getRoomSubscriptions();
        svc.setActive(SESSION.userId);
        svc.focusRoom('!a:hs');
        svc.setActive(SESSION_B.userId);

        svc.focusRoom('!b:hs');

        expect(roomsOf(SESSION.userId)).toEqual(new Set(['!packs-a:hs']));
        expect(roomsOf(SESSION_B.userId)).toEqual(
          new Set(['!packs-b:hs', '!b:hs']),
        );
        const resend = vi.spyOn(
          svc.slidingSyncFor(SESSION.userId) as SlidingSync,
          'resend',
        );
        svc.focusRoom('!c:hs');
        expect(resend).not.toHaveBeenCalled();
      });

      it('does nothing on a classic account', async () => {
        const { client, svc } = startWith(false, advertised);
        Object.assign(client, { getRoom: vi.fn().mockReturnValue(room) });
        await firstValueFrom(startAccount(svc, SESSION));

        expect(() => svc.focusRoom('!a:hs')).not.toThrow();
      });
    });

    describe('the snapshot database', () => {
      beforeEach(() => vi.mocked(deleteSnapshotDatabase).mockClear());

      it('is deleted by a start with the switch off, without waiting for it', async () => {
        vi.mocked(deleteSnapshotDatabase).mockReturnValueOnce(
          new Promise(() => undefined),
        );
        const { svc } = startWith(false, advertised);

        await firstValueFrom(startAccount(svc, SESSION));

        expect(deleteSnapshotDatabase).toHaveBeenCalledWith(SESSION.userId);
      });

      it('is kept by a start with the switch on', async () => {
        const { svc } = startWith(true, advertised);

        await firstValueFrom(startAccount(svc, SESSION));

        expect(deleteSnapshotDatabase).not.toHaveBeenCalled();
      });
    });

    it('starts the sync store even on sliding sync', async () => {
      vi.stubGlobal('indexedDB', {});
      const { svc } = startWith(true, advertised);

      await firstValueFrom(startAccount(svc, SESSION));

      expect(storeMock.startup).toHaveBeenCalledOnce();
      expect(vi.mocked(createClient)).toHaveBeenCalledWith(
        expect.objectContaining({ store: expect.anything() }),
      );
    });
  });

  it('scopes the crypto store to the account via cryptoDatabasePrefix', async () => {
    const client = fakeClient();
    const { svc } = setup(client);

    await firstValueFrom(
      startAccount(svc, { ...SESSION, cryptoPrefix: 'trinity-crypto:@me:hs' }),
    );

    expect(client.initRustCrypto).toHaveBeenCalledWith({
      cryptoDatabasePrefix: 'trinity-crypto:@me:hs',
    });
  });

  describe('crypto store key', () => {
    const KEY = new Uint8Array(32).fill(7);
    const KEYED = {
      ...SESSION,
      cryptoPrefix: 'trinity-crypto:@me:hs:DEV',
      cryptoStoreKeyed: true as const,
    };

    it('opens a keyed store with the key named by that store', async () => {
      const client = fakeClient();
      const { svc, storeKeys } = setup(client);
      vi.mocked(storeKeys.read).mockResolvedValue({
        kind: 'present',
        key: KEY,
      });

      await firstValueFrom(startAccount(svc, KEYED));

      expect(storeKeys.read).toHaveBeenCalledWith('trinity-crypto:@me:hs:DEV');
      expect(client.initRustCrypto).toHaveBeenCalledWith({
        cryptoDatabasePrefix: 'trinity-crypto:@me:hs:DEV',
        storageKey: KEY,
      });
      expect(svc.cryptoStoreEncrypted()).toBe(true);
    });

    it('reads the store key while the sync cache is still loading', async () => {
      vi.stubGlobal('indexedDB', {});
      const client = fakeClient();
      let finishCache = (): void => undefined;
      storeMock.startup.mockReturnValue(
        new Promise<void>((resolve) => (finishCache = resolve)),
      );
      const { svc, storeKeys } = setup(client);
      vi.mocked(storeKeys.read).mockResolvedValue({
        kind: 'present',
        key: KEY,
      });

      const started = firstValueFrom(startAccount(svc, KEYED));
      await vi.waitFor(() => expect(storeMock.startup).toHaveBeenCalled());

      expect(storeKeys.read).toHaveBeenCalledWith('trinity-crypto:@me:hs:DEV');
      expect(client.initRustCrypto).not.toHaveBeenCalled();
      finishCache();
      await started;
      expect(client.initRustCrypto).toHaveBeenCalledWith(
        expect.objectContaining({ storageKey: KEY }),
      );
    });

    it('waits for the sync cache before it reports a lost store key', async () => {
      vi.stubGlobal('indexedDB', {});
      const client = fakeClient();
      let finishCache = (): void => undefined;
      storeMock.startup.mockReturnValue(
        new Promise<void>((resolve) => (finishCache = resolve)),
      );
      const { svc, storeKeys } = setup(client);
      vi.mocked(storeKeys.read).mockResolvedValue({ kind: 'missing' });
      let outcome: unknown = null;

      svc
        .restorePersisted(KEYED, 'activate')
        .subscribe((result) => (outcome = result));
      await vi.waitFor(() => expect(storeKeys.read).toHaveBeenCalled());
      await Promise.resolve();

      expect(outcome).toBeNull();
      expect(storeMock.destroy).not.toHaveBeenCalled();
      finishCache();
      await vi.waitFor(() =>
        expect(outcome).toEqual({
          kind: 'failed',
          failure: 'crypto-store-key-lost',
        }),
      );
    });

    it('opens a store created before keys existed as it is, and says so', async () => {
      const client = fakeClient();
      const { svc, storeKeys } = setup(client);

      await firstValueFrom(
        startAccount(svc, {
          ...SESSION,
          cryptoPrefix: 'trinity-crypto:@me:hs:DEV',
        }),
      );

      // A key on an existing unencrypted store would make it fail to open.
      expect(storeKeys.read).not.toHaveBeenCalled();
      expect(client.initRustCrypto).toHaveBeenCalledWith({
        cryptoDatabasePrefix: 'trinity-crypto:@me:hs:DEV',
      });
      expect(svc.cryptoStoreEncrypted()).toBe(false);
    });

    it('never opens a keyed store whose key is missing, and asks to sign in again', async () => {
      const client = fakeClient();
      const { svc, storeKeys } = setup(client);
      vi.mocked(storeKeys.read).mockResolvedValue({ kind: 'missing' });

      const outcome = await firstValueFrom(
        svc.restorePersisted(KEYED, 'activate'),
      );

      expect(outcome).toEqual({
        kind: 'failed',
        failure: 'crypto-store-key-lost',
      });
      expect(client.initRustCrypto).not.toHaveBeenCalled();
      expect(svc.softLoggedOut()).toEqual(['@me:hs']);
    });

    it('never makes a new store for a device whose store is gone, and asks to sign in again', async () => {
      const client = fakeClient();
      const { svc } = setup(client);
      const storage = TestBed.inject(SessionStorageService);
      vi.mocked(storage.cryptoStoreGone).mockResolvedValue(true);

      const outcome = await firstValueFrom(
        svc.restorePersisted(KEYED, 'activate'),
      );

      expect(outcome).toEqual({
        kind: 'failed',
        failure: 'crypto-store-key-lost',
      });
      expect(client.initRustCrypto).not.toHaveBeenCalled();
      expect(storage.confirmCryptoStore).not.toHaveBeenCalled();
      expect(svc.softLoggedOut()).toEqual(['@me:hs']);
    });

    it("confirms a new sign-in's store once it has opened", async () => {
      const { svc, storeKeys } = setup(fakeClient());
      vi.mocked(storeKeys.read).mockResolvedValue({
        kind: 'present',
        key: KEY,
      });
      const storage = TestBed.inject(SessionStorageService);
      vi.mocked(storage.confirmCryptoStore).mockReturnValue(of(undefined));

      const outcome = await firstValueFrom(
        svc.restorePersisted(
          { ...KEYED, cryptoStorePending: true },
          'activate',
        ),
      );
      expect(outcome).toEqual({ kind: 'ready' });
      expect(storage.confirmCryptoStore).toHaveBeenCalledExactlyOnceWith(
        KEYED.userId,
        KEYED.deviceId,
      );

      await firstValueFrom(svc.restorePersisted(KEYED, 'activate'));
      expect(storage.confirmCryptoStore).toHaveBeenCalledOnce();
    });

    it('never offers the same device again when an OAuth store key is lost', async () => {
      const { svc, storeKeys } = setup(fakeClient());
      vi.mocked(storeKeys.read).mockResolvedValue({ kind: 'missing' });

      await firstValueFrom(
        svc.restorePersisted({ ...KEYED, oidc: OIDC_SESSION.oidc }, 'activate'),
      );

      expect(svc.softLoggedOut()).toEqual(['@me:hs']);
      expect(svc.reauthTargets()).toEqual([]);
    });

    it.each([
      [
        'an unavailable keychain',
        () => Promise.resolve({ kind: 'unavailable' as const }),
      ],
      ['a failed read', () => Promise.reject(new Error('ipc failed'))],
    ])(
      'treats %s as an outage: no sign-in, no new device, the store is kept',
      async (_case, read) => {
        const client = fakeClient();
        const { svc, storeKeys } = setup(client);
        vi.mocked(storeKeys.read).mockImplementation(read);

        const outcome = await firstValueFrom(
          svc.restorePersisted(KEYED, 'activate'),
        );

        expect(outcome).toEqual({
          kind: 'failed',
          failure: 'secure-storage-unavailable',
        });
        expect(client.initRustCrypto).not.toHaveBeenCalled();
        expect(svc.softLoggedOut()).toEqual([]);
      },
    );

    it("opens each account's store with that store's own key", async () => {
      const first = fakeClient();
      const second = fakeClient('https://other.example');
      const { svc, storeKeys } = setup(first, second);
      const keyB = new Uint8Array(32).fill(9);
      vi.mocked(storeKeys.read).mockImplementation(async (prefix) => ({
        kind: 'present',
        key: prefix === 'trinity-crypto:@you:other:DEV2' ? keyB : KEY,
      }));

      await firstValueFrom(startAccount(svc, KEYED));
      await firstValueFrom(
        startAccount(svc, {
          ...SESSION_B,
          cryptoPrefix: 'trinity-crypto:@you:other:DEV2',
          cryptoStoreKeyed: true,
        }),
      );

      expect(first.initRustCrypto).toHaveBeenCalledWith(
        expect.objectContaining({ storageKey: KEY }),
      );
      expect(second.initRustCrypto).toHaveBeenCalledWith(
        expect.objectContaining({ storageKey: keyB }),
      );
    });

    it('reports the active account, following a switch', async () => {
      const { svc, storeKeys } = setup(
        fakeClient(),
        fakeClient('https://other.example'),
      );
      vi.mocked(storeKeys.read).mockResolvedValue({
        kind: 'present',
        key: KEY,
      });
      expect(svc.cryptoStoreEncrypted()).toBeNull();

      await firstValueFrom(startAccount(svc, KEYED));
      await firstValueFrom(startAccount(svc, SESSION_B));
      expect(svc.cryptoStoreEncrypted()).toBe(false);

      svc.setActive(SESSION.userId);
      expect(svc.cryptoStoreEncrypted()).toBe(true);
    });
  });

  it('builds a detached client that never saves refreshed tokens when asked', () => {
    const { svc } = setup(fakeClient());

    svc.detachedClient(OIDC_SESSION, { persistRefreshedTokens: false });

    const options = vi.mocked(createClient).mock.calls[0][0];
    // It can still refresh and revoke at the provider...
    expect(options).toMatchObject({
      refreshToken: 'refresh-tok',
      oauthClientId: 'client-1',
    });
    // ...but whatever it refreshes stays in memory.
    expect(options).not.toHaveProperty('onTokenRefresh');
  });

  it('hands an OIDC session to the SDK token manager', async () => {
    const client = fakeClient();
    const { svc } = setup(client);

    await firstValueFrom(startAccount(svc, OIDC_SESSION));

    const opts = vi.mocked(createClient).mock.calls[0][0];
    // Without oauthClientId matrix-js-sdk 43 refuses to refresh, and the first 401 becomes
    // a hard logout that deletes the crypto store.
    expect(opts).toMatchObject({
      refreshToken: 'refresh-tok',
      oauthClientId: 'client-1',
    });
    expect(typeof opts.onTokenRefresh).toBe('function');
  });

  it('persists refreshed tokens for its own account and hands the write back to the SDK', async () => {
    const client = fakeClient();
    const { svc, storage } = setup(client);
    const write = new Subject<void>();
    vi.mocked(storage.updateTokens).mockReturnValue(write);
    await firstValueFrom(startAccount(svc, { ...OIDC_SESSION, lineage: 'L1' }));
    const opts = vi.mocked(createClient).mock.calls[0][0];

    const pending = opts.onTokenRefresh?.({
      accessToken: 'a2',
      refreshToken: 'r2',
      expiry: new Date(5_000),
    }) as unknown;

    expect(storage.updateTokens).toHaveBeenCalledWith(
      '@me:hs',
      'L1',
      'a2',
      'r2',
      5_000,
    );
    // The SDK awaits this before adopting the new pair; a bare void would let it run on
    // tokens that never reached storage.
    expect(pending).toBeInstanceOf(Promise);
    let settled = false;
    void (pending as Promise<void>).then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    write.next();
    write.complete();
    await expect(pending).resolves.toBeUndefined();
  });

  it('publishes a rotated access token only after storage accepted it', async () => {
    const client = fakeClient();
    const { svc, storage } = setup(client);
    const write = new Subject<void>();
    vi.mocked(storage.updateTokens).mockReturnValue(write);
    const rotations: AccessTokenRotation[] = [];
    svc.accessTokenRotations.subscribe((rotation) => rotations.push(rotation));
    await firstValueFrom(startAccount(svc, OIDC_SESSION));
    const opts = vi.mocked(createClient).mock.calls[0][0];

    const pending = opts.onTokenRefresh?.({
      accessToken: 'a2',
      refreshToken: 'r2',
      expiry: new Date(5_000),
    }) as unknown as Promise<void>;
    await Promise.resolve();
    expect(rotations).toEqual([]);

    write.next();
    write.complete();
    await pending;

    // The access token only: refresh tokens rotate, and a second refresher would sign
    // the app out, so the push handoff never sees one.
    expect(rotations).toEqual([{ userId: '@me:hs', accessToken: 'a2' }]);
  });

  it('knows the expiry of the OAuth token a client starts with, and only for that token', async () => {
    const { svc } = setup(fakeClient());

    await firstValueFrom(startAccount(svc, OIDC_SESSION));

    expect(svc.accessTokenExpiry('@me:hs', 'tok')).toBe(1234);
    expect(svc.accessTokenExpiry('@me:hs', 'another')).toBeUndefined();
    expect(svc.accessTokenExpiry('@you:other', 'tok')).toBeUndefined();
  });

  it('knows no expiry for a password session', async () => {
    const { svc } = setup(fakeClient());

    await firstValueFrom(startAccount(svc, SESSION));

    expect(svc.accessTokenExpiry('@me:hs', 'tok')).toBeUndefined();
  });

  it('moves the expiry to a refreshed token before publishing the rotation', async () => {
    const { svc, storage } = setup(fakeClient());
    const write = new Subject<void>();
    vi.mocked(storage.updateTokens).mockReturnValue(write);
    const seen: (number | undefined)[] = [];
    svc.accessTokenRotations.subscribe(({ userId, accessToken }) =>
      seen.push(svc.accessTokenExpiry(userId, accessToken)),
    );
    await firstValueFrom(startAccount(svc, OIDC_SESSION));
    const opts = vi.mocked(createClient).mock.calls[0][0];

    const pending = opts.onTokenRefresh?.({
      accessToken: 'a2',
      refreshToken: 'r2',
      expiry: new Date(5_000),
    }) as unknown as Promise<void>;
    await Promise.resolve();
    // Not stored yet: the client still holds the old token.
    expect(svc.accessTokenExpiry('@me:hs', 'a2')).toBeUndefined();
    expect(svc.accessTokenExpiry('@me:hs', 'tok')).toBe(1234);

    write.next();
    write.complete();
    await pending;

    expect(seen).toEqual([5_000]);
    expect(svc.accessTokenExpiry('@me:hs', 'tok')).toBeUndefined();
  });

  it('forgets the expiry when the account is removed', async () => {
    const { svc } = setup(fakeClient());
    await firstValueFrom(startAccount(svc, OIDC_SESSION));

    await firstValueFrom(svc.remove('@me:hs'));

    expect(svc.accessTokenExpiry('@me:hs', 'tok')).toBeUndefined();
  });

  it('refreshes nothing for an account that is not a live OAuth account', async () => {
    const client = {
      ...fakeClient(),
      http: { refreshOAuthTokens: vi.fn().mockResolvedValue(true) },
    };
    const { svc } = setup(client);
    await firstValueFrom(startAccount(svc, SESSION));

    await expect(
      firstValueFrom(svc.refreshAccessToken('@me:hs')),
    ).resolves.toBe(false);
    await expect(
      firstValueFrom(svc.refreshAccessToken('@nobody:hs')),
    ).resolves.toBe(false);
    expect(client.http.refreshOAuthTokens).not.toHaveBeenCalled();
    expect(svc.canRefreshAccessToken('@me:hs')).toBe(false);
    expect(svc.canRefreshAccessToken('@nobody:hs')).toBe(false);
  });

  it('refreshes nothing for an OAuth sign-in that came without a refresh token', async () => {
    const client = {
      ...fakeClient(),
      http: { refreshOAuthTokens: vi.fn().mockResolvedValue(true) },
    };
    const { svc } = setup(client);
    const { refreshToken: _unused, ...withoutRefreshToken } = OIDC_SESSION;
    await firstValueFrom(startAccount(svc, withoutRefreshToken));

    await expect(
      firstValueFrom(svc.refreshAccessToken('@me:hs')),
    ).resolves.toBe(false);
    expect(client.http.refreshOAuthTokens).not.toHaveBeenCalled();
    expect(svc.canRefreshAccessToken('@me:hs')).toBe(false);
  });

  it('can refresh a live OAuth account with a refresh token until it is removed', async () => {
    const { svc } = setup(fakeClient());
    await firstValueFrom(startAccount(svc, OIDC_SESSION));

    expect(svc.canRefreshAccessToken('@me:hs')).toBe(true);

    await firstValueFrom(svc.remove('@me:hs'));

    expect(svc.canRefreshAccessToken('@me:hs')).toBe(false);
  });

  describe('a refresh from a client the account no longer runs on', () => {
    const REPLACEMENT = {
      ...OIDC_SESSION,
      accessToken: 'tok-new',
      refreshToken: 'refresh-new',
      accessTokenExpiresAt: 9_999,
    };
    const LATE_TOKENS = {
      accessToken: 'a-late',
      refreshToken: 'r-late',
      expiry: new Date(5_000),
    };
    const OIDC_SESSION_B = {
      ...OIDC_SESSION,
      ...SESSION_B,
      refreshToken: 'refresh-tok2',
    };

    /**
     * The real SessionStorageService (and its lineage compare-and-swap) over in-memory
     * secure storage and Preferences; only the Matrix clients are fakes.
     */
    function setupWithRealStorage() {
      prefs.clear();
      const secrets = new Map<string, string>();
      TestBed.configureTestingModule({
        providers: [
          MatrixClientService,
          SessionStorageService,
          MockProvider(SecureStorageService),
          MockProvider(CryptoStoreKeyService),
        ],
      });
      const secure = TestBed.inject(SecureStorageService);
      vi.mocked(secure.get).mockImplementation(
        async (key) => secrets.get(key) ?? null,
      );
      vi.mocked(secure.set).mockImplementation(async (key, value) => {
        secrets.set(key, value);
      });
      vi.mocked(secure.remove).mockImplementation(async (key) => {
        secrets.delete(key);
      });
      const storeKeys = TestBed.inject(CryptoStoreKeyService);
      vi.mocked(storeKeys.create).mockResolvedValue(new Uint8Array(32));
      vi.mocked(storeKeys.read).mockResolvedValue({
        kind: 'present',
        key: new Uint8Array(32),
      });
      vi.mocked(storeKeys.remove).mockResolvedValue(undefined);
      const svc = TestBed.inject(MatrixClientService);
      const storage = TestBed.inject(SessionStorageService);
      const rotations: AccessTokenRotation[] = [];
      svc.accessTokenRotations.subscribe((rotation) =>
        rotations.push(rotation),
      );
      /** Persist a sign-in and start it the way Account Runtime does. */
      const signIn = async (
        session: MatrixSession,
        activation: 'activate' | 'background' = 'activate',
      ) => {
        const stored = await firstValueFrom(
          storage.persistForEstablishment(session, 'upsert'),
        );
        await expect(
          firstValueFrom(svc.restorePersisted(stored, activation)),
        ).resolves.toEqual({ kind: 'ready' });
        return vi.mocked(createClient).mock.calls.at(-1)![0];
      };
      const storedAccessToken = (userId = '@me:hs') =>
        secrets.get(`matrix.accessToken:${userId}`);
      return { svc, storage, rotations, signIn, storedAccessToken };
    }

    it('persists and publishes a live restored client refresh', async () => {
      vi.mocked(createClient).mockReturnValue(fakeClient() as never);
      const { svc, rotations, signIn, storedAccessToken } =
        setupWithRealStorage();
      const opts = await signIn(OIDC_SESSION);

      await opts.onTokenRefresh?.(LATE_TOKENS);

      expect(storedAccessToken()).toBe('a-late');
      expect(rotations).toEqual([{ userId: '@me:hs', accessToken: 'a-late' }]);
      expect(svc.accessTokenExpiry('@me:hs', 'a-late')).toBe(5_000);
    });

    it("leaves a same-account re-sign-in's tokens alone", async () => {
      vi.mocked(createClient)
        .mockReturnValueOnce(fakeClient() as never)
        .mockReturnValueOnce(fakeClient() as never);
      const { svc, rotations, signIn, storedAccessToken } =
        setupWithRealStorage();
      const replacedOpts = await signIn(OIDC_SESSION);
      await signIn(REPLACEMENT);

      await expect(
        replacedOpts.onTokenRefresh?.(LATE_TOKENS),
      ).resolves.toBeUndefined();

      expect(storedAccessToken()).toBe('tok-new');
      expect(rotations).toEqual([]);
      expect(svc.accessTokenExpiry('@me:hs', 'tok-new')).toBe(9_999);
      expect(svc.accessTokenExpiry('@me:hs', 'a-late')).toBeUndefined();
    });

    it("keeps a new sign-in's tokens when the old client refreshes during its save", async () => {
      vi.mocked(createClient)
        .mockReturnValueOnce(fakeClient() as never)
        .mockReturnValueOnce(fakeClient() as never);
      const { svc, storage, rotations, signIn, storedAccessToken } =
        setupWithRealStorage();
      const replacedOpts = await signIn(OIDC_SESSION);

      // The new sign-in's save is queued first; the old client, still live, refreshes
      // before the new client replaces it.
      const [stored] = await Promise.all([
        firstValueFrom(storage.persistForEstablishment(REPLACEMENT, 'upsert')),
        replacedOpts.onTokenRefresh?.(LATE_TOKENS),
      ]);
      await firstValueFrom(svc.restorePersisted(stored, 'activate'));

      expect(storedAccessToken()).toBe('tok-new');
      expect(svc.accessTokenExpiry('@me:hs', 'tok-new')).toBe(9_999);
      // The old client was still live, so its rotation was published for it.
      expect(rotations).toEqual([{ userId: '@me:hs', accessToken: 'a-late' }]);
    });

    it('publishes nothing for a refresh whose client was replaced while storage wrote it', async () => {
      const { svc, storage } = setup(fakeClient(), fakeClient());
      const write = new Subject<void>();
      vi.mocked(storage.updateTokens).mockReturnValue(write);
      const rotations: AccessTokenRotation[] = [];
      svc.accessTokenRotations.subscribe((rotation) =>
        rotations.push(rotation),
      );
      await firstValueFrom(svc.restorePersisted(OIDC_SESSION, 'activate'));
      const replacedOpts = vi.mocked(createClient).mock.calls[0][0];
      const pending = replacedOpts.onTokenRefresh?.(
        LATE_TOKENS,
      ) as unknown as Promise<void>;
      await firstValueFrom(svc.restorePersisted(REPLACEMENT, 'activate'));

      write.next();
      write.complete();
      await pending;

      expect(rotations).toEqual([]);
      expect(svc.accessTokenExpiry('@me:hs', 'tok-new')).toBe(9_999);
      expect(svc.accessTokenExpiry('@me:hs', 'a-late')).toBeUndefined();
    });

    it.each([
      [
        'rolled back',
        (svc: MatrixClientService) =>
          firstValueFrom(svc.rollbackAccountStart('@me:hs')),
      ],
      ['stopped', (svc: MatrixClientService) => firstValueFrom(svc.stop())],
    ] as const)(
      'persists the refresh of a client %s while its sign-in is stored, publishing nothing',
      async (_, end) => {
        vi.mocked(createClient)
          .mockReturnValueOnce(fakeClient() as never)
          .mockReturnValueOnce(fakeClient('https://other.example') as never);
        const { svc, rotations, signIn, storedAccessToken } =
          setupWithRealStorage();
        const opts = await signIn(OIDC_SESSION);
        await signIn(OIDC_SESSION_B, 'background');
        await end(svc);
        expect(svc.clientFor('@me:hs')).toBeNull();

        await opts.onTokenRefresh?.(LATE_TOKENS);

        // With refresh-token rotation these are the only valid next tokens.
        expect(storedAccessToken()).toBe('a-late');
        expect(rotations).toEqual([]);
        expect(svc.accessTokenExpiry('@me:hs', 'a-late')).toBeUndefined();
      },
    );

    it('writes nothing for a refresh after the account was signed out', async () => {
      vi.mocked(createClient).mockReturnValue(fakeClient() as never);
      const { svc, storage, rotations, signIn, storedAccessToken } =
        setupWithRealStorage();
      const opts = await signIn(OIDC_SESSION);
      await firstValueFrom(svc.remove('@me:hs'));
      await firstValueFrom(storage.remove('@me:hs'));

      await opts.onTokenRefresh?.(LATE_TOKENS);

      expect(storedAccessToken()).toBeUndefined();
      expect(await firstValueFrom(storage.record('@me:hs'))).toBeNull();
      expect(rotations).toEqual([]);
    });

    it('keeps an in-flight OAuth start tracked when the runtime stops the live accounts', async () => {
      const starting = fakeClient();
      let release!: () => void;
      starting.initRustCrypto.mockReturnValue(
        new Promise<void>((resolve) => (release = resolve)),
      );
      const { svc } = setup(fakeClient('https://other.example'), starting);
      await firstValueFrom(startAccount(svc, SESSION_B));

      const added = firstValueFrom(startAccount(svc, OIDC_SESSION));
      await vi.waitFor(() =>
        expect(starting.initRustCrypto).toHaveBeenCalled(),
      );
      await firstValueFrom(svc.stop());
      release();
      await added;

      expect(svc.clientFor('@me:hs')).toBe(starting);
      expect(svc.accessTokenExpiry('@me:hs', 'tok')).toBe(1234);
      expect(svc.canRefreshAccessToken('@me:hs')).toBe(true);
    });

    it("persists a detached client's refresh without moving the live client's pair", async () => {
      const { svc, storage } = setup(fakeClient());
      vi.mocked(storage.updateTokens).mockReturnValue(of(void 0));
      const rotations: AccessTokenRotation[] = [];
      svc.accessTokenRotations.subscribe((rotation) =>
        rotations.push(rotation),
      );
      const session = { ...OIDC_SESSION, lineage: 'L1' };
      await firstValueFrom(svc.restorePersisted(session, 'activate'));
      svc.detachedClient(session);
      const detachedOpts = vi.mocked(createClient).mock.calls[1][0];

      await detachedOpts.onTokenRefresh?.(LATE_TOKENS);

      expect(storage.updateTokens).toHaveBeenCalledWith(
        '@me:hs',
        'L1',
        'a-late',
        'r-late',
        5_000,
      );
      expect(rotations).toEqual([]);
      expect(svc.accessTokenExpiry('@me:hs', 'tok')).toBe(1234);
    });
  });

  it('reports a refresh that throws as false instead of an error', async () => {
    const client = {
      ...fakeClient(),
      http: {
        refreshOAuthTokens: vi.fn().mockRejectedValue(new Error('boom')),
      },
    };
    const { svc } = setup(client);
    await firstValueFrom(startAccount(svc, OIDC_SESSION));

    await expect(
      firstValueFrom(svc.refreshAccessToken('@me:hs')),
    ).resolves.toBe(false);
    expect(client.http.refreshOAuthTokens).toHaveBeenCalledOnce();
  });

  describe('signOutAll', () => {
    it('logs out every live client', async () => {
      const a = fakeClient();
      const b = fakeClient('https://other.example');
      const logoutA = vi.fn().mockResolvedValue(undefined);
      const logoutB = vi.fn().mockResolvedValue(undefined);
      (a as unknown as { logout: unknown }).logout = logoutA;
      (b as unknown as { logout: unknown }).logout = logoutB;
      vi.mocked(createClient).mockReturnValueOnce(a as never);
      vi.mocked(createClient).mockReturnValueOnce(b as never);
      const { svc } = setup();
      await firstValueFrom(startAccount(svc, SESSION));
      await firstValueFrom(startAccount(svc, SESSION_B));

      await firstValueFrom(svc.signOutAll());

      // `true` = stop the client from re-authenticating; the device is being discarded.
      expect(logoutA).toHaveBeenCalledWith(true);
      expect(logoutB).toHaveBeenCalledWith(true);
    });

    it('signs nothing out once the clients have been torn down', async () => {
      // The ordering trap this method carries: it reads the live-client registry, and
      // `stop()` empties it. Calling this after a teardown is a silent no-op that looks
      // identical from the outside — a caller that sequences them the wrong way round
      // ships a sign-out phase that never sends a request.
      const client = fakeClient();
      const logout = vi.fn().mockResolvedValue(undefined);
      (client as unknown as { logout: unknown }).logout = logout;
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));
      await firstValueFrom(svc.stop());

      await firstValueFrom(svc.signOutAll());

      expect(logout).not.toHaveBeenCalled();
    });

    it('resolves even when a homeserver refuses the logout', async () => {
      const client = fakeClient();
      (client as unknown as { logout: unknown }).logout = vi
        .fn()
        .mockRejectedValue(new Error('homeserver down'));
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));

      await expect(firstValueFrom(svc.signOutAll())).resolves.toBeUndefined();
    });
  });

  it('passes no OAuth token wiring for a password or SSO session', async () => {
    const client = fakeClient();
    const { svc } = setup(client);

    await firstValueFrom(startAccount(svc, SESSION));

    const opts = vi.mocked(createClient).mock.calls[0][0];
    expect(opts.refreshToken).toBeUndefined();
    expect(opts.oauthClientId).toBeUndefined();
    expect(opts.onTokenRefresh).toBeUndefined();
  });

  it('does not publish the client until startClient resolves', async () => {
    const client = fakeClient();
    client.startClient.mockRejectedValue(new Error('sync failed'));
    const { svc } = setup(client);

    await expect(firstValueFrom(startAccount(svc, SESSION))).rejects.toThrow(
      'sync failed',
    );
    // Rolled back: client stopped, 4S key cleared, nothing left half-initialized.
    expect(client.stopClient).toHaveBeenCalled();
    expect(clearHolder).toHaveBeenCalled();
    expect(svc.isInitialized).toBe(false);
  });

  it('does not report an Account ready before its projection barrier acknowledges', async () => {
    const client = fakeClient();
    const { svc, projections } = setup(client);
    const barrier = new Subject<ProjectionReadiness>();
    const waitFor = vi.spyOn(projections, 'waitFor').mockReturnValue(barrier);

    let settled = false;
    const start = firstValueFrom(
      svc.restorePersisted(SESSION, 'background'),
    ).then((outcome) => {
      settled = true;
      return outcome;
    });
    await vi.waitFor(() => expect(waitFor).toHaveBeenCalledOnce());
    expect(waitFor).toHaveBeenCalledWith({
      kind: 'exact-account',
      accountId: '@me:hs',
    });
    expect(settled).toBe(false);

    barrier.next({
      scope: { kind: 'exact-account', accountId: '@me:hs' },
      durationMs: 1,
      projectionCount: 1,
      listenerCount: 1,
      retainedBytes: 0,
      acknowledgements: [{ projectionId: 'matrix.sync-state', generation: 1 }],
    });
    barrier.complete();

    await expect(start).resolves.toEqual({ kind: 'ready' });
  });

  it('announces a client as it goes live, before the start finishes', async () => {
    const client = fakeClient();
    const { svc } = setup(client);
    let starting = true;
    const announced: unknown[] = [];
    svc.clientStarted.subscribe((id) =>
      announced.push([id, svc.accountIds(), svc.clientFor(id), starting]),
    );

    await firstValueFrom(startAccount(svc, SESSION));
    starting = false;

    expect(announced).toEqual([['@me:hs', ['@me:hs'], client, true]]);
  });

  it('activates a fully started Account and leaves the others live', async () => {
    const { svc } = setup(fakeClient(), fakeClient());
    await firstValueFrom(startAccount(svc, SESSION));
    await firstValueFrom(startAccount(svc, SESSION_B));

    svc.activateAccount('@me:hs');

    expect(svc.activeUserId()).toBe('@me:hs');
    expect(svc.accountIds()).toEqual(['@me:hs', '@you:other']);
  });

  it('rejects Active placement for an Account that is not live', () => {
    const { svc } = setup();

    expect(() => svc.activateAccount('@missing:hs')).toThrow(/not live/i);
  });

  it('rolls back a background Account start without wiping its stores', async () => {
    const client = fakeClient();
    const { svc } = setup(client);
    await firstValueFrom(svc.restorePersisted(SESSION, 'background'));

    await firstValueFrom(svc.rollbackAccountStart('@me:hs'));

    expect(svc.accountIds()).toEqual([]);
    expect(client.stopClient).toHaveBeenCalled();
    expect(client.clearStores).not.toHaveBeenCalled();
  });

  it('stop() tears down without clearing the stores', async () => {
    const client = fakeClient();
    const { svc } = setup(client);
    await firstValueFrom(startAccount(svc, SESSION));

    await firstValueFrom(svc.stop());

    expect(client.stopClient).toHaveBeenCalled();
    expect(client.clearStores).not.toHaveBeenCalled();
    expect(svc.isInitialized).toBe(false);
  });

  it('reads verification requests from history until the account is removed', async () => {
    const client = fakeClient();
    const onLiveEventFromSync = vi.fn().mockResolvedValue(undefined);
    client.getUserId.mockReturnValue(SESSION.userId);
    const timelineListeners = new Set<(...args: unknown[]) => void>();
    client.on.mockImplementation((event, listener) => {
      if (event === RoomEvent.Timeline) timelineListeners.add(listener);
    });
    client.off.mockImplementation((_event, listener) =>
      timelineListeners.delete(listener),
    );
    const timeline = { getEvents: () => [] };
    const room = {
      getLiveTimeline: () => timeline,
      getMyMembership: () => 'join',
    };
    const loadOlderRequest = (): void => {
      const request = new MatrixEvent({
        event_id: '$request',
        type: 'm.room.message',
        sender: '@alice:hs',
        origin_server_ts: Date.now(),
        content: {
          msgtype: 'm.key.verification.request',
          to: SESSION.userId,
        },
      });
      for (const listener of timelineListeners) {
        listener(request, room, true, false, { timeline });
      }
    };
    const { svc } = setup(client);
    await firstValueFrom(startAccount(svc, SESSION));
    client.getCrypto.mockReturnValue({ onLiveEventFromSync });

    loadOlderRequest();
    expect(onLiveEventFromSync).toHaveBeenCalledOnce();

    await firstValueFrom(svc.remove(SESSION.userId));
    loadOlderRequest();
    expect(onLiveEventFromSync).toHaveBeenCalledOnce();
  });

  it('remove() stops the active client and wipes the stores + 4S key', async () => {
    const client = fakeClient();
    const { svc } = setup(client);
    await firstValueFrom(startAccount(svc, SESSION));
    clearHolder.mockClear();

    await firstValueFrom(svc.remove(SESSION.userId));

    expect(client.stopClient).toHaveBeenCalled();
    expect(client.clearStores).toHaveBeenCalledOnce();
    expect(clearHolder).toHaveBeenCalled();
    expect(svc.isInitialized).toBe(false);
  });

  it("wipes the account's OWN Rust crypto store (its cryptoDatabasePrefix), not the SDK default", async () => {
    const client = fakeClient();
    const { svc } = setup(client);
    await firstValueFrom(
      startAccount(svc, { ...SESSION, cryptoPrefix: 'trinity-crypto:@me:hs' }),
    );

    await firstValueFrom(svc.remove(SESSION.userId));

    // clearStores() must target THIS account's per-account prefix. Called with no
    // args, the SDK deletes only the default-prefix Rust crypto DB and orphans this
    // account's real store — so a later fresh login (new device id, same
    // userId-derived prefix) reopens a store whose device id mismatches the new one,
    // and initRustCrypto throws "the account in the store doesn't match the account
    // in the constructor".
    expect(client.clearStores).toHaveBeenCalledWith({
      cryptoDatabasePrefix: 'trinity-crypto:@me:hs',
    });
  });

  it('wipes with an undefined prefix for a migrated legacy account (SDK default store)', async () => {
    const client = fakeClient();
    const { svc } = setup(client);
    await firstValueFrom(startAccount(svc, SESSION)); // no cryptoPrefix → SDK default store

    await firstValueFrom(svc.remove(SESSION.userId));

    // A legacy account really lives on the default prefix, so wiping must pass it
    // through unchanged (the SDK falls back to its default) — not invent a prefix.
    expect(client.clearStores).toHaveBeenCalledWith({
      cryptoDatabasePrefix: undefined,
    });
  });

  /** Grab the HttpApiEvent.SessionLoggedOut handler the service registered. */
  function loggedOutHandler(client: ReturnType<typeof fakeClient>) {
    return client.on.mock.calls.find(
      ([evt]) => evt === HttpApiEvent.SessionLoggedOut,
    )?.[1] as (err: unknown) => void;
  }

  it('keeps the drafts of an account until it is removed', async () => {
    const { svc } = setup(fakeClient());
    await firstValueFrom(startAccount(svc, SESSION));
    expect(svc.keepsDraftsOf('@me:hs')).toBe(true);
    expect(svc.keepsDraftsOf(null)).toBe(true); // text no account is named for

    await firstValueFrom(svc.remove('@me:hs'));

    expect(svc.keepsDraftsOf('@me:hs')).toBe(false);
  });

  it('soft-logout stops the account without wiping and marks it for re-auth', async () => {
    const client = fakeClient();
    const { svc, storage } = setup(client);
    vi.mocked(storage.invalidateToken).mockReturnValue(of(undefined));
    await firstValueFrom(startAccount(svc, SESSION));
    const ended = vi.fn();
    svc.endedByServer.subscribe(ended);

    loggedOutHandler(client)({ data: { soft_logout: true } });

    expect(ended).not.toHaveBeenCalled();

    expect(client.stopClient).toHaveBeenCalled();
    expect(client.clearStores).not.toHaveBeenCalled(); // stores preserved for re-auth
    expect(storage.remove).not.toHaveBeenCalled(); // registry entry preserved
    expect(storage.invalidateToken).toHaveBeenCalledWith('@me:hs'); // dead token dropped
    expect(svc.softLoggedOut()).toContain('@me:hs');
    expect(svc.keepsDraftsOf('@me:hs')).toBe(true); // for the sign-in that restores it
    expect(svc.isInitialized).toBe(false); // it was the only account
  });

  it('soft-logout of the active account repoints active + storage to a survivor', async () => {
    const a = fakeClient();
    const b = fakeClient();
    const { svc, storage } = setup(a, b);
    vi.mocked(storage.invalidateToken).mockReturnValue(of(undefined));
    vi.mocked(storage.setActive).mockReturnValue(of(undefined));
    await firstValueFrom(startAccount(svc, SESSION)); // A active
    await firstValueFrom(startAccount(svc, SESSION_B)); // B added, now active

    loggedOutHandler(b)({ data: { soft_logout: true } });

    expect(svc.activeUserId()).toBe('@me:hs'); // A survives and becomes active
    expect(svc.softLoggedOut()).toContain('@you:other');
    expect(storage.setActive).toHaveBeenCalledWith('@me:hs'); // persisted active reconciled
    expect(svc.isInitialized).toBe(true);
  });

  it('hard-logout wipes the account and drops its registry entry', async () => {
    const client = fakeClient();
    const { svc, storage } = setup(client);
    vi.mocked(storage.remove).mockReturnValue(of(undefined));
    await firstValueFrom(startAccount(svc, SESSION));
    const ended: { accountId: string; stillLive: boolean }[] = [];
    svc.endedByServer.subscribe((accountId) =>
      ended.push({
        accountId,
        stillLive: svc.accountIds().includes(accountId),
      }),
    );

    loggedOutHandler(client)({ data: { soft_logout: false } });

    // Whoever clears the account's other data must find its client gone.
    expect(ended).toEqual([{ accountId: '@me:hs', stillLive: false }]);

    expect(client.stopClient).toHaveBeenCalled();
    expect(client.clearStores).toHaveBeenCalledOnce(); // wiped
    expect(storage.remove).toHaveBeenCalledWith('@me:hs');
    expect(svc.softLoggedOut()).not.toContain('@me:hs');
  });

  it('re-authenticating a soft-logged-out account clears the flag', async () => {
    const a = fakeClient();
    const b = fakeClient();
    const { svc, storage } = setup(a, b);
    vi.mocked(storage.invalidateToken).mockReturnValue(of(undefined));
    await firstValueFrom(startAccount(svc, SESSION));

    loggedOutHandler(a)({ data: { soft_logout: true } });
    expect(svc.softLoggedOut()).toContain('@me:hs');

    // Re-auth = the same account logging back in (its store + registry survived).
    await firstValueFrom(startAccount(svc, SESSION));

    expect(svc.softLoggedOut()).not.toContain('@me:hs');
    expect(svc.isInitialized).toBe(true);
  });

  describe('accounts offered the prefilled re-auth', () => {
    const OIDC_SESSION_B = { ...SESSION_B, oidc: OIDC_SESSION.oidc };

    async function twoSignedOut() {
      const a = fakeClient();
      const b = fakeClient();
      const again = fakeClient();
      const ctx = setup(a, b, again);
      vi.mocked(ctx.storage.invalidateToken).mockReturnValue(of(undefined));
      vi.mocked(ctx.storage.setActive).mockReturnValue(of(undefined));
      await firstValueFrom(startAccount(ctx.svc, OIDC_SESSION));
      await firstValueFrom(startAccount(ctx.svc, OIDC_SESSION_B));
      loggedOutHandler(a)({ data: { soft_logout: false } });
      loggedOutHandler(b)({ data: { soft_logout: false } });
      return ctx;
    }

    it('offers the first signed-out OAuth account, and clearing it keeps the other offered', async () => {
      const { svc } = await twoSignedOut();
      expect(svc.reauthTargets()).toEqual(['@me:hs', '@you:other']);

      await firstValueFrom(startAccount(svc, OIDC_SESSION));

      expect(svc.reauthTargets()).toEqual(['@you:other']);
      expect(svc.softLoggedOut()).toEqual(['@you:other']);
    });

    it('stops offering an account once it is removed', async () => {
      const { svc } = await twoSignedOut();

      await firstValueFrom(svc.remove('@me:hs'));

      expect(svc.reauthTargets()).toEqual(['@you:other']);
    });

    it('forgets every offer when the clients are torn down', async () => {
      const { svc } = await twoSignedOut();

      await firstValueFrom(svc.stop());

      expect(svc.reauthTargets()).toEqual([]);
    });

    it('offers a password account the server soft-logged-out', async () => {
      const client = fakeClient();
      const { svc, storage } = setup(client);
      vi.mocked(storage.invalidateToken).mockReturnValue(of(undefined));
      await firstValueFrom(startAccount(svc, SESSION));

      loggedOutHandler(client)({ data: { soft_logout: true } });

      expect(svc.softLoggedOut()).toEqual(['@me:hs']);
      expect(svc.reauthTargets()).toEqual(['@me:hs']);
    });

    it('lists an account once however often it is asked for', () => {
      const { svc } = setup(fakeClient());

      svc.requireReauthentication('@me:hs', true);
      svc.requireReauthentication('@me:hs', true);
      svc.requireReauthentication('@you:other', false);

      expect(svc.reauthTargets()).toEqual(['@me:hs']);
      expect(svc.softLoggedOut()).toEqual(['@me:hs', '@you:other']);
    });

    it.each([
      ['an OAuth account', OIDC_SESSION],
      ['a password account', SESSION],
    ] as const)(
      'on a restore the server refuses, offers %s',
      async (_case, session) => {
        const client = fakeClient();
        client.startClient.mockRejectedValue({
          errcode: 'M_UNKNOWN_TOKEN',
          httpStatus: 401,
        });
        const { svc } = setup(client);

        await firstValueFrom(svc.restorePersisted(session, 'activate'));

        expect(svc.softLoggedOut()).toEqual(['@me:hs']);
        expect(svc.reauthTargets()).toEqual(['@me:hs']);
      },
    );
  });

  describe('a held server logout', () => {
    it('stops the account without wiping or touching the registry, and reports it', async () => {
      const client = fakeClient();
      const { svc, storage } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));
      const onTokenDied = vi.fn();
      const hold = svc.holdServerLogout('@me:hs', { onTokenDied });

      loggedOutHandler(client)({ data: { soft_logout: false } });

      expect(client.stopClient).toHaveBeenCalled();
      expect(client.clearStores).not.toHaveBeenCalled();
      expect(storage.remove).not.toHaveBeenCalled();
      expect(hold.tokenDied()).toBe(true);
      expect(onTokenDied).toHaveBeenCalledOnce();
      expect(svc.accountIds()).toEqual(['@me:hs']);
    });

    it('replays the recorded logout through the hard path when released as not deleted', async () => {
      const client = fakeClient();
      const { svc, storage } = setup(client);
      vi.mocked(storage.remove).mockReturnValue(of(undefined));
      await firstValueFrom(startAccount(svc, SESSION));
      const hold = svc.holdServerLogout('@me:hs');
      loggedOutHandler(client)({ data: { soft_logout: false } });

      hold.release({ deleted: false });

      expect(client.clearStores).toHaveBeenCalledOnce();
      expect(storage.remove).toHaveBeenCalledWith('@me:hs');
    });

    it('forgets the recorded logout once the account signs in again', async () => {
      const old = fakeClient();
      const signedIn = fakeClient();
      const { svc, storage } = setup(old, signedIn);
      await firstValueFrom(startAccount(svc, SESSION));
      const hold = svc.holdServerLogout('@me:hs');
      loggedOutHandler(old)({ data: { soft_logout: false } });
      await firstValueFrom(startAccount(svc, SESSION));

      hold.release({ deleted: false });

      expect(hold.tokenDied()).toBe(false);
      expect(signedIn.stopClient).not.toHaveBeenCalled();
      expect(signedIn.clearStores).not.toHaveBeenCalled();
      expect(storage.remove).not.toHaveBeenCalled();
      expect(svc.accountIds()).toEqual(['@me:hs']);
    });

    it('still holds and replays a logout of the account that signed in again', async () => {
      const old = fakeClient();
      const signedIn = fakeClient();
      const { svc, storage } = setup(old, signedIn);
      vi.mocked(storage.remove).mockReturnValue(of(undefined));
      await firstValueFrom(startAccount(svc, SESSION));
      const hold = svc.holdServerLogout('@me:hs');
      loggedOutHandler(old)({ data: { soft_logout: false } });
      await firstValueFrom(startAccount(svc, SESSION));

      loggedOutHandler(signedIn)({ data: { soft_logout: false } });
      expect(hold.tokenDied()).toBe(true);
      expect(storage.remove).not.toHaveBeenCalled();
      hold.release({ deleted: false });

      expect(signedIn.clearStores).toHaveBeenCalledOnce();
      expect(storage.remove).toHaveBeenCalledWith('@me:hs');
    });

    it('stops being held once released or once the account is removed another way', async () => {
      const { svc } = setup(fakeClient());
      await firstValueFrom(startAccount(svc, SESSION));
      const released = svc.holdServerLogout('@me:hs');
      const removed = svc.holdServerLogout('@me:hs');
      expect(removed.isHeld()).toBe(true);

      released.release({ deleted: false });
      await firstValueFrom(svc.remove('@me:hs'));

      expect(released.isHeld()).toBe(false);
      expect(removed.isHeld()).toBe(false);
    });

    it('leaves the account to the deletion cleanup when released as deleted', async () => {
      const client = fakeClient();
      const { svc, storage } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));
      const hold = svc.holdServerLogout('@me:hs');
      loggedOutHandler(client)({ data: { soft_logout: false } });

      hold.release({ deleted: true });

      expect(client.clearStores).not.toHaveBeenCalled();
      expect(storage.remove).not.toHaveBeenCalled();
    });

    it('does nothing on release when the token never died', async () => {
      const client = fakeClient();
      const { svc, storage } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));

      svc.holdServerLogout('@me:hs').release({ deleted: false });

      expect(client.stopClient).not.toHaveBeenCalled();
      expect(storage.remove).not.toHaveBeenCalled();
      expect(svc.isInitialized).toBe(true);
    });

    it('takes the hard path again once released', async () => {
      const client = fakeClient();
      const { svc, storage } = setup(client);
      vi.mocked(storage.remove).mockReturnValue(of(undefined));
      await firstValueFrom(startAccount(svc, SESSION));
      svc.holdServerLogout('@me:hs').release({ deleted: false });

      loggedOutHandler(client)({ data: { soft_logout: false } });

      expect(storage.remove).toHaveBeenCalledWith('@me:hs');
    });

    it('leaves a soft logout to the ordinary soft path', async () => {
      const client = fakeClient();
      const { svc, storage } = setup(client);
      vi.mocked(storage.invalidateToken).mockReturnValue(of(undefined));
      await firstValueFrom(startAccount(svc, SESSION));
      const hold = svc.holdServerLogout('@me:hs');

      loggedOutHandler(client)({ data: { soft_logout: true } });

      expect(svc.softLoggedOut()).toContain('@me:hs');
      expect(hold.tokenDied()).toBe(false);
    });

    it('reports a sign-in after a soft logout, but not a plain start', async () => {
      const a = fakeClient();
      const b = fakeClient();
      const { svc, storage } = setup(a, b, fakeClient());
      vi.mocked(storage.invalidateToken).mockReturnValue(of(undefined));
      vi.mocked(storage.setActive).mockReturnValue(of(undefined));
      await firstValueFrom(startAccount(svc, SESSION));
      const onSignedInAgain = vi.fn();
      svc.holdServerLogout('@me:hs', { onSignedInAgain });

      await firstValueFrom(startAccount(svc, SESSION));
      expect(onSignedInAgain).not.toHaveBeenCalled();

      loggedOutHandler(b)({ data: { soft_logout: true } });
      await firstValueFrom(startAccount(svc, SESSION));

      expect(onSignedInAgain).toHaveBeenCalledOnce();
    });

    it('holds only the named account', async () => {
      const a = fakeClient();
      const b = fakeClient();
      const { svc, storage } = setup(a, b);
      vi.mocked(storage.remove).mockReturnValue(of(undefined));
      vi.mocked(storage.setActive).mockReturnValue(of(undefined));
      await firstValueFrom(startAccount(svc, SESSION));
      await firstValueFrom(startAccount(svc, SESSION_B));
      svc.holdServerLogout('@me:hs');

      loggedOutHandler(b)({ data: { soft_logout: false } });

      expect(storage.remove).toHaveBeenCalledWith('@you:other');
    });
  });

  describe('accountStatus', () => {
    it('reports an account whose token the server still accepts', async () => {
      const client = { ...fakeClient(), whoami: vi.fn().mockResolvedValue({}) };
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));

      await expect(firstValueFrom(svc.accountStatus('@me:hs'))).resolves.toBe(
        'active',
      );
    });

    it.each(['M_UNKNOWN_TOKEN', 'M_USER_DEACTIVATED'])(
      'reports the account gone on %s',
      async (errcode) => {
        const client = {
          ...fakeClient(),
          whoami: vi.fn().mockRejectedValue(new MatrixError({ errcode }, 401)),
        };
        const { svc } = setup(client);
        await firstValueFrom(startAccount(svc, SESSION));

        await expect(firstValueFrom(svc.accountStatus('@me:hs'))).resolves.toBe(
          'gone',
        );
      },
    );

    it('reports an unreachable server', async () => {
      const client = {
        ...fakeClient(),
        whoami: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
      };
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));

      await expect(firstValueFrom(svc.accountStatus('@me:hs'))).resolves.toBe(
        'unreachable',
      );
    });

    it('asks the named account, not the active one', async () => {
      const a = { ...fakeClient(), whoami: vi.fn().mockResolvedValue({}) };
      const b = { ...fakeClient(), whoami: vi.fn().mockResolvedValue({}) };
      const { svc } = setup(a, b);
      await firstValueFrom(startAccount(svc, SESSION));
      await firstValueFrom(startAccount(svc, SESSION_B));
      svc.setActive('@you:other');

      await firstValueFrom(svc.accountStatus('@me:hs'));

      expect(a.whoami).toHaveBeenCalledOnce();
      expect(b.whoami).not.toHaveBeenCalled();
    });
  });

  it('maps sync state to connectivity (offline while erroring/reconnecting)', async () => {
    const client = fakeClient();
    const { svc } = setup(client);
    await firstValueFrom(startAccount(svc, SESSION));

    // Before any sync transition the app reads online (no startup offline flash).
    expect(svc.connectivity()).toBe('online');

    // Drive the Sync listener the service registered during the start.
    const onSync = client.on.mock.calls.find(
      (c: unknown[]) => c[0] === ClientEvent.Sync,
    )?.[1] as (state: SyncState) => void;

    onSync(SyncState.Error);
    await Promise.resolve();
    expect(svc.connectivity()).toBe('offline');
    onSync(SyncState.Reconnecting);
    await Promise.resolve();
    expect(svc.connectivity()).toBe('offline');
    onSync(SyncState.Syncing);
    await Promise.resolve();
    expect(svc.connectivity()).toBe('online');
  });

  it('logs in even when the sync-store startup fails (cache is best-effort)', async () => {
    vi.stubGlobal('indexedDB', {}); // present → an IndexedDBStore is built
    storeMock.startup.mockRejectedValue(new Error('IndexedDB corrupt'));
    const client = fakeClient();
    const { svc } = setup(client);

    await expect(
      firstValueFrom(startAccount(svc, SESSION)),
    ).resolves.toBeUndefined();
    expect(svc.isInitialized).toBe(true); // a broken cache must not block login
    expect(client.startClient).toHaveBeenCalledOnce();
  });

  it('closes the sync store on teardown (no leaked IndexedDB connection)', async () => {
    vi.stubGlobal('indexedDB', {});
    const client = fakeClient();
    const { svc } = setup(client);
    await firstValueFrom(startAccount(svc, SESSION));

    await firstValueFrom(svc.stop());
    await Promise.resolve(); // let the best-effort destroy() microtask run

    expect(storeMock.destroy).toHaveBeenCalled();
  });

  // --- multi-account registry -----------------------------------------------

  /** The account's registered ClientEvent.Sync listener. */
  const syncOf = (client: ReturnType<typeof fakeClient>) =>
    client.on.mock.calls.find(
      (c: unknown[]) => c[0] === ClientEvent.Sync,
    )?.[1] as (s: SyncState) => void;

  it('keeps existing accounts running and activates the new one', async () => {
    const a = fakeClient();
    const b = fakeClient();
    const { svc } = setup(a, b);

    await firstValueFrom(startAccount(svc, SESSION));
    await firstValueFrom(startAccount(svc, SESSION_B));

    expect(a.stopClient).not.toHaveBeenCalled(); // first account kept running
    expect(svc.instance).toBe(b); // new account active
    expect(svc.activeUserId()).toBe('@you:other');
    expect([...svc.accountIds()].sort()).toEqual(['@me:hs', '@you:other']);
    expect(svc.all().length).toBe(2);
  });

  it('measures projection listeners and retained payload per live Account', async () => {
    const a = fakeClient();
    const b = fakeClient();
    const { svc, projections } = setup(a, b);

    await firstValueFrom(startAccount(svc, SESSION));
    await firstValueFrom(startAccount(svc, SESSION_B));
    expect(projections.diagnostics()).toMatchObject({
      activeProjections: 2,
      listenerCount:
        2 * MATRIX_SYNC_PROJECTION_BASELINE.listenerCountPerLiveAccount,
      retainedBytes: 0,
    });

    const publishSync = syncOf(a);
    publishSync(SyncState.Reconnecting);
    await Promise.resolve();
    publishSync(SyncState.Prepared);
    expect(projections.diagnostics().retainedBytes).toBe(
      MATRIX_SYNC_PROJECTION_BASELINE.maxRetainedBytesPerLiveAccount,
    );
    await Promise.resolve();

    for (const state of Object.values(SyncState)) {
      publishSync(state);
      await Promise.resolve();
      expect(projections.diagnostics().retainedBytes).toBeLessThanOrEqual(
        MATRIX_SYNC_PROJECTION_BASELINE.maxRetainedBytesPerLiveAccount,
      );
    }

    await firstValueFrom(svc.stop());
    expect(projections.diagnostics()).toMatchObject({
      activeProjections: 0,
      listenerCount: 0,
      retainedBytes: 0,
    });
  });

  describe('first server sync', () => {
    type SyncListener = (
      state: SyncState,
      previous: SyncState | null,
      data?: { readonly fromCache?: boolean },
    ) => void;
    const syncWithDataOf = (client: ReturnType<typeof fakeClient>) =>
      syncOf(client) as unknown as SyncListener;

    it('names a SYNCING or a PREPARED that did not come from the cache', () => {
      expect(isServerSync(SyncState.Syncing)).toBe(true);
      expect(isServerSync(SyncState.Prepared)).toBe(true);
      expect(isServerSync(SyncState.Prepared, {})).toBe(true);
      expect(isServerSync(SyncState.Prepared, { fromCache: true })).toBe(false);
      for (const state of [
        SyncState.Reconnecting,
        SyncState.Error,
        SyncState.Stopped,
        SyncState.Catchup,
      ]) {
        expect(isServerSync(state)).toBe(false);
      }
    });

    it('does not report a server sync for a PREPARED replayed from the cache', async () => {
      const client = fakeClient();
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));
      expect(svc.serverSynced('@me:hs')).toBe(false);

      syncWithDataOf(client)(SyncState.Prepared, null, { fromCache: true });
      await Promise.resolve();

      expect(svc.syncState()).toBe(SyncState.Prepared);
      expect(svc.serverSynced('@me:hs')).toBe(false);
    });

    it('waits for the sliding sync room list to be covered before it latches', async () => {
      const client = fakeClient();
      client.getVersions.mockResolvedValue({
        versions: [],
        unstable_features: { [SLIDING_SYNC_FEATURE]: true },
      } as never);
      const { svc } = setup(client);
      TestBed.inject(FeatureFlagsService).setSlidingSync(true);
      await firstValueFrom(startAccount(svc, SESSION));
      const sliding = svc.slidingSyncFor('@me:hs')!;
      vi.spyOn(sliding, 'getListData').mockReturnValue({ joinedCount: 30 });
      const sync = syncWithDataOf(client);
      const respond = (): void => {
        sliding.emit(
          SlidingSyncEvent.Lifecycle,
          SlidingSyncState.Complete,
          null,
        );
        sync(SyncState.Syncing, SyncState.Prepared, {});
      };

      respond(); // rooms 0-19 of 30
      await Promise.resolve();
      expect(svc.serverSynced('@me:hs')).toBe(false);

      respond(); // [0, 29] was requested; this response covers it
      await Promise.resolve();
      expect(svc.serverSynced('@me:hs')).toBe(true);
    });

    it.each([
      ['a PREPARED from the homeserver', SyncState.Prepared],
      ['a SYNCING', SyncState.Syncing],
    ])('latches the first server sync: %s', async (_name, state) => {
      const client = fakeClient();
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));
      const sync = syncWithDataOf(client);

      sync(SyncState.Prepared, null, { fromCache: true });
      sync(state, SyncState.Prepared, {});
      await Promise.resolve();

      expect(svc.serverSynced('@me:hs')).toBe(true);
    });

    it('is catching up from the cache replay until the first server sync', async () => {
      const client = fakeClient();
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));
      const sync = syncWithDataOf(client);
      expect(svc.catchingUp()).toBe(false);

      sync(SyncState.Prepared, null, { fromCache: true });
      await Promise.resolve();
      expect(svc.catchingUp()).toBe(true);
      expect(svc.roomsCurrent('@me:hs')).toBe(false);

      sync(SyncState.Reconnecting, SyncState.Prepared, {});
      await Promise.resolve();
      expect(svc.catchingUp()).toBe(true);

      sync(SyncState.Syncing, SyncState.Reconnecting, {});
      await Promise.resolve();
      expect(svc.catchingUp()).toBe(false);
      expect(svc.roomsCurrent('@me:hs')).toBe(true);
      expect(svc.roomsCurrent('@you:other')).toBe(false);
    });

    it('is not catching up after a first sync without a cache', async () => {
      const client = fakeClient();
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));

      syncWithDataOf(client)(SyncState.Prepared, null, {});
      await Promise.resolve();

      expect(svc.catchingUp()).toBe(false);
    });

    it('is catching up after a return from the background, until the next sync', async () => {
      const client = fakeClient();
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));
      const sync = syncWithDataOf(client);
      sync(SyncState.Syncing, SyncState.Prepared, {});
      await Promise.resolve();

      svc.resumeSync();
      expect(svc.catchingUp()).toBe(false);

      svc.suspendSync();
      svc.resumeSync();
      expect(svc.catchingUp()).toBe(true);

      sync(SyncState.Syncing, SyncState.Catchup, {});
      await Promise.resolve();
      expect(svc.catchingUp()).toBe(false);
    });

    it('keeps it through RECONNECTING, ERROR and STOPPED', async () => {
      const client = fakeClient();
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));
      const sync = syncWithDataOf(client);
      sync(SyncState.Prepared, null, {});
      await Promise.resolve();

      for (const state of [
        SyncState.Reconnecting,
        SyncState.Error,
        SyncState.Catchup,
        SyncState.Stopped,
      ]) {
        sync(state, null, {});
        await Promise.resolve();
        expect(svc.serverSynced('@me:hs')).toBe(true);
      }
    });

    it('a same-account replacement client starts unsynced; a removed account reports false', async () => {
      const a1 = fakeClient();
      const a2 = fakeClient();
      const b = fakeClient();
      const { svc, storage } = setup(a1, b, a2);
      vi.mocked(storage.remove).mockReturnValue(of(undefined));
      await firstValueFrom(startAccount(svc, SESSION));
      await firstValueFrom(startAccount(svc, SESSION_B));
      syncWithDataOf(a1)(SyncState.Syncing, null, {});
      syncWithDataOf(b)(SyncState.Syncing, null, {});
      await Promise.resolve();
      const synced = TestBed.runInInjectionContext(() =>
        computed(() => svc.serverSynced('@me:hs')),
      );
      expect(synced()).toBe(true);

      await firstValueFrom(startAccount(svc, SESSION));
      expect(synced()).toBe(false);
      syncWithDataOf(a2)(SyncState.Prepared, null, {});
      await Promise.resolve();
      expect(synced()).toBe(true);

      await firstValueFrom(svc.remove('@you:other'));
      expect(svc.serverSynced('@you:other')).toBe(false);
      expect(svc.serverSynced('@nobody:hs')).toBe(false);
    });

    it('reports rooms prepared once the cache replays, before any server sync', async () => {
      const client = fakeClient();
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));
      const prepared = TestBed.runInInjectionContext(() =>
        computed(() => svc.roomsPrepared('@me:hs')),
      );
      expect(prepared()).toBe(false);

      syncWithDataOf(client)(SyncState.Prepared, null, { fromCache: true });
      await Promise.resolve();
      expect(prepared()).toBe(true);
      expect(svc.serverSynced('@me:hs')).toBe(false);

      syncWithDataOf(client)(SyncState.Error, SyncState.Prepared, {});
      await Promise.resolve();
      expect(prepared()).toBe(true);
      expect(svc.roomsPrepared('@nobody:hs')).toBe(false);
    });

    it('reports rooms prepared after a first server sync without a cache', async () => {
      const client = fakeClient();
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));

      syncWithDataOf(client)(SyncState.Error, null, {});
      await Promise.resolve();
      expect(svc.roomsPrepared('@me:hs')).toBe(false);

      syncWithDataOf(client)(SyncState.Prepared, SyncState.Error, {});
      await Promise.resolve();
      expect(svc.roomsPrepared('@me:hs')).toBe(true);
    });

    it('still uses one listener and the same retained bytes per live account', async () => {
      const client = fakeClient();
      const { svc, projections } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));

      syncWithDataOf(client)(SyncState.Prepared, null, {});
      await Promise.resolve();

      expect(svc.serverSynced('@me:hs')).toBe(true);
      expect(
        client.on.mock.calls.filter(([event]) => event === ClientEvent.Sync),
      ).toHaveLength(1);
      expect(projections.diagnostics()).toMatchObject({
        listenerCount:
          MATRIX_SYNC_PROJECTION_BASELINE.listenerCountPerLiveAccount,
        retainedBytes: SyncState.Prepared.length * 2,
      });
    });
  });

  it('setActive() switches which client instance returns (no-op if unknown)', async () => {
    const a = fakeClient();
    const b = fakeClient();
    const { svc } = setup(a, b);
    await firstValueFrom(startAccount(svc, SESSION));
    await firstValueFrom(startAccount(svc, SESSION_B)); // B active

    svc.setActive('@me:hs');
    expect(svc.instance).toBe(a);
    expect(svc.activeUserId()).toBe('@me:hs');

    svc.setActive('@nobody:hs'); // unknown → no change
    expect(svc.activeUserId()).toBe('@me:hs');
  });

  it('remove() signs one account out (wipes its stores); others survive', async () => {
    const a = fakeClient();
    const b = fakeClient();
    const { svc } = setup(a, b);
    await firstValueFrom(startAccount(svc, SESSION));
    await firstValueFrom(startAccount(svc, SESSION_B)); // B active

    await firstValueFrom(svc.remove('@you:other'));

    expect(b.stopClient).toHaveBeenCalled();
    expect(b.clearStores).toHaveBeenCalledOnce(); // its stores wiped
    expect(a.clearStores).not.toHaveBeenCalled(); // the other account untouched
    expect(svc.instance).toBe(a); // active repointed to the survivor
    expect([...svc.accountIds()]).toEqual(['@me:hs']);
  });

  it('starting an already-signed-in account replaces its client (no leak)', async () => {
    const a1 = fakeClient();
    const a2 = fakeClient();
    const { svc } = setup(a1, a2);
    await firstValueFrom(startAccount(svc, SESSION)); // A via a1
    await firstValueFrom(startAccount(svc, SESSION)); // re-add the same account via a2

    expect(a1.stopClient).toHaveBeenCalled(); // old client torn down, not orphaned
    expect(a1.off).toHaveBeenCalled(); // its Sync listener detached
    expect(svc.instance).toBe(a2);
    expect([...svc.accountIds()]).toEqual(['@me:hs']); // still a single account
    expect(svc.all().length).toBe(1);
  });

  it('re-adds an account after signing it out (awaits its store wipe)', async () => {
    const a1 = fakeClient();
    const a2 = fakeClient();
    const { svc } = setup(a1, a2);
    await firstValueFrom(startAccount(svc, SESSION));
    await firstValueFrom(svc.remove(SESSION.userId)); // sign out (background store wipe)
    await firstValueFrom(startAccount(svc, SESSION)); // sign back in

    expect(a1.clearStores).toHaveBeenCalled(); // its stores were wiped
    expect(svc.instance).toBe(a2);
    expect(svc.isInitialized).toBe(true);
  });

  it('clientFor() returns the account client, or null', async () => {
    const a = fakeClient();
    const { svc } = setup(a);
    await firstValueFrom(startAccount(svc, SESSION));

    expect(svc.clientFor('@me:hs')).toBe(a);
    expect(svc.clientFor('@nobody:hs')).toBeNull();
  });

  describe('persisted Account startup outcomes', () => {
    it('serializes the SDK crypto migration critical section across Accounts', async () => {
      const firstClient = fakeClient();
      const secondClient = fakeClient();
      let finishFirst!: () => void;
      firstClient.initRustCrypto.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishFirst = resolve;
          }),
      );
      const { svc } = setup(firstClient, secondClient);

      const first = firstValueFrom(svc.restorePersisted(SESSION, 'activate'));
      await vi.waitFor(() =>
        expect(firstClient.initRustCrypto).toHaveBeenCalledOnce(),
      );
      const second = firstValueFrom(
        svc.restorePersisted(SESSION_B, 'background'),
      );

      await Promise.resolve();
      expect(secondClient.initRustCrypto).not.toHaveBeenCalled();
      finishFirst();
      await vi.waitFor(() =>
        expect(secondClient.initRustCrypto).toHaveBeenCalledOnce(),
      );
      await expect(Promise.all([first, second])).resolves.toEqual([
        { kind: 'ready' },
        { kind: 'ready' },
      ]);
    });

    it('continues the crypto initialization queue after an Account fails', async () => {
      const firstClient = fakeClient();
      const secondClient = fakeClient();
      let failFirst!: (error: Error) => void;
      firstClient.initRustCrypto.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            failFirst = reject;
          }),
      );
      const { svc } = setup(firstClient, secondClient);

      const first = firstValueFrom(svc.restorePersisted(SESSION, 'activate'));
      await vi.waitFor(() =>
        expect(firstClient.initRustCrypto).toHaveBeenCalledOnce(),
      );
      const second = firstValueFrom(
        svc.restorePersisted(SESSION_B, 'background'),
      );

      expect(secondClient.initRustCrypto).not.toHaveBeenCalled();
      failFirst(new Error('first Account failed'));

      await expect(first).resolves.toEqual({
        kind: 'failed',
        failure: 'crypto-failure',
      });
      await vi.waitFor(() =>
        expect(secondClient.initRustCrypto).toHaveBeenCalledOnce(),
      );
      await expect(second).resolves.toEqual({ kind: 'ready' });
    });

    it('activates a restored Account only after startup commits', async () => {
      const client = fakeClient();
      const { svc } = setup(client);

      const outcome = await firstValueFrom(
        svc.restorePersisted(SESSION, 'activate'),
      );

      expect(outcome).toEqual({ kind: 'ready' });
      expect(svc.activeUserId()).toBe('@me:hs');
    });

    it('classifies crypto bootstrap failures without exposing their details', async () => {
      const client = fakeClient();
      client.initRustCrypto.mockRejectedValue(
        new Error('secret-bearing crypto detail'),
      );
      const { svc } = setup(client);

      const outcome = await firstValueFrom(
        svc.restorePersisted(SESSION, 'activate'),
      );

      expect(outcome).toEqual({
        kind: 'failed',
        failure: 'crypto-failure',
      });
      expect(JSON.stringify(outcome)).not.toContain('secret-bearing');
      expect(svc.activeUserId()).toBeNull();
    });

    it.each([
      [
        { errcode: 'M_UNKNOWN_TOKEN', httpStatus: 401 },
        'reauthentication-required',
      ],
      [new ConnectionError('offline'), 'transient-network'],
      [
        Object.assign(new Error('refresh failed'), {
          name: 'TokenRefreshError',
        }),
        'transient-network',
      ],
      [{ httpStatus: 503 }, 'transient-network'],
      [{ name: 'TimeoutError' }, 'transient-network'],
    ] as const)(
      'classifies an expected start failure',
      async (error, failure) => {
        const client = fakeClient();
        client.startClient.mockRejectedValue(error);
        const { svc } = setup(client);

        await expect(
          firstValueFrom(svc.restorePersisted(SESSION, 'activate')),
        ).resolves.toEqual({ kind: 'failed', failure });
        expect(svc.activeUserId()).toBeNull();
        expect(svc.softLoggedOut().includes(SESSION.userId)).toBe(
          failure === 'reauthentication-required',
        );
      },
    );

    it('keeps unexpected adapter failures on the Observable error channel', async () => {
      const client = fakeClient();
      client.startClient.mockRejectedValue(new Error('adapter defect'));
      const { svc } = setup(client);

      await expect(
        firstValueFrom(svc.restorePersisted(SESSION, 'activate')),
      ).rejects.toThrow('adapter defect');
    });
  });

  it('syncState/connectivity follow the active account across a switch', async () => {
    const a = fakeClient();
    const b = fakeClient();
    const { svc } = setup(a, b);
    await firstValueFrom(startAccount(svc, SESSION));
    await firstValueFrom(startAccount(svc, SESSION_B)); // B active

    syncOf(a)(SyncState.Syncing);
    syncOf(b)(SyncState.Error);
    await Promise.resolve();
    expect(svc.connectivity()).toBe('offline'); // active B is erroring

    svc.setActive('@me:hs');
    expect(svc.connectivity()).toBe('online'); // active A is syncing
  });

  // --- per-account crypto isolation -----------------------------------------

  it('wires each account its own 4S holder and follows the active account', async () => {
    const a = fakeClient();
    const b = fakeClient();
    const { svc } = setup(a, b);

    expect(svc.activeHolder()).toBeNull(); // nothing signed in yet

    await firstValueFrom(startAccount(svc, SESSION)); // A
    await firstValueFrom(startAccount(svc, SESSION_B)); // B, now active

    // Each client got its OWN cryptoCallbacks, so a background account's key op
    // cannot read or overwrite another account's key.
    const callA = vi.mocked(createClient).mock.calls[0][0];
    const callB = vi.mocked(createClient).mock.calls[1][0];
    expect(callA.cryptoCallbacks?.getSecretStorageKey).not.toBe(
      callB.cryptoCallbacks?.getSecretStorageKey,
    );

    // activeHolder() follows the active account: B's holder while B is active...
    const holderB = svc.activeHolder();
    expect(holderB).not.toBeNull();
    expect(holderB!.getSecretStorageKey).toBe(
      callB.cryptoCallbacks?.getSecretStorageKey,
    );

    // ...and A's DISTINCT holder after switching back to A.
    svc.setActive('@me:hs');
    const holderA = svc.activeHolder();
    expect(holderA!.getSecretStorageKey).toBe(
      callA.cryptoCallbacks?.getSecretStorageKey,
    );
    expect(holderA).not.toBe(holderB);
  });

  it('serializes a same-account re-add behind its still-pending store wipe', async () => {
    const a1 = fakeClient();
    const a2 = fakeClient();
    const { svc } = setup(a1, a2);
    await firstValueFrom(startAccount(svc, SESSION));
    expect(createClient).toHaveBeenCalledOnce();

    // Its store wipe never settles yet, so remove()'s background delete stays pending.
    let resolveWipe!: () => void;
    a1.clearStores.mockReturnValue(
      new Promise<void>((resolve) => (resolveWipe = resolve)),
    );
    await firstValueFrom(svc.remove(SESSION.userId)); // sign out — wipe tracked, still pending

    // Re-add the same account: start() must await the pending wipe before opening a
    // second connection to the same per-account store.
    const readded = firstValueFrom(startAccount(svc, SESSION));
    await new Promise((resolve) => setTimeout(resolve, 0)); // drain microtasks
    expect(createClient).toHaveBeenCalledOnce(); // still 1 — blocked on the wipe

    resolveWipe();
    await readded;
    expect(createClient).toHaveBeenCalledTimes(2); // re-add proceeded after the wipe
    expect(svc.instance).toBe(a2);
    expect(svc.isInitialized).toBe(true);
  });

  it('re-binds syncState to the fresh signal when the active account is re-added', async () => {
    const a1 = fakeClient();
    const a2 = fakeClient();
    const { svc } = setup(a1, a2);
    await firstValueFrom(startAccount(svc, SESSION));

    syncOf(a1)(SyncState.Syncing);
    await Promise.resolve();
    expect(svc.syncState()).toBe('SYNCING');

    // Re-add the SAME active account: fresh client + fresh per-account syncState
    // signal, active id net-unchanged.
    await firstValueFrom(startAccount(svc, SESSION));
    expect(svc.syncState()).toBeNull(); // re-bound to a2's untransitioned signal

    syncOf(a2)(SyncState.Error); // only the NEW client's listener now feeds state
    await Promise.resolve();
    expect(svc.connectivity()).toBe('offline');
  });

  it('ignores a duplicate server logout for an already-removed account', async () => {
    const client = fakeClient();
    const { svc, storage } = setup(client);
    await firstValueFrom(startAccount(svc, SESSION));
    const onLoggedOut = loggedOutHandler(client);

    await firstValueFrom(svc.remove('@me:hs')); // detaches listener, wipes once, drops entry
    expect(client.clearStores).toHaveBeenCalledOnce();
    expect(svc.activeUserId()).toBeNull();

    // A late / duplicate server-side logout for the same, now-gone account.
    expect(() => onLoggedOut({ data: { soft_logout: false } })).not.toThrow();

    expect(client.clearStores).toHaveBeenCalledOnce(); // not wiped a second time
    expect(storage.remove).not.toHaveBeenCalled(); // registry untouched
    expect(storage.invalidateToken).not.toHaveBeenCalled();
    expect(svc.activeUserId()).toBeNull();
  });

  describe('roomKeysBackedUp', () => {
    /** A live client with this backup version (or failure) and these keys in its store. */
    async function startWithBackup(
      version: string | null | Error,
      counts = { total: 4, backedUp: 4 },
    ) {
      const client = fakeClient();
      const roomKeyCounts = vi.fn(() => Promise.resolve({ ...counts }));
      client.getCrypto.mockReturnValue({
        encryptEvent: vi.fn(),
        setDeviceIsolationMode: vi.fn(),
        getOlmMachineOrThrow: () => ({ roomKeyCounts }),
        getActiveSessionBackupVersion: vi.fn(() =>
          version instanceof Error
            ? Promise.reject(version)
            : Promise.resolve(version),
        ),
      });
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));
      return { svc, counts, roomKeyCounts };
    }

    it('is true when key backup is active and nothing waits to upload', async () => {
      const { svc } = await startWithBackup('3');

      expect(await firstValueFrom(svc.roomKeysBackedUp('@me:hs'))).toBe(true);
    });

    it('is false when key backup is off', async () => {
      const { svc } = await startWithBackup(null);

      expect(await firstValueFrom(svc.roomKeysBackedUp('@me:hs'))).toBe(false);
    });

    it('is false from the moment a new key arrives until it has been uploaded', async () => {
      const { svc, counts } = await startWithBackup('3');
      expect(await firstValueFrom(svc.roomKeysBackedUp('@me:hs'))).toBe(true);

      counts.total += 1;
      expect(await firstValueFrom(svc.roomKeysBackedUp('@me:hs'))).toBe(false);

      counts.backedUp += 1;
      expect(await firstValueFrom(svc.roomKeysBackedUp('@me:hs'))).toBe(true);
    });

    it('is null when a very large store takes too long to count', async () => {
      const { svc, roomKeyCounts } = await startWithBackup('3');
      roomKeyCounts.mockReturnValue(new Promise(() => undefined));
      vi.useFakeTimers();
      try {
        const backedUp = firstValueFrom(svc.roomKeysBackedUp('@me:hs'));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await backedUp).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('is null when the account is not live or its crypto cannot answer', async () => {
      const { svc } = await startWithBackup(new Error('store closed'));

      expect(await firstValueFrom(svc.roomKeysBackedUp('@me:hs'))).toBeNull();
      expect(
        await firstValueFrom(svc.roomKeysBackedUp('@nobody:hs')),
      ).toBeNull();
    });
  });

  describe('wiping an account by database name', () => {
    // An account with nothing to stop (soft-logged-out, or a failed background warm-up) still
    // has a crypto store: removing the account deletes the registry record that carries its
    // cryptoPrefix moments later, and then nothing can name the store.

    /** A minimal IDBFactory that records deletes and reports each as a success. */
    function fakeIndexedDb(deleted: string[]) {
      return {
        deleteDatabase(name: string) {
          deleted.push(name);
          const request: { onsuccess: (() => void) | null } = {
            onsuccess: null,
          };
          setTimeout(() => request.onsuccess?.(), 0);
          return request as unknown as IDBOpenDBRequest;
        },
      };
    }

    it('deletes its databases by name, from the registry record', async () => {
      const deleted: string[] = [];
      vi.stubGlobal('indexedDB', fakeIndexedDb(deleted));
      const { svc, storage } = setup();
      vi.mocked(storage.record).mockReturnValue(
        of({
          userId: '@ghost:hs',
          baseUrl: 'https://hs.example',
          deviceId: 'DEV',
          cryptoPrefix: 'trinity-crypto:@ghost:hs',
        }),
      );

      await firstValueFrom(svc.remove('@ghost:hs')); // never started a client
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect([...deleted].sort()).toEqual([
        'matrix-js-sdk:trinity-sync:@ghost:hs',
        'trinity-crypto:@ghost:hs::matrix-sdk-crypto',
        'trinity-crypto:@ghost:hs::matrix-sdk-crypto-meta',
        slidingSyncSnapshotDbName('@ghost:hs'),
      ]);
    });

    it('deletes the sync cache of a live account whose store no longer reaches it', async () => {
      // A store whose worker died continues in memory, so clearStores() deletes nothing on disk.
      const deleted: string[] = [];
      vi.stubGlobal('indexedDB', fakeIndexedDb(deleted));
      const client = fakeClient();
      const { svc } = setup(client);
      await firstValueFrom(startAccount(svc, SESSION));

      await firstValueFrom(svc.remove(SESSION.userId));

      expect(client.clearStores).toHaveBeenCalledOnce();
      expect(deleted).toContain('matrix-js-sdk:trinity-sync:@me:hs');
    });

    it('leaves the SDK-default crypto pair alone when no record names it', async () => {
      // Without a record the prefix is unknown, and the default pair may belong to a
      // migrated legacy account — the cold-start orphan sweep owns that case.
      const deleted: string[] = [];
      vi.stubGlobal('indexedDB', fakeIndexedDb(deleted));
      const { svc } = setup(); // record() defaults to null

      await firstValueFrom(svc.remove('@ghost:hs'));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(deleted).toEqual([
        'matrix-js-sdk:trinity-sync:@ghost:hs',
        slidingSyncSnapshotDbName('@ghost:hs'),
      ]);
    });
  });

  describe('a start whose caller does not survive it', () => {
    // H1. The callers are route guards, and the Router unsubscribes a guard whose
    // navigation is superseded — mid-chain, i.e. somewhere inside open-IndexedDB → WASM →
    // initRustCrypto → startClient. What must never follow is a SECOND client for the same
    // account: two initRustCrypto calls open one device's crypto store twice.

    /** A client whose crypto bootstrap hangs until the returned resolver is called. */
    function clientWithPendingCrypto() {
      const client = fakeClient();
      let release!: () => void;
      client.initRustCrypto.mockReturnValue(
        new Promise<void>((resolve) => {
          release = () => resolve();
        }),
      );
      return { client, release: () => release() };
    }

    /** Let the (now unblocked) chain run to its end. */
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('rolls the client back when it is unsubscribed mid-initRustCrypto', async () => {
      const { client, release } = clientWithPendingCrypto();
      const { svc } = setup(client);

      startAccount(svc, SESSION).subscribe().unsubscribe(); // navigation superseded
      release();
      await settle();

      // It runs to completion (a promise cannot be cancelled), then undoes itself —
      // rather than syncing on unreachable with its crypto store open.
      expect(client.stopClient).toHaveBeenCalled();
      expect(client.off).toHaveBeenCalledWith(
        ClientEvent.Sync,
        expect.any(Function),
      );
      expect(clearHolder).toHaveBeenCalled();
      expect(svc.isInitialized).toBe(false);
      expect([...svc.accountIds()]).toEqual([]);
    });

    it('joins an in-flight start instead of building a second client', async () => {
      // The reachable shape: a deep link completes login for the SAME account while the
      // initial guard is still inside initRustCrypto.
      const { client, release } = clientWithPendingCrypto();
      const { svc } = setup(client);

      const guard = firstValueFrom(startAccount(svc, SESSION));
      const deepLink = firstValueFrom(startAccount(svc, SESSION));
      release();
      await Promise.all([guard, deepLink]);

      expect(createClient).toHaveBeenCalledOnce();
      expect(client.initRustCrypto).toHaveBeenCalledOnce();
      expect([...svc.accountIds()]).toEqual(['@me:hs']);
      expect(svc.instance).toBe(client);
      expect(client.stopClient).not.toHaveBeenCalled(); // both callers wanted it
    });

    it.each([
      ['another device', { deviceId: 'DEV2', accessToken: 'tok-2' }],
      ['a renewed session', { accessToken: 'tok-2' }],
    ])(
      'starts %s of an account whose start is in flight',
      async (_case, next) => {
        const { client: abandoned, release } = clientWithPendingCrypto();
        const wanted = fakeClient();
        const { svc } = setup(abandoned, wanted);
        vi.mocked(createClient).mockClear();

        startAccount(svc, SESSION).subscribe().unsubscribe();
        const second = firstValueFrom(
          startAccount(svc, { ...SESSION, ...next }),
        );
        release();
        await second;

        expect(svc.instance).toBe(wanted);
        expect(createClient).toHaveBeenLastCalledWith(
          expect.objectContaining(next),
        );
        expect(abandoned.stopClient).toHaveBeenCalled();
        expect(wanted.stopClient).not.toHaveBeenCalled();
      },
    );

    it('does not replay a FAILED start to the next caller', async () => {
      // The in-flight entry is dropped the moment the chain settles, so the login after a
      // failure gets a real attempt rather than the cached rejection.
      const failing = fakeClient();
      failing.startClient.mockRejectedValue(new Error('sync boom'));
      const working = fakeClient();
      const { svc } = setup(failing, working);

      await expect(firstValueFrom(startAccount(svc, SESSION))).rejects.toThrow(
        'sync boom',
      );
      expect(failing.stopClient).toHaveBeenCalled();

      await firstValueFrom(startAccount(svc, SESSION));

      expect(createClient).toHaveBeenCalledTimes(2);
      expect(svc.instance).toBe(working);
    });
  });

  describe('CORS origin publishing (desktop)', () => {
    // On desktop the renderer must publish the live homeserver origin set so main's CORS
    // shim can be scoped to it (electron/src/cors.ts). Published on every account-set
    // change; the whole set is REPLACED each time so a signed-out account is revoked.
    it('publishes the live homeserver origins whenever the account set changes', async () => {
      const setAllowedOrigins = vi.fn();
      (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
        desktopBridgeFixture({
          capabilities: {
            networkCors: { setAllowedOrigins, allowOrigin: vi.fn() },
          },
        });
      try {
        vi.mocked(createClient).mockReturnValueOnce(
          fakeClient('https://hs.example') as never,
        );
        const { svc, storage } = setup();
        vi.mocked(storage.setActive).mockReturnValue(of(undefined));

        await firstValueFrom(startAccount(svc, SESSION));
        expect(setAllowedOrigins).toHaveBeenLastCalledWith([
          'https://hs.example',
        ]);

        // A second account joins → the set now carries both origins.
        vi.mocked(createClient).mockReturnValueOnce(
          fakeClient('https://other.example') as never,
        );
        await firstValueFrom(startAccount(svc, SESSION_B));
        expect(setAllowedOrigins).toHaveBeenLastCalledWith([
          'https://hs.example',
          'https://other.example',
        ]);
      } finally {
        delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
      }
    });

    it('declares the homeserver origin BEFORE the client that calls it is built', async () => {
      // M4. startClient() issues /versions, the thread-support probe and the first /sync
      // before it resolves, so a set published only afterwards leaves all three to be
      // blocked against a homeserver whose proxy strips CORS headers — and a failed
      // getVersions() disables server-side threads for the whole session.
      const order: string[] = [];
      const allowOrigin = vi.fn(() => order.push('allowOrigin'));
      const setAllowedOrigins = vi.fn(() => order.push('setAllowedOrigins'));
      (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
        desktopBridgeFixture({
          capabilities: { networkCors: { setAllowedOrigins, allowOrigin } },
        });
      try {
        const client = fakeClient();
        client.startClient.mockImplementation(() => {
          order.push('startClient');
          return Promise.resolve();
        });
        vi.mocked(createClient).mockImplementation((() => {
          order.push('createClient');
          return client;
        }) as never);
        const { svc } = setup();

        await firstValueFrom(startAccount(svc, SESSION));

        expect(allowOrigin).toHaveBeenCalledWith('https://hs.example');
        expect(order).toEqual([
          'allowOrigin',
          'createClient',
          'startClient',
          // The post-registration publish still runs, so a removal keeps applying.
          'setAllowedOrigins',
        ]);
      } finally {
        delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
      }
    });

    it('keeps the origin of an account whose start is still in flight', async () => {
      // Starts run concurrently. One finishing must not replace the set with the started
      // accounts alone: the other's /versions and first /sync are still outstanding.
      const setAllowedOrigins = vi.fn();
      (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
        desktopBridgeFixture({
          capabilities: {
            networkCors: { setAllowedOrigins, allowOrigin: vi.fn() },
          },
        });
      try {
        const slow = fakeClient('https://other.example');
        let finishSlowStart = (): void => undefined;
        slow.startClient.mockReturnValue(
          new Promise<void>((resolve) => {
            finishSlowStart = resolve;
          }),
        );
        vi.mocked(createClient)
          .mockReturnValueOnce(slow as never)
          .mockReturnValueOnce(fakeClient('https://hs.example') as never);
        const { svc } = setup();

        const slowStart = firstValueFrom(startAccount(svc, SESSION_B));
        await firstValueFrom(startAccount(svc, SESSION));

        expect(setAllowedOrigins).toHaveBeenLastCalledWith(
          expect.arrayContaining([
            'https://hs.example',
            'https://other.example',
          ]),
        );

        finishSlowStart();
        await slowStart;
      } finally {
        delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
      }
    });
  });
});
