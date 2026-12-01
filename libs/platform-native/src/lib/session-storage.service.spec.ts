import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import {
  NEVER,
  type Observable,
  concatMap,
  firstValueFrom,
  map,
  of,
  throwError,
} from 'rxjs';
import { PushHandoffBridge } from '@trinity/capacitor-push';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AccountHomeserverMismatchError,
  SessionStorageService,
  type AccountRecord,
} from './session-storage.service';
import {
  SecureStorageService,
  SecureStorageUnavailableError,
} from './secure-storage.service';
import { CryptoStoreKeyService } from './crypto-store-key.service';
import { deleteNativeCryptoStore, nativeCryptoHost } from './native-crypto';
import { MatrixSession } from '@trinity/util/matrix';

vi.mock('./native-crypto', () => ({
  nativeCryptoHost: vi.fn(),
  deleteNativeCryptoStore: vi.fn(),
}));

// In-memory @capacitor/preferences (hoisted so the vi.mock factory can see it).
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

// Login-shaped sessions (no crypto prefix yet — storage assigns one).
const ALICE: MatrixSession = {
  baseUrl: 'https://hs',
  userId: '@alice:hs',
  deviceId: 'DEV1',
  accessToken: 'alice-token-xyz',
};
const BOB: MatrixSession = {
  baseUrl: 'https://other',
  userId: '@bob:other',
  deviceId: 'DEV2',
  accessToken: 'bob-token-abc',
};
// How each looks once stored: a per-account, per-device crypto store is assigned on
// first save (device id in the prefix so a new-device login never reopens an old store),
// and each save names its sign-in with a fresh lineage.
const ALICE_STORED: MatrixSession = {
  ...ALICE,
  cryptoPrefix: 'trinity-crypto:@alice:hs:DEV1',
  cryptoStoreKeyed: true,
  lineage: expect.any(String),
};
const BOB_STORED: MatrixSession = {
  ...BOB,
  cryptoPrefix: 'trinity-crypto:@bob:other:DEV2',
  cryptoStoreKeyed: true,
  lineage: expect.any(String),
};

// An OIDC-native ("next-gen auth") session: a refresh token + expiry + provider binding.
const OIDC_BINDING = {
  issuer: 'https://op.hs',
  clientId: 'client-abc',
  redirectUri: 'https://app/sso-callback',
  idTokenClaims: {
    iss: 'https://op.hs',
    sub: 'subject-123',
    aud: 'client-abc',
    exp: 2000000000,
    iat: 1000000000,
  },
};
const CAROL: MatrixSession = {
  baseUrl: 'https://hs',
  userId: '@carol:hs',
  deviceId: 'DEVC',
  accessToken: 'carol-access',
  refreshToken: 'carol-refresh',
  accessTokenExpiresAt: 1234567890,
  oidc: OIDC_BINDING,
};

/** Sign an account in as Account Runtime does: persist it, then make it the active one. */
function save(
  svc: SessionStorageService,
  session: MatrixSession,
): Observable<MatrixSession> {
  return svc
    .persistForEstablishment(session, 'upsert')
    .pipe(
      concatMap((stored) =>
        svc.setActiveForEstablishment(stored.userId).pipe(map(() => stored)),
      ),
    );
}

/**
 * Provide the real {@link SessionStorageService} with a mocked
 * {@link SecureStorageService}. ng-mocks' auto-spies are backed by an in-memory map
 * so the keychain stand-in round-trips like the real thing; `secure.store` exposes
 * that map for assertions.
 */
function setup(
  options: { nativeBridge?: boolean; nativeCrypto?: boolean } = {
    nativeBridge: true,
  },
) {
  const store = new Map<string, string>();
  const storeKeys = new Map<string, Uint8Array>();
  const nativeStoresDeleted: string[] = [];
  vi.mocked(nativeCryptoHost).mockResolvedValue(
    options.nativeCrypto
      ? ({} as Awaited<ReturnType<typeof nativeCryptoHost>>)
      : null,
  );
  vi.mocked(deleteNativeCryptoStore).mockImplementation(
    async ({ userId, deviceId }) => {
      // Like the real one: a no-op where crypto is not native.
      if (options.nativeCrypto)
        nativeStoresDeleted.push(`${userId}|${deviceId}`);
      return 'deleted';
    },
  );
  TestBed.configureTestingModule({
    providers: [
      SessionStorageService,
      MockProvider(SecureStorageService),
      MockProvider(CryptoStoreKeyService),
      ...(options.nativeBridge ? [MockProvider(PushHandoffBridge)] : []),
    ],
  });
  const secure = TestBed.inject(SecureStorageService);
  const keys = TestBed.inject(CryptoStoreKeyService);
  vi.mocked(keys.create).mockImplementation(async (userId) => {
    // Like the real service: an existing key is never replaced.
    if (storeKeys.has(userId)) throw new Error('already has a key');
    const key = crypto.getRandomValues(new Uint8Array(32));
    storeKeys.set(userId, key);
    return key;
  });
  vi.mocked(keys.read).mockImplementation(async (prefix) => {
    const key = storeKeys.get(prefix);
    return key ? { kind: 'present', key } : { kind: 'missing' };
  });
  vi.mocked(keys.remove).mockImplementation(async (userId) => {
    storeKeys.delete(userId);
  });
  vi.mocked(secure.get).mockImplementation(
    async (key) => store.get(key) ?? null,
  );
  vi.mocked(secure.read).mockImplementation(async (key) => {
    const value = store.get(key);
    return value === undefined
      ? { kind: 'absent' }
      : { kind: 'present', value };
  });
  vi.mocked(secure.set).mockImplementation(async (key, value) => {
    store.set(key, value);
  });
  vi.mocked(secure.remove).mockImplementation(async (key) => {
    store.delete(key);
  });
  const bridge = options.nativeBridge
    ? vi.mocked(TestBed.inject(PushHandoffBridge))
    : undefined;
  bridge?.removeTokens.mockReturnValue(of(undefined));
  bridge?.removeAllTokens.mockReturnValue(of(undefined));
  return {
    svc: TestBed.inject(SessionStorageService),
    bridge: bridge as NonNullable<typeof bridge>,
    removals: vi.mocked(secure.remove),
    nativeStoresDeleted,
    secure: { store },
    keys: {
      store: storeKeys,
      create: vi.mocked(keys.create),
      read: vi.mocked(keys.read),
      remove: vi.mocked(keys.remove),
    },
  };
}

describe('SessionStorageService', () => {
  beforeEach(() => prefs.clear());
  afterEach(() => vi.unstubAllGlobals());

  describe('a stored registry that is not a registry', () => {
    it.each([
      ['unparseable', '{'],
      ['an empty object', '{}'],
      ['an array', '[]'],
      ['accounts that are no list', '{"accounts":{}}'],
      ['a list of something else', '{"accounts":[1]}'],
      ['a record without its device', '{"accounts":[{"userId":"@a:hs"}]}'],
      ['JSON null', 'null'],
    ])('is corrupt local state for every reader: %s', async (_, value) => {
      const { svc } = setup();
      prefs.set('matrix.accounts', value);

      await expect(firstValueFrom(svc.list())).rejects.toThrow();
      await expect(firstValueFrom(svc.snapshot())).rejects.toThrow();
      await expect(firstValueFrom(svc.hasAccounts())).rejects.toThrow();
      await expect(firstValueFrom(svc.clearAll())).rejects.toThrow();
      expect(prefs.get('matrix.accounts')).toBe(value);
    });
  });

  describe('an erase that could not remove every secret', () => {
    it('leaves a registry that names its accounts for the next erase but restores none of them', async () => {
      const { svc, removals, secure } = setup();
      await firstValueFrom(save(svc, ALICE));
      const remove = removals.getMockImplementation()!;
      removals.mockRejectedValue(new Error('store file locked'));

      await expect(firstValueFrom(svc.clearAll())).rejects.toThrow(
        'store file locked',
      );

      expect(secure.store.has('matrix.accessToken:@alice:hs')).toBe(true);
      await expect(firstValueFrom(svc.snapshot())).rejects.toThrow();
      await expect(
        firstValueFrom(svc.persistForEstablishment(ALICE, 'upsert')),
      ).rejects.toThrow();
      await expect(firstValueFrom(svc.list())).resolves.toEqual([
        expect.objectContaining({ userId: '@alice:hs' }),
      ]);

      removals.mockImplementation(remove);
      await expect(firstValueFrom(svc.clearAll())).resolves.toEqual([
        expect.objectContaining({ userId: '@alice:hs' }),
      ]);
      expect(secure.store.size).toBe(0);
      await expect(firstValueFrom(svc.snapshot())).resolves.toEqual({
        activeAccountId: null,
        accounts: [],
      });
    });

    it('keeps the registry when a crypto store key could not be removed, since nothing else names it', async () => {
      const { svc, keys } = setup();
      await firstValueFrom(save(svc, ALICE));
      keys.remove.mockRejectedValue(new Error('store file locked'));

      await expect(firstValueFrom(svc.clearAll())).rejects.toThrow(
        'store file locked',
      );

      expect(prefs.has('matrix.accounts')).toBe(true);
    });
  });

  it('keeps the token out of Preferences (secure, per-account) and records the account', async () => {
    const { svc, secure } = setup();
    await firstValueFrom(save(svc, ALICE));

    // Token lives in secure storage under a per-account key, never in Preferences.
    expect(secure.store.get('matrix.accessToken:@alice:hs')).toBe(
      'alice-token-xyz',
    );
    const registry = prefs.get('matrix.accounts') ?? '';
    expect(registry).not.toContain('alice-token-xyz');
    expect(JSON.parse(registry)).toEqual({
      activeUserId: '@alice:hs',
      accounts: [
        {
          baseUrl: 'https://hs',
          userId: '@alice:hs',
          deviceId: 'DEV1',
          cryptoPrefix: 'trinity-crypto:@alice:hs:DEV1',
          cryptoStoreKeyed: true,
          lineage: expect.any(String),
        },
      ],
    });
  });

  describe('on a host with native crypto', () => {
    it('marks a new device native and creates no JavaScript store key', async () => {
      const { svc, keys } = setup({ nativeBridge: true, nativeCrypto: true });
      const stored = await firstValueFrom(save(svc, ALICE));
      expect(stored).toEqual({
        ...ALICE,
        cryptoPrefix: 'trinity-crypto:@alice:hs:DEV1',
        cryptoBackend: 'native',
        lineage: expect.any(String),
      });
      expect(stored.cryptoStoreKeyed).toBeUndefined();
      expect(keys.create).not.toHaveBeenCalled();
      expect(
        JSON.parse(prefs.get('matrix.accounts') ?? '').accounts[0],
      ).toMatchObject({ cryptoBackend: 'native' });
    });

    it('keeps the mark on a same-device sign-in and deletes the old native store on a device change', async () => {
      const { svc, nativeStoresDeleted } = setup({
        nativeBridge: true,
        nativeCrypto: true,
      });
      await firstValueFrom(save(svc, ALICE));
      const again = await firstValueFrom(save(svc, ALICE));
      expect(again.cryptoBackend).toBe('native');
      expect(nativeStoresDeleted).toEqual([]);
      const moved = await firstValueFrom(
        save(svc, { ...ALICE, deviceId: 'DEV9' }),
      );
      expect(moved).toMatchObject({
        deviceId: 'DEV9',
        cryptoBackend: 'native',
      });
      await vi.waitFor(() =>
        expect(nativeStoresDeleted).toEqual(['@alice:hs|DEV1']),
      );
    });

    it('keeps an existing WASM record unmarked on a same-device sign-in', async () => {
      const wasm = setup();
      await firstValueFrom(save(wasm.svc, ALICE));
      TestBed.resetTestingModule();
      const { svc, keys } = setup({ nativeBridge: true, nativeCrypto: true });
      const again = await firstValueFrom(save(svc, ALICE));
      expect(again.cryptoBackend).toBeUndefined();
      expect(again.cryptoStoreKeyed).toBe(true);
      expect(keys.create).not.toHaveBeenCalled();
    });
  });

  it('says whether any account is stored', async () => {
    const { svc } = setup();
    expect(await firstValueFrom(svc.hasAccounts())).toBe(false);

    await firstValueFrom(save(svc, ALICE));

    expect(await firstValueFrom(svc.hasAccounts())).toBe(true);

    await firstValueFrom(svc.remove(ALICE.userId));

    expect(JSON.parse(prefs.get('matrix.accounts') ?? '')).toMatchObject({
      accounts: [],
    });
    expect(await firstValueFrom(svc.hasAccounts())).toBe(false);
  });

  it('reports a malformed registry through the stream instead of throwing', async () => {
    const { svc } = setup();
    prefs.set('matrix.accounts', '{not json');

    const hasAccounts = svc.hasAccounts();

    await expect(firstValueFrom(hasAccounts)).rejects.toThrow();
  });

  it('round-trips save → load (active account)', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    expect(await firstValueFrom(svc.load())).toEqual(ALICE_STORED);
  });

  it('returns the stored session (with its resolved crypto prefix) from save', async () => {
    const { svc } = setup();
    // The caller starts the client with this, so it must carry the freshly-assigned
    // prefix — not the SDK default, which would collide with another account's store.
    expect(await firstValueFrom(save(svc, ALICE))).toEqual(ALICE_STORED);
  });

  it('persists an Account for establishment without changing the Active Account', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));

    const stored = await firstValueFrom(
      svc.persistForEstablishment(BOB, 'upsert'),
    );

    expect(stored).toEqual(BOB_STORED);
    expect(await firstValueFrom(svc.snapshot())).toMatchObject({
      activeAccountId: '@alice:hs',
      accounts: [
        expect.objectContaining({ userId: '@alice:hs' }),
        expect.objectContaining({ userId: '@bob:other' }),
      ],
    });
  });

  it('preserves the atomic new-Account guard during establishment persistence', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));

    await expect(
      firstValueFrom(svc.persistForEstablishment(ALICE, 'new')),
    ).rejects.toThrow(/already stored/i);
    expect(await firstValueFrom(svc.load())).toEqual(ALICE_STORED);
  });

  it('commits Active placement only for an Account present in the registry', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    await firstValueFrom(svc.persistForEstablishment(BOB, 'upsert'));

    await firstValueFrom(svc.setActiveForEstablishment('@bob:other'));

    expect(await firstValueFrom(svc.snapshot())).toMatchObject({
      activeAccountId: '@bob:other',
    });
    await firstValueFrom(
      svc.restoreActiveAfterFailedEstablishment('@alice:hs'),
    );
    expect(await firstValueFrom(svc.snapshot())).toMatchObject({
      activeAccountId: '@alice:hs',
    });
    await expect(
      firstValueFrom(svc.setActiveForEstablishment('@missing:hs')),
    ).rejects.toThrow(/not stored/i);
  });

  it('atomically rejects a new account that claims an existing MXID without mutation', async () => {
    const deleteDatabase = vi.fn();
    vi.stubGlobal('indexedDB', { deleteDatabase });
    const { svc, secure } = setup();
    await firstValueFrom(save(svc, ALICE));

    await expect(
      firstValueFrom(
        svc.persistForEstablishment(
          {
            ...ALICE,
            baseUrl: 'https://malicious.example',
            deviceId: 'ATTACKER',
            accessToken: 'attacker-token',
          },
          'new',
        ),
      ),
    ).rejects.toThrow(/already stored/i);

    expect(await firstValueFrom(svc.load('@alice:hs'))).toEqual(ALICE_STORED);
    expect(secure.store.get('matrix.accessToken:@alice:hs')).toBe(
      'alice-token-xyz',
    );
    expect(deleteDatabase).not.toHaveBeenCalled();
  });

  describe('a sign-in for an account saved under another server', () => {
    // A sign-in that returns the user id of an account already saved under a different
    // server leaves that account unchanged: its record, token, device and crypto store.
    const FROM_OTHER_SERVER: MatrixSession = {
      ...ALICE,
      baseUrl: 'https://other-server.example',
      accessToken: 'other-token',
    };

    it.each([
      ['the same device id', 'DEV1'],
      ['a different device id', 'OTHER1'],
    ])(
      'refuses a different base URL with %s and leaves the account untouched',
      async (_label, deviceId) => {
        const deleteDatabase = vi.fn();
        vi.stubGlobal('indexedDB', { deleteDatabase });
        const { svc, secure } = setup();
        await firstValueFrom(save(svc, ALICE));
        await firstValueFrom(save(svc, BOB));
        const registryBefore = prefs.get('matrix.accounts');

        for (const attempt of [
          save(svc, { ...FROM_OTHER_SERVER, deviceId }),
          svc.persistForEstablishment(
            { ...FROM_OTHER_SERVER, deviceId },
            'upsert',
          ),
        ]) {
          await expect(firstValueFrom(attempt)).rejects.toThrow(
            AccountHomeserverMismatchError,
          );
        }

        expect(prefs.get('matrix.accounts')).toBe(registryBefore);
        expect(await firstValueFrom(svc.load('@alice:hs'))).toEqual(
          ALICE_STORED,
        );
        expect(secure.store.get('matrix.accessToken:@alice:hs')).toBe(
          'alice-token-xyz',
        );
        expect(deleteDatabase).not.toHaveBeenCalled();
      },
    );

    it('names the stored account and the server it is signed in through', async () => {
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));

      const error = await firstValueFrom(save(svc, FROM_OTHER_SERVER)).catch(
        (e: unknown) => e,
      );

      expect(error).toBeInstanceOf(AccountHomeserverMismatchError);
      expect(error).toMatchObject({
        userId: '@alice:hs',
        storedBaseUrl: 'https://hs',
      });
    });

    it.each([
      ['a trailing slash', 'https://hs/'],
      ['a different scheme and host case', 'HTTPS://HS'],
      ['an explicit default port', 'https://hs:443'],
    ])('still accepts the same server with %s', async (_label, baseUrl) => {
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));

      await firstValueFrom(
        save(svc, { ...ALICE, baseUrl, accessToken: 'rotated' }),
      );

      // The saved base URL is kept as it was written, not replaced by the new spelling.
      expect(await firstValueFrom(svc.load('@alice:hs'))).toMatchObject({
        accessToken: 'rotated',
        baseUrl: 'https://hs',
        cryptoPrefix: 'trinity-crypto:@alice:hs:DEV1',
      });
      expect(await firstValueFrom(svc.list())).toHaveLength(1);
    });

    it('keeps the saved base URL when the same server signs in on a new device', async () => {
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));

      await firstValueFrom(
        save(svc, { ...ALICE, baseUrl: 'https://hs/', deviceId: 'DEV2' }),
      );

      expect(await firstValueFrom(svc.load('@alice:hs'))).toMatchObject({
        baseUrl: 'https://hs',
        deviceId: 'DEV2',
      });
    });

    it('treats the long and short spellings of an IPv6 host as one server', async () => {
      const { svc } = setup();
      await firstValueFrom(
        save(svc, { ...ALICE, baseUrl: 'https://[::1]:8448' }),
      );

      await firstValueFrom(
        save(svc, {
          ...ALICE,
          baseUrl: 'https://[0:0:0:0:0:0:0:1]:8448',
          accessToken: 'rotated',
        }),
      );

      expect(await firstValueFrom(svc.load('@alice:hs'))).toMatchObject({
        accessToken: 'rotated',
        baseUrl: 'https://[::1]:8448',
      });
    });

    it('treats a saved host that only appears as user info as a different server', async () => {
      const { svc } = setup();
      await firstValueFrom(
        save(svc, { ...ALICE, baseUrl: 'https://hs.example' }),
      );

      await expect(
        firstValueFrom(
          save(svc, {
            ...ALICE,
            baseUrl: 'https://hs.example@other-host.example',
          }),
        ),
      ).rejects.toThrow(AccountHomeserverMismatchError);
    });

    it.each([
      ['another scheme', 'http://hs'],
      ['another port', 'https://hs:8448'],
      ['another path', 'https://hs/other'],
      ['another host', 'https://hs.other-server.example'],
    ])('treats %s as a different server', async (_label, baseUrl) => {
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));

      await expect(
        firstValueFrom(save(svc, { ...ALICE, baseUrl })),
      ).rejects.toThrow(AccountHomeserverMismatchError);
    });

    it('lets a stored path-based server keep re-authenticating through a trailing slash', async () => {
      const { svc } = setup();
      await firstValueFrom(
        save(svc, { ...ALICE, baseUrl: 'https://hs/matrix' }),
      );

      await firstValueFrom(
        save(svc, { ...ALICE, baseUrl: 'https://hs/matrix/' }),
      );

      expect(await firstValueFrom(svc.list())).toHaveLength(1);
    });

    it('does not block a fresh sign-in after the account was removed', async () => {
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(svc.remove('@alice:hs'));

      await firstValueFrom(save(svc, FROM_OTHER_SERVER));

      expect(await firstValueFrom(svc.load('@alice:hs'))).toMatchObject({
        baseUrl: 'https://other-server.example',
      });
    });
  });

  it('returns null when nothing is stored', async () => {
    const { svc } = setup();
    expect(await firstValueFrom(svc.load())).toBeNull();
  });

  it('assigns a fresh account a device-scoped crypto store', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    const [record] = await firstValueFrom(svc.list());
    // Device id in the prefix: a later fresh login (new device) gets a fresh store
    // instead of reopening this one and hitting the Rust account/device mismatch.
    expect(record.cryptoPrefix).toBe('trinity-crypto:@alice:hs:DEV1');
  });

  it('gives two accounts DISTINCT crypto stores (no cross-account key collision)', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    await firstValueFrom(save(svc, BOB));

    const prefixes = (await firstValueFrom(svc.list())).map(
      (a) => a.cryptoPrefix,
    );
    expect(prefixes).toEqual([
      'trinity-crypto:@alice:hs:DEV1',
      'trinity-crypto:@bob:other:DEV2',
    ]);
    // The invariant a future refactor is most likely to break: never a shared store.
    expect(new Set(prefixes).size).toBe(2);
  });

  it('record() returns a stored account by id without needing its token', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    // Drop the token (soft-logout) — record() must still resolve the account.
    await firstValueFrom(svc.invalidateToken('@alice:hs'));

    expect(await firstValueFrom(svc.record('@alice:hs'))).toMatchObject({
      userId: '@alice:hs',
      baseUrl: 'https://hs',
      deviceId: 'DEV1',
      cryptoPrefix: 'trinity-crypto:@alice:hs:DEV1',
    });
    expect(await firstValueFrom(svc.record('@nobody:hs'))).toBeNull();
  });

  // A locked iPhone refuses a read of its when-unlocked items: that is not a signed-out
  // account, so it must not come back as "no session" and ask for a sign-in.
  it('rejects a load whose token the keychain refuses to read right now', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    const secure = TestBed.inject(SecureStorageService);
    vi.mocked(secure.get).mockRejectedValue(
      new Error('errSecInteractionNotAllowed'),
    );

    await expect(firstValueFrom(svc.load('@alice:hs'))).rejects.toBeInstanceOf(
      SecureStorageUnavailableError,
    );
  });

  // The keyring-less desktop fallback reports any missing secret as unavailable, so a
  // password login, which keeps no refresh token, must still load on what `get` finds.
  it('loads an account whose missing refresh token only reads as unavailable', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    const secure = TestBed.inject(SecureStorageService);
    vi.mocked(secure.read).mockResolvedValue({ kind: 'unavailable' });

    expect(await firstValueFrom(svc.load('@alice:hs'))).toEqual(ALICE_STORED);
  });

  it('invalidateToken drops the token but keeps the record (re-auth on same store)', async () => {
    const { svc, secure } = setup();
    await firstValueFrom(save(svc, ALICE));

    await firstValueFrom(svc.invalidateToken('@alice:hs'));

    // Token gone → load() treats it as absent, so a restart skips the dead account…
    expect(secure.store.has('matrix.accessToken:@alice:hs')).toBe(false);
    expect(await firstValueFrom(svc.load('@alice:hs'))).toBeNull();
    // …but the record (with its crypto prefix) survives for re-authentication.
    const [record] = await firstValueFrom(svc.list());
    expect(record).toMatchObject({
      userId: '@alice:hs',
      cryptoPrefix: 'trinity-crypto:@alice:hs:DEV1',
    });
  });

  describe('OIDC token persistence', () => {
    it('stores the refresh token securely (never Preferences) and keeps expiry + oidc in the registry', async () => {
      const { svc, secure } = setup();
      await firstValueFrom(save(svc, CAROL));

      // The refresh token is a credential → secure storage, under its own per-account key.
      expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBe(
        'carol-refresh',
      );
      const registry = prefs.get('matrix.accounts') ?? '';
      expect(registry).not.toContain('carol-refresh');
      // The non-secret expiry + provider binding DO live in the registry record.
      const record = JSON.parse(registry).accounts[0];
      expect(record.refreshToken).toBeUndefined();
      expect(record.accessTokenExpiresAt).toBe(1234567890);
      expect(record.oidc).toEqual(OIDC_BINDING);
    });

    it('round-trips the refresh token, expiry and oidc binding on load', async () => {
      const { svc } = setup();
      await firstValueFrom(save(svc, CAROL));

      expect(await firstValueFrom(svc.load('@carol:hs'))).toMatchObject({
        accessToken: 'carol-access',
        refreshToken: 'carol-refresh',
        accessTokenExpiresAt: 1234567890,
        oidc: OIDC_BINDING,
      });
    });

    it('updateTokens rotates access + refresh tokens and refreshes the expiry', async () => {
      const { svc, secure } = setup();
      const { lineage } = await firstValueFrom(save(svc, CAROL));

      await firstValueFrom(
        svc.updateTokens(
          '@carol:hs',
          lineage,
          'new-access',
          'new-refresh',
          9999999999,
        ),
      );

      expect(secure.store.get('matrix.accessToken:@carol:hs')).toBe(
        'new-access',
      );
      expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBe(
        'new-refresh',
      );
      expect(await firstValueFrom(svc.load('@carol:hs'))).toMatchObject({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        accessTokenExpiresAt: 9999999999,
      });
    });

    it('updateTokens keeps the existing refresh token when the provider rotated none', async () => {
      const { svc, secure } = setup();
      const { lineage } = await firstValueFrom(save(svc, CAROL));

      await firstValueFrom(
        svc.updateTokens('@carol:hs', lineage, 'new-access', undefined, 8888),
      );

      expect(secure.store.get('matrix.accessToken:@carol:hs')).toBe(
        'new-access',
      );
      // Untouched — the OP didn't rotate it, so the stored one stays valid.
      expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBe(
        'carol-refresh',
      );
    });

    it('updateTokens keeps the existing refresh token when the provider sent an empty one', async () => {
      // Not a hypothetical shape: the SDK's `hasOptionalStringProperty` short-circuits on
      // falsiness, so a refresh response carrying `refresh_token: ''` validates and
      // reaches here. Writing it would destroy a still-valid credential — and the SDK
      // calls this BEFORE the refresher can substitute one, so nothing upstream can
      // save it, and no restart would recover.
      const { svc, secure } = setup();
      const { lineage } = await firstValueFrom(save(svc, CAROL));

      await firstValueFrom(
        svc.updateTokens('@carol:hs', lineage, 'new-access', '', 8888),
      );

      expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBe(
        'carol-refresh',
      );
    });

    it('updateOidcBinding records the provider endpoints for the same sign-in', async () => {
      const { svc } = setup();
      const { lineage } = await firstValueFrom(save(svc, CAROL));
      const pinned = {
        ...OIDC_BINDING,
        tokenEndpoint: 'https://op.example/token',
        revocationEndpoint: 'https://op.example/revoke',
      };

      await firstValueFrom(svc.updateOidcBinding('@carol:hs', lineage, pinned));

      const loaded = await firstValueFrom(svc.load('@carol:hs'));
      expect(loaded?.oidc).toEqual(pinned);
      expect(loaded?.lineage).toBe(lineage);
    });

    it('updateOidcBinding never replaces endpoints already pinned', async () => {
      const { svc } = setup();
      const pinned = {
        ...OIDC_BINDING,
        tokenEndpoint: 'https://op.example/token',
        revocationEndpoint: 'https://op.example/revoke',
      };
      const { lineage } = await firstValueFrom(
        save(svc, { ...CAROL, oidc: pinned }),
      );

      await firstValueFrom(
        svc.updateOidcBinding('@carol:hs', lineage, {
          ...OIDC_BINDING,
          tokenEndpoint: 'https://hs.example/token',
          revocationEndpoint: 'https://hs.example/revoke',
        }),
      );

      expect((await firstValueFrom(svc.load('@carol:hs')))?.oidc).toEqual(
        pinned,
      );
    });

    it('updateOidcBinding keeps a recorded issuer confirmation requirement', async () => {
      const { svc } = setup();
      const required = { ...OIDC_BINDING, requiresIssuerConfirmation: true };
      const { lineage } = await firstValueFrom(
        save(svc, { ...CAROL, oidc: required }),
      );

      await firstValueFrom(
        svc.updateOidcBinding('@carol:hs', lineage, {
          ...OIDC_BINDING,
          tokenEndpoint: 'https://hs.example/token',
          revocationEndpoint: 'https://hs.example/revoke',
        }),
      );

      expect((await firstValueFrom(svc.load('@carol:hs')))?.oidc).toEqual(
        required,
      );
    });

    it('updateOidcBinding writes nothing for another provider or client', async () => {
      const { svc } = setup();
      const { lineage } = await firstValueFrom(save(svc, CAROL));

      for (const other of [
        { issuer: 'https://other.example/' },
        { clientId: 'another-client' },
      ]) {
        await firstValueFrom(
          svc.updateOidcBinding('@carol:hs', lineage, {
            ...OIDC_BINDING,
            ...other,
            tokenEndpoint: 'https://hs.example/token',
            revocationEndpoint: 'https://hs.example/revoke',
          }),
        );
      }

      expect((await firstValueFrom(svc.load('@carol:hs')))?.oidc).toEqual(
        OIDC_BINDING,
      );
    });

    it("updateOidcBinding writes nothing over a newer sign-in's binding", async () => {
      const { svc } = setup();
      const { lineage } = await firstValueFrom(save(svc, CAROL));
      await firstValueFrom(save(svc, CAROL));

      await firstValueFrom(
        svc.updateOidcBinding('@carol:hs', lineage, {
          ...OIDC_BINDING,
          tokenEndpoint: 'https://op.example/token',
        }),
      );

      expect((await firstValueFrom(svc.load('@carol:hs')))?.oidc).toEqual(
        OIDC_BINDING,
      );
    });

    it('updateTokens is a no-op for an account no longer registered (signed out mid-refresh)', async () => {
      const { svc, secure } = setup();

      await firstValueFrom(
        svc.updateTokens('@ghost:hs', undefined, 'x', 'y', 1),
      );

      expect(secure.store.get('matrix.accessToken:@ghost:hs')).toBeUndefined();
      expect(secure.store.get('matrix.refreshToken:@ghost:hs')).toBeUndefined();
    });

    describe('the sign-in a refresh belongs to', () => {
      const REISSUED: MatrixSession = {
        ...CAROL,
        accessToken: 'reissued',
        refreshToken: 'reissued-refresh',
        accessTokenExpiresAt: 777,
      };

      async function expectReissuedKept(
        svc: SessionStorageService,
        store: Map<string, string>,
      ): Promise<void> {
        expect(store.get('matrix.accessToken:@carol:hs')).toBe('reissued');
        expect(store.get('matrix.refreshToken:@carol:hs')).toBe(
          'reissued-refresh',
        );
        expect(
          (await firstValueFrom(svc.record('@carol:hs')))?.accessTokenExpiresAt,
        ).toBe(777);
      }

      it('mints a new lineage on every save, and a refresh keeps it', async () => {
        const { svc } = setup();
        const first = await firstValueFrom(save(svc, CAROL));
        expect(first.lineage).toEqual(expect.any(String));

        await firstValueFrom(
          svc.updateTokens('@carol:hs', first.lineage, 'a2', 'r2', 2),
        );
        expect((await firstValueFrom(svc.load('@carol:hs')))?.lineage).toBe(
          first.lineage,
        );

        const again = await firstValueFrom(save(svc, REISSUED));
        expect(again.lineage).toEqual(expect.any(String));
        expect(again.lineage).not.toBe(first.lineage);
        expect((await firstValueFrom(svc.load('@carol:hs')))?.lineage).toBe(
          again.lineage,
        );
      });

      it("writes nothing over a newer sign-in's tokens", async () => {
        const { svc, secure } = setup();
        const { lineage } = await firstValueFrom(save(svc, CAROL));
        await firstValueFrom(save(svc, REISSUED));

        await firstValueFrom(
          svc.updateTokens('@carol:hs', lineage, 'late', 'late-refresh', 1),
        );

        await expectReissuedKept(svc, secure.store);
      });

      it('writes nothing when a new sign-in is saved while the refresh waits', async () => {
        const { svc, secure } = setup();
        const { lineage } = await firstValueFrom(save(svc, CAROL));

        // The save is queued first; the refresh's check runs in its own later turn.
        await Promise.all([
          firstValueFrom(save(svc, REISSUED)),
          firstValueFrom(
            svc.updateTokens('@carol:hs', lineage, 'late', 'late-refresh', 1),
          ),
        ]);

        await expectReissuedKept(svc, secure.store);
      });

      it('writes nothing from a session read before lineages over a newer sign-in', async () => {
        const { svc, secure } = setup();
        await firstValueFrom(save(svc, REISSUED));

        await firstValueFrom(
          svc.updateTokens('@carol:hs', undefined, 'late', 'late-refresh', 1),
        );

        await expectReissuedKept(svc, secure.store);
      });

      it.each([undefined, 'any-lineage'])(
        'still rotates a record saved before lineages existed (refresh from %s)',
        async (lineage) => {
          const { svc, secure } = setup();
          const { lineage: _minted, ...legacy } = await firstValueFrom(
            save(svc, CAROL),
          );
          const { accessToken: _a, refreshToken: _r, ...record } = legacy;
          prefs.set(
            'matrix.accounts',
            JSON.stringify({ activeUserId: '@carol:hs', accounts: [record] }),
          );

          await firstValueFrom(
            svc.updateTokens('@carol:hs', lineage, 'a2', 'r2', 2),
          );

          expect(secure.store.get('matrix.accessToken:@carol:hs')).toBe('a2');
          expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBe('r2');
          const stored = await firstValueFrom(svc.record('@carol:hs'));
          expect(stored?.accessTokenExpiresAt).toBe(2);
          expect(stored?.lineage).toBeUndefined();
        },
      );
    });

    it('clearAll returns the records it removed, and a refresh racing it cannot resurrect them', async () => {
      // The factory reset needs the records back: the registry is the only map from an
      // account to its secure-key and IndexedDB names, and Electron's keychain cannot be
      // enumerated at all. Returning them from inside the same `serialize()` turn as the
      // delete is what makes that read trustworthy — a separate list()-then-clear() could
      // report an account the clear then missed, or miss one it removed.
      //
      // The concurrent refresh here is a guard against that turn being split, not a new
      // claim: `updateTokensInternal` already bails when the record is gone (pinned by the
      // sibling no-op test), so this asserts the two mechanisms compose.
      const { svc, secure } = setup();
      await firstValueFrom(save(svc, ALICE));
      const { lineage } = await firstValueFrom(save(svc, CAROL));

      const [cleared] = await Promise.all([
        firstValueFrom(svc.clearAll()),
        firstValueFrom(
          svc.updateTokens('@carol:hs', lineage, 'late-access', 'late-r', 1),
        ),
      ]);

      expect(cleared.map((a) => a.userId).sort()).toEqual([
        '@alice:hs',
        '@carol:hs',
      ]);
      expect(cleared.find((a) => a.userId === '@carol:hs')?.cryptoPrefix).toBe(
        'trinity-crypto:@carol:hs:DEVC',
      );
      expect(prefs.get('matrix.accounts')).toBeUndefined();
      expect(secure.store.get('matrix.accessToken:@alice:hs')).toBeUndefined();
      expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBeUndefined();
      // The straggler wrote nothing: updateTokensInternal bails when the record is gone.
      expect(secure.store.get('matrix.accessToken:@carol:hs')).toBeUndefined();
    });

    it('a same-device re-login carries the rotated expiry + oidc (no silent staleness)', async () => {
      const { svc } = setup();
      await firstValueFrom(save(svc, CAROL));
      // Re-login on the same device with a fresh access-token window.
      await firstValueFrom(
        save(svc, {
          ...CAROL,
          accessToken: 'reissued',
          accessTokenExpiresAt: 5555555555,
        }),
      );

      const [record] = await firstValueFrom(svc.list());
      expect(record.cryptoPrefix).toBe('trinity-crypto:@carol:hs:DEVC'); // store reused
      // The record must carry the NEW expiry, not the stale 1234567890.
      expect(record.accessTokenExpiresAt).toBe(5555555555);
      expect(record.oidc).toEqual(OIDC_BINDING);
    });

    it('clears a stale refresh token + oidc when the account re-logs in without one', async () => {
      const { svc, secure } = setup();
      await firstValueFrom(save(svc, CAROL));
      expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBe(
        'carol-refresh',
      );

      // Same account + device, but a plain (non-OIDC) login: no refresh token / binding.
      await firstValueFrom(
        save(svc, {
          baseUrl: CAROL.baseUrl,
          userId: CAROL.userId,
          deviceId: CAROL.deviceId,
          accessToken: 'pw-token',
        }),
      );

      expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBeUndefined();
      const [record] = await firstValueFrom(svc.list());
      expect(record.oidc).toBeUndefined();
      expect(record.accessTokenExpiresAt).toBeUndefined();
    });

    it('updateTokens for one account leaves a co-resident account untouched (no cross-account bleed)', async () => {
      const { svc, secure } = setup();
      const DAVE: MatrixSession = {
        baseUrl: 'https://hs',
        userId: '@dave:hs',
        deviceId: 'DEVD',
        accessToken: 'dave-access',
        refreshToken: 'dave-refresh',
        accessTokenExpiresAt: 111,
        oidc: OIDC_BINDING,
      };
      const { lineage } = await firstValueFrom(save(svc, CAROL));
      await firstValueFrom(save(svc, DAVE)); // DAVE saved last → active

      // Refresh CAROL (the non-active account, as a background refresh would).
      await firstValueFrom(
        svc.updateTokens(
          '@carol:hs',
          lineage,
          'carol-new',
          'carol-new-refresh',
          222,
        ),
      );

      // CAROL rotated…
      expect(secure.store.get('matrix.accessToken:@carol:hs')).toBe(
        'carol-new',
      );
      expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBe(
        'carol-new-refresh',
      );
      // …DAVE's three values are byte-identical (the refresher must never write under
      // another account's key).
      expect(secure.store.get('matrix.accessToken:@dave:hs')).toBe(
        'dave-access',
      );
      expect(secure.store.get('matrix.refreshToken:@dave:hs')).toBe(
        'dave-refresh',
      );
      const dave = (await firstValueFrom(svc.list())).find(
        (a) => a.userId === '@dave:hs',
      );
      expect(dave?.accessTokenExpiresAt).toBe(111);
    });

    it('serializes a concurrent remove + token refresh so a signed-out account is not resurrected', async () => {
      const { svc, secure } = setup();
      const { lineage } = await firstValueFrom(save(svc, CAROL));

      // A sign-out and a background token refresh for the SAME account race. Subscriptions
      // are created in array order, so remove is queued before the refresh.
      await Promise.all([
        firstValueFrom(svc.remove('@carol:hs')),
        firstValueFrom(
          svc.updateTokens(
            '@carol:hs',
            lineage,
            'late-access',
            'late-refresh',
            999,
          ),
        ),
      ]);

      // The refresh runs AFTER the remove committed, finds no account, and no-ops — CAROL
      // stays gone rather than being resurrected with rotated tokens (the lost-update race).
      expect(await firstValueFrom(svc.load('@carol:hs'))).toBeNull();
      expect(secure.store.get('matrix.accessToken:@carol:hs')).toBeUndefined();
      expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBeUndefined();
      expect(await firstValueFrom(svc.list())).toEqual([]);
    });

    it('invalidateToken, remove and clear each wipe the refresh token', async () => {
      const { svc, secure } = setup();

      await firstValueFrom(save(svc, CAROL));
      await firstValueFrom(svc.invalidateToken('@carol:hs'));
      expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBeUndefined();

      await firstValueFrom(save(svc, CAROL));
      await firstValueFrom(svc.remove('@carol:hs'));
      expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBeUndefined();

      await firstValueFrom(save(svc, CAROL));
      await firstValueFrom(svc.clear());
      expect(secure.store.get('matrix.refreshToken:@carol:hs')).toBeUndefined();
    });
  });

  it('holds multiple accounts and loads the one placed active last', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    await firstValueFrom(save(svc, BOB));

    const list = await firstValueFrom(svc.list());
    expect(list.map((a) => a.userId)).toEqual(['@alice:hs', '@bob:other']);
    // The last one placed is active; both are independently loadable.
    expect(await firstValueFrom(svc.load())).toEqual(BOB_STORED);
    expect(await firstValueFrom(svc.load('@alice:hs'))).toEqual(ALICE_STORED);
  });

  it('snapshots the secret-free Account inventory with its Active Account pointer', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    await firstValueFrom(save(svc, BOB));

    const snapshot = await firstValueFrom(svc.snapshot());

    expect(snapshot.activeAccountId).toBe('@bob:other');
    expect(snapshot.accounts.map((account) => account.userId)).toEqual([
      '@alice:hs',
      '@bob:other',
    ]);
    expect(JSON.stringify(snapshot)).not.toContain('alice-token-xyz');
    expect(JSON.stringify(snapshot)).not.toContain('bob-token-abc');
  });

  it('a same-device re-save (token rotation) reuses the crypto store', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    await firstValueFrom(save(svc, { ...ALICE, accessToken: 'rotated' }));

    const list = await firstValueFrom(svc.list());
    expect(list).toEqual([
      {
        baseUrl: 'https://hs',
        userId: '@alice:hs',
        deviceId: 'DEV1',
        cryptoPrefix: 'trinity-crypto:@alice:hs:DEV1', // reused: same device
        cryptoStoreKeyed: true,
        lineage: expect.any(String),
      },
    ]);
    expect(await firstValueFrom(svc.load('@alice:hs'))).toMatchObject({
      deviceId: 'DEV1',
      accessToken: 'rotated',
    });
  });

  it('recomputes the crypto store when a re-save brings a NEW device id', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE)); // DEV1
    await firstValueFrom(
      save(svc, { ...ALICE, deviceId: 'DEV1b', accessToken: 'rotated' }),
    );

    // A new server-issued device can't use the old device's Olm store, so the prefix
    // must move to a fresh device-scoped store rather than reopening the old one (which
    // the Rust OlmMachine rejects as an account/device mismatch).
    const [record] = await firstValueFrom(svc.list());
    expect(record.cryptoPrefix).toBe('trinity-crypto:@alice:hs:DEV1b');
  });

  it('a fresh login AFTER signing an account out lands on a new store (no orphan reopen)', async () => {
    const { svc } = setup();
    // Sign in, then fully sign out that account (its record is removed)…
    await firstValueFrom(save(svc, ALICE)); // device DEV1
    await firstValueFrom(svc.remove('@alice:hs'));
    // …then log the SAME user back in — the server issues a NEW device id.
    await firstValueFrom(
      save(svc, { ...ALICE, deviceId: 'DEV9', accessToken: 'fresh' }),
    );

    // The new login must NOT re-derive DEV1's prefix (that store is orphaned and still
    // holds DEV1's account → the reported "account in the store doesn't match" error).
    const [record] = await firstValueFrom(svc.list());
    expect(record.cryptoPrefix).toBe('trinity-crypto:@alice:hs:DEV9');
    expect(record.cryptoPrefix).not.toBe('trinity-crypto:@alice:hs:DEV1');
  });

  it('setActive switches which account load() returns', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    await firstValueFrom(save(svc, BOB)); // Bob active

    await firstValueFrom(svc.setActive('@alice:hs'));
    expect(await firstValueFrom(svc.load())).toEqual(ALICE_STORED);

    // Switching to an unknown account is a no-op.
    await firstValueFrom(svc.setActive('@nobody:hs'));
    expect(await firstValueFrom(svc.load())).toEqual(ALICE_STORED);
  });

  it('remove drops one account + its token and repoints active; others survive', async () => {
    const { svc, secure } = setup();
    await firstValueFrom(save(svc, ALICE));
    await firstValueFrom(save(svc, BOB)); // Bob active

    await firstValueFrom(svc.remove('@bob:other'));

    expect(secure.store.get('matrix.accessToken:@bob:other')).toBeUndefined();
    expect(await firstValueFrom(svc.load('@bob:other'))).toBeNull();
    // Active repointed to the remaining account; Alice's token untouched.
    expect(await firstValueFrom(svc.load())).toEqual(ALICE_STORED);
    expect(secure.store.get('matrix.accessToken:@alice:hs')).toBe(
      'alice-token-xyz',
    );
  });

  it('remove of a NON-active background account leaves the active pointer put', async () => {
    const { svc, secure } = setup();
    await firstValueFrom(save(svc, ALICE));
    await firstValueFrom(save(svc, BOB)); // Bob active

    // Remove the backgrounded, non-active account.
    await firstValueFrom(svc.remove('@alice:hs'));

    // Active must stay on Bob — never silently repointed to accounts[0], which
    // would sign the user into a different account with no error.
    expect(await firstValueFrom(svc.load())).toEqual(BOB_STORED);
    // Only Alice's token + record are dropped; Bob's token is untouched.
    expect(secure.store.get('matrix.accessToken:@alice:hs')).toBeUndefined();
    expect(await firstValueFrom(svc.load('@alice:hs'))).toBeNull();
    expect((await firstValueFrom(svc.list())).map((a) => a.userId)).toEqual([
      '@bob:other',
    ]);
    expect(secure.store.get('matrix.accessToken:@bob:other')).toBe(
      'bob-token-abc',
    );
  });

  describe('the native token vault', () => {
    it('removes the vault record when it removes an account', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, { ...BOB, oidc: OIDC_BINDING }));

      await firstValueFrom(svc.remove('@bob:other'));

      expect(bridge.removeTokens).toHaveBeenCalledExactlyOnceWith('@bob:other');
    });

    it('removes only its own records when the last account signs out, and empties the vault on a clear-all', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, { ...ALICE, oidc: OIDC_BINDING }));
      await firstValueFrom(save(svc, { ...BOB, oidc: OIDC_BINDING }));
      await firstValueFrom(svc.remove('@alice:hs', { keepNativeTokens: true }));

      await firstValueFrom(svc.clear());

      expect(bridge.removeTokens.mock.calls).toEqual([['@bob:other']]);

      await firstValueFrom(save(svc, ALICE));
      bridge.removeTokens.mockClear();
      await firstValueFrom(svc.clearAll());

      expect(bridge.removeTokens).not.toHaveBeenCalled();
      expect(bridge.removeAllTokens).toHaveBeenCalledExactlyOnceWith();
    });

    it('rejects clear() and clearAll() when the native removal is refused, after the JS tokens', async () => {
      const { svc, bridge, secure } = setup();
      await firstValueFrom(save(svc, CAROL));
      bridge.removeTokens.mockReturnValue(throwError(() => new Error('no')));
      bridge.removeAllTokens.mockReturnValue(throwError(() => new Error('no')));

      await expect(firstValueFrom(svc.clear())).rejects.toThrow('no');
      await expect(firstValueFrom(svc.clearAll())).rejects.toThrow('no');

      expect(secure.store.size).toBe(0);
      expect(prefs.has('matrix.accounts')).toBe(true);
    });

    it('clears the vault after the JS tokens and before the registry', async () => {
      const { svc, bridge, removals } = setup();
      await firstValueFrom(save(svc, CAROL));
      const order: string[] = [];
      removals.mockImplementation(async (key) => {
        order.push(key);
      });
      bridge.removeTokens.mockImplementation(() => {
        order.push(`vault:${prefs.has('matrix.accounts')}`);
        return of(undefined);
      });

      await firstValueFrom(svc.clear());

      expect(order.indexOf('vault:true')).toBeGreaterThan(
        order.indexOf('matrix.refreshToken:@carol:hs'),
      );
      expect(order).toContain('vault:true');
    });

    it('removes the vault record after the JS tokens and before the registry write', async () => {
      const { svc, bridge, removals } = setup();
      await firstValueFrom(save(svc, CAROL));
      const order: string[] = [];
      removals.mockImplementation(async (key) => {
        order.push(key);
      });
      bridge.removeTokens.mockImplementation(() => {
        order.push(`vault:${prefs.has('matrix.accounts')}`);
        return of(undefined);
      });

      await firstValueFrom(svc.remove('@carol:hs'));

      expect(order).toEqual([
        'matrix.accessToken:@carol:hs',
        'matrix.refreshToken:@carol:hs',
        'vault:true',
      ]);
    });

    it('keeps the vault record when told to, for a revocation still to run', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, BOB));

      await firstValueFrom(svc.remove('@alice:hs', { keepNativeTokens: true }));
      await firstValueFrom(svc.clear({ keepNativeTokens: true }));

      expect(bridge.removeTokens).not.toHaveBeenCalled();
      expect(await firstValueFrom(svc.list())).toEqual([]);
    });

    it('removes a kept vault record later unless the account is stored with a binding', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, CAROL));
      await firstValueFrom(svc.removeNativeTokens('@carol:hs'));
      expect(bridge.removeTokens).not.toHaveBeenCalled();

      await firstValueFrom(svc.remove('@carol:hs', { keepNativeTokens: true }));
      await firstValueFrom(svc.removeNativeTokens('@carol:hs'));
      expect(bridge.removeTokens.mock.calls).toEqual([['@carol:hs']]);

      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(svc.removeNativeTokens('@alice:hs'));
      expect(bridge.removeTokens).toHaveBeenCalledTimes(2);
    });

    it('rejects invalidateToken when the native removal is refused, after the JS removals settled', async () => {
      const { svc, bridge, secure } = setup();
      await firstValueFrom(save(svc, CAROL));
      bridge.removeTokens.mockReturnValue(throwError(() => new Error('no')));

      await expect(
        firstValueFrom(svc.invalidateToken('@carol:hs')),
      ).rejects.toThrow('no');

      expect(secure.store.has('matrix.accessToken:@carol:hs')).toBe(false);
      expect(secure.store.has('matrix.refreshToken:@carol:hs')).toBe(false);
    });

    it('keeps the vault record when a sign-in on a new device replaces an OAuth record', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, CAROL));

      await firstValueFrom(
        save(svc, {
          ...ALICE,
          userId: CAROL.userId,
          baseUrl: CAROL.baseUrl,
          deviceId: 'NEWDEV',
        }),
      );

      expect(bridge.removeTokens).not.toHaveBeenCalled();
    });

    it('fails a native call that never answers like a refusal and frees the queue', async () => {
      vi.useFakeTimers();
      try {
        const { svc, bridge } = setup();
        await firstValueFrom(save(svc, CAROL));
        bridge.removeTokens.mockReturnValueOnce(NEVER);

        const stuck = firstValueFrom(svc.remove('@carol:hs')).catch(
          (error: unknown) => error,
        );
        const next = firstValueFrom(save(svc, BOB));
        await vi.advanceTimersByTimeAsync(4999);
        expect(await Promise.race([stuck, 'pending'])).toBe('pending');
        await vi.advanceTimersByTimeAsync(1);

        expect(await stuck).toMatchObject({ name: 'TimeoutError' });
        await expect(next).resolves.toMatchObject({ userId: '@bob:other' });
        expect(await firstValueFrom(svc.list())).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    describe('sweeping at the start', () => {
      function nativeSetup() {
        const test = setup();
        Object.assign(test.bridge, { available: true });
        test.bridge.removeTokensExcept.mockReturnValue(of({ removed: 0 }));
        return test;
      }

      it('a record left by an offline sign-out is swept at the next start', async () => {
        const { svc, bridge } = nativeSetup();
        await firstValueFrom(save(svc, CAROL));
        await firstValueFrom(svc.clear({ keepNativeTokens: true }));

        await firstValueFrom(svc.sweepNativeTokens());

        expect(bridge.removeTokensExcept).toHaveBeenCalledExactlyOnceWith([]);
      });

      it('keeps only accounts stored with an OIDC binding', async () => {
        const { svc, bridge } = nativeSetup();
        await firstValueFrom(save(svc, ALICE));
        await firstValueFrom(save(svc, CAROL));

        await firstValueFrom(svc.sweepNativeTokens());

        expect(bridge.removeTokensExcept).toHaveBeenCalledExactlyOnceWith([
          '@carol:hs',
        ]);
      });

      it('a failed registry read sweeps nothing', async () => {
        const { svc, bridge } = nativeSetup();
        prefs.set('matrix.accounts', '{not json');

        await expect(firstValueFrom(svc.sweepNativeTokens())).rejects.toThrow();

        prefs.set('matrix.accounts', '{}');

        await expect(firstValueFrom(svc.sweepNativeTokens())).rejects.toThrow();
        expect(bridge.removeTokensExcept).not.toHaveBeenCalled();
      });

      // Known limit: a registry that won't parse names no account, so the removal and the sweep
      // stop before native and a vault record stays until the registry reads again.
      it('leaves a vault record in place while the registry is unreadable', async () => {
        const { svc, bridge } = nativeSetup();
        prefs.set('matrix.accounts', '{not json');

        await expect(firstValueFrom(svc.remove('@alice:hs'))).rejects.toThrow();
        await expect(firstValueFrom(svc.clear())).rejects.toThrow();
        await expect(firstValueFrom(svc.sweepNativeTokens())).rejects.toThrow();

        expect(bridge.removeTokens).not.toHaveBeenCalled();
        expect(bridge.removeTokensExcept).not.toHaveBeenCalled();
        expect(bridge.removeAllTokens).not.toHaveBeenCalled();
      });

      it('lists a sign-in saved while the sweep waits its turn', async () => {
        const { svc, bridge } = nativeSetup();

        const saved = firstValueFrom(save(svc, CAROL));
        const sweep = firstValueFrom(svc.sweepNativeTokens());
        await Promise.all([saved, sweep]);

        expect(bridge.removeTokensExcept).toHaveBeenCalledExactlyOnceWith([
          '@carol:hs',
        ]);
      });

      it('does nothing off native', async () => {
        const { svc, bridge } = setup();
        prefs.set('matrix.accounts', '{not json');

        await firstValueFrom(svc.sweepNativeTokens());

        expect(bridge.removeTokensExcept).not.toHaveBeenCalled();
      });
    });

    describe('a password account, which never had a vault record', () => {
      it.each([
        ['a removal', (svc: SessionStorageService) => svc.remove('@alice:hs')],
        ['a clear', (svc: SessionStorageService) => svc.clear()],
        [
          'a soft logout',
          (svc: SessionStorageService) => svc.invalidateToken('@alice:hs'),
        ],
      ])('%s makes no native call', async (_name, act) => {
        const { svc, bridge } = setup();
        await firstValueFrom(save(svc, ALICE));

        await firstValueFrom(act(svc), { defaultValue: undefined });

        expect(bridge.removeTokens).not.toHaveBeenCalled();
      });

      it.each([
        ['a removal', (svc: SessionStorageService) => svc.remove('@alice:hs')],
        ['a clear', (svc: SessionStorageService) => svc.clear()],
        [
          'a soft logout',
          (svc: SessionStorageService) => svc.invalidateToken('@alice:hs'),
        ],
      ])('a hung plugin does not delay %s', async (_name, act) => {
        vi.useFakeTimers();
        try {
          const { svc, bridge } = setup();
          await firstValueFrom(save(svc, ALICE));
          bridge.removeTokens.mockReturnValue(NEVER);

          const settled = vi.fn();
          firstValueFrom(act(svc), { defaultValue: undefined }).then(
            settled,
            settled,
          );
          // Nothing past the microtasks: a wait on the plugin would need the 5 s to pass.
          await vi.advanceTimersByTimeAsync(0);

          expect(settled).toHaveBeenCalledOnce();
          expect(settled.mock.calls[0][0]).toBeUndefined();
        } finally {
          vi.useRealTimers();
        }
      });

      it('a clear removes only the OAuth accounts of a mixed registry', async () => {
        const { svc, bridge } = setup();
        await firstValueFrom(save(svc, ALICE));
        await firstValueFrom(save(svc, CAROL));

        await firstValueFrom(svc.clear());

        expect(bridge.removeTokens.mock.calls).toEqual([['@carol:hs']]);
      });
    });

    describe('an account with no readable record, whose orphan must not stay', () => {
      it('a removal still asks native', async () => {
        const { svc, bridge } = setup();

        await firstValueFrom(svc.remove('@nobody:hs'));

        expect(bridge.removeTokens).toHaveBeenCalledExactlyOnceWith(
          '@nobody:hs',
        );
      });

      it('a soft logout still asks native', async () => {
        const { svc, bridge } = setup();

        await firstValueFrom(svc.invalidateToken('@nobody:hs'));

        expect(bridge.removeTokens).toHaveBeenCalledExactlyOnceWith(
          '@nobody:hs',
        );
      });

      it('a soft logout over an unreadable registry still asks native', async () => {
        const { svc, bridge } = setup();
        prefs.set('matrix.accounts', '{not json');

        await firstValueFrom(svc.invalidateToken('@alice:hs'));

        expect(bridge.removeTokens).toHaveBeenCalledExactlyOnceWith(
          '@alice:hs',
        );
      });
    });

    it('still empties the whole vault on a clear-all of password accounts', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, ALICE));

      await firstValueFrom(svc.clearAll());

      expect(bridge.removeAllTokens).toHaveBeenCalledExactlyOnceWith();
    });

    it('stores the new sign-in before it removes the old one from the vault', async () => {
      const { svc, bridge } = setup();
      const { lineage: first } = await firstValueFrom(save(svc, CAROL));
      let storedAtRemoval: string | undefined;
      bridge.removeTokens.mockImplementation(() => {
        const { accounts } = JSON.parse(
          prefs.get('matrix.accounts') ?? '{}',
        ) as { accounts: AccountRecord[] };
        storedAtRemoval = accounts[0].lineage;
        return of(undefined);
      });

      const { lineage: second } = await firstValueFrom(
        save(svc, { ...CAROL, refreshToken: undefined }),
      );

      expect(second).not.toBe(first);
      expect(storedAtRemoval).toBe(second);
    });

    it('removes the vault record on a soft logout and keeps the registry entry', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, CAROL));

      await firstValueFrom(svc.invalidateToken('@carol:hs'));

      expect(bridge.removeTokens).toHaveBeenCalledExactlyOnceWith('@carol:hs');
      expect(await firstValueFrom(svc.list())).toHaveLength(1);
    });

    it('removes the vault record on a sign-in without a refresh token, and a refused removal does not fail it', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, CAROL));
      bridge.removeTokens.mockReturnValue(throwError(() => new Error('no')));

      await firstValueFrom(save(svc, { ...CAROL, refreshToken: undefined }));

      expect(bridge.removeTokens).toHaveBeenCalledExactlyOnceWith('@carol:hs');
      expect((await firstValueFrom(svc.load()))?.accessToken).toBe(
        'carol-access',
      );
    });

    it('leaves the vault alone on a sign-in with a refresh token or over a password record', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, CAROL));
      await firstValueFrom(save(svc, CAROL));

      expect(bridge.removeTokens).not.toHaveBeenCalled();
    });

    it('rejects remove() when the native removal is refused, so the residue is retried', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, CAROL));
      bridge.removeTokens.mockReturnValueOnce(
        throwError(() => new Error('no')),
      );

      await expect(firstValueFrom(svc.remove('@carol:hs'))).rejects.toThrow(
        'no',
      );
      expect(await firstValueFrom(svc.list())).toHaveLength(1);

      await firstValueFrom(svc.remove('@carol:hs'));
      expect(await firstValueFrom(svc.list())).toEqual([]);
    });

    it('drops the refresh token copy only for the stored lineage', async () => {
      const { svc, secure } = setup();
      const { lineage } = await firstValueFrom(save(svc, CAROL));
      const key = 'matrix.refreshToken:@carol:hs';

      await firstValueFrom(svc.dropRefreshToken('@carol:hs', 'older'));
      await firstValueFrom(svc.dropRefreshToken('@nobody:hs', lineage));
      expect(secure.store.get(key)).toBe('carol-refresh');

      await firstValueFrom(svc.dropRefreshToken('@carol:hs', lineage));
      expect(secure.store.has(key)).toBe(false);
      expect(secure.store.has('matrix.accessToken:@carol:hs')).toBe(true);
    });

    it('changes none of the JS removals off native, where the bridge is inert', async () => {
      const { svc, removals } = setup({});
      expect(TestBed.inject(PushHandoffBridge).available).toBe(false);
      await firstValueFrom(save(svc, CAROL));
      removals.mockClear();

      await firstValueFrom(svc.remove('@carol:hs'));

      expect(removals.mock.calls.map(([key]) => key)).toEqual([
        'matrix.accessToken:@carol:hs',
        'matrix.refreshToken:@carol:hs',
      ]);
    });
  });

  it('clear removes every account and token', async () => {
    const { svc, secure } = setup();
    await firstValueFrom(save(svc, ALICE));
    await firstValueFrom(save(svc, BOB));

    await firstValueFrom(svc.clear());

    expect(prefs.get('matrix.accounts')).toBeUndefined();
    expect(secure.store.get('matrix.accessToken:@alice:hs')).toBeUndefined();
    expect(secure.store.get('matrix.accessToken:@bob:other')).toBeUndefined();
    expect(await firstValueFrom(svc.load())).toBeNull();
    expect(await firstValueFrom(svc.list())).toEqual([]);
  });

  it('clear also retires leftover legacy single-slot residue (interrupted migration)', async () => {
    const { svc, secure } = setup();
    await firstValueFrom(save(svc, ALICE));
    await firstValueFrom(save(svc, BOB));
    // An interrupted migration left the legacy single-slot keys behind, coexisting
    // with the new registry.
    prefs.set(
      'matrix.session',
      JSON.stringify({
        baseUrl: ALICE.baseUrl,
        userId: ALICE.userId,
        deviceId: ALICE.deviceId,
      }),
    );
    secure.store.set('matrix.accessToken', ALICE.accessToken);

    await firstValueFrom(svc.clear());

    // Registry + per-account tokens gone…
    expect(prefs.get('matrix.accounts')).toBeUndefined();
    expect(secure.store.get('matrix.accessToken:@alice:hs')).toBeUndefined();
    expect(secure.store.get('matrix.accessToken:@bob:other')).toBeUndefined();
    // …AND the legacy residue, so the next fresh start can't re-migrate and
    // resurrect the signed-out account (a data leak on a shared device).
    expect(prefs.get('matrix.session')).toBeUndefined();
    expect(secure.store.get('matrix.accessToken')).toBeUndefined();
    expect(await firstValueFrom(svc.load())).toBeNull();
  });

  it('migrates the legacy single-slot session (secure token → per-account key, default crypto store)', async () => {
    const { svc, secure } = setup();
    // Legacy format: non-secret fields in `matrix.session`, token in secure storage.
    prefs.set(
      'matrix.session',
      JSON.stringify({
        baseUrl: ALICE.baseUrl,
        userId: ALICE.userId,
        deviceId: ALICE.deviceId,
      }),
    );
    secure.store.set('matrix.accessToken', ALICE.accessToken);

    // Transparent — no re-login — and the migrated account carries NO crypto prefix,
    // so it stays on the SDK default store (no forced re-verification on upgrade).
    expect(await firstValueFrom(svc.load())).toEqual(ALICE);
    expect((await firstValueFrom(svc.load()))?.cryptoPrefix).toBeUndefined();

    expect(secure.store.get('matrix.accessToken:@alice:hs')).toBe(
      'alice-token-xyz',
    );
    expect(secure.store.get('matrix.accessToken')).toBeUndefined(); // legacy key retired
    expect(prefs.get('matrix.session')).toBeUndefined(); // legacy slot retired
    expect(JSON.parse(prefs.get('matrix.accounts') ?? '')).toEqual({
      activeUserId: '@alice:hs',
      accounts: [
        { baseUrl: 'https://hs', userId: '@alice:hs', deviceId: 'DEV1' },
      ],
    });
  });

  /** Seed + migrate a legacy single-slot session for ALICE (device DEV1, no prefix). */
  async function migrateLegacyAlice(
    svc: SessionStorageService,
    secure: {
      store: Map<string, string>;
    },
  ): Promise<void> {
    prefs.set(
      'matrix.session',
      JSON.stringify({
        baseUrl: ALICE.baseUrl,
        userId: ALICE.userId,
        deviceId: ALICE.deviceId,
      }),
    );
    secure.store.set('matrix.accessToken', ALICE.accessToken);
    await firstValueFrom(svc.load()); // trigger migration (no prefix)
  }

  it('a same-device re-login of a migrated legacy account keeps its default crypto store', async () => {
    const { svc, secure } = setup();
    await migrateLegacyAlice(svc, secure);

    // Same device (soft-logout re-auth / token rotation): assigning a prefix would
    // orphan the account's existing default-prefixed Olm store and force re-verification.
    await firstValueFrom(save(svc, { ...ALICE, accessToken: 'rotated' }));
    const [record] = await firstValueFrom(svc.list());
    expect(record.cryptoPrefix).toBeUndefined();
  });

  it('moves a migrated legacy account to a device-scoped store when its device changes', async () => {
    const { svc, secure } = setup();
    await migrateLegacyAlice(svc, secure);

    // A genuinely new device can't reuse the legacy default store (bound to the old
    // device), so it must get a fresh device-scoped store — re-verification is
    // unavoidable for the new device, but login succeeds instead of throwing.
    await firstValueFrom(save(svc, { ...ALICE, deviceId: 'DEV1b' }));
    const [record] = await firstValueFrom(svc.list());
    expect(record.cryptoPrefix).toBe('trinity-crypto:@alice:hs:DEV1b');
  });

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

  it('migrates a pre-secure-storage blob (token inline in the legacy JSON)', async () => {
    const { svc, secure } = setup();
    prefs.set('matrix.session', JSON.stringify(ALICE)); // token inside the JSON

    expect(await firstValueFrom(svc.load())).toEqual(ALICE);

    // Token re-homed to the per-account secure key; never left in Preferences.
    expect(secure.store.get('matrix.accessToken:@alice:hs')).toBe(
      'alice-token-xyz',
    );
    expect(prefs.get('matrix.accounts') ?? '').not.toContain('alice-token-xyz');
    expect(prefs.get('matrix.session')).toBeUndefined();
  });

  it('ignores an incomplete legacy blob', async () => {
    const { svc } = setup();
    prefs.set('matrix.session', JSON.stringify({ userId: '@x:hs' })); // no baseUrl/token

    expect(await firstValueFrom(svc.load())).toBeNull();
    expect(await firstValueFrom(svc.list())).toEqual([]);
  });
});
