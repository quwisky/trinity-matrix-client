import {
  ALICE,
  ALICE_STORED,
  BOB,
  BOB_STORED,
  CAROL,
  OIDC_BINDING,
  migrateLegacyAlice,
  prefs,
  save,
  setup,
} from './session-storage.spec-harness';
import { TestBed } from '@angular/core/testing';
import { Preferences } from '@capacitor/preferences';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AccountHomeserverMismatchError,
  SessionStorageService,
  pushTag,
} from './session-storage.service';
import {
  SecureStorageService,
  SecureStorageUnavailableError,
} from './secure-storage.service';
import { MatrixSession } from '@trinity/util/matrix';
import { nativeCryptoHost } from './native-crypto';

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

    it('still removes everything when full storage refuses the mark', async () => {
      const { svc, secure } = setup();
      await firstValueFrom(save(svc, ALICE));
      vi.spyOn(Preferences, 'set').mockRejectedValueOnce(
        new Error('storage full'),
      );

      await firstValueFrom(svc.clearAll());

      expect(secure.store.size).toBe(0);
      expect(prefs.has('matrix.accounts')).toBe(false);
    });

    it('marks a registry left behind so it restores nothing, and says when there is none', async () => {
      const { svc } = setup();
      expect(await firstValueFrom(svc.markErasing())).toBe(false);
      prefs.set('matrix.accounts', '{');
      expect(await firstValueFrom(svc.markErasing())).toBe(false);
      prefs.delete('matrix.accounts');
      await firstValueFrom(save(svc, ALICE));

      expect(await firstValueFrom(svc.markErasing())).toBe(true);

      await expect(firstValueFrom(svc.snapshot())).rejects.toThrow();
      await expect(firstValueFrom(svc.list())).resolves.toHaveLength(1);
    });

    it('keeps the mark over a token save that read the registry before it', async () => {
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));
      const [{ lineage }] = await firstValueFrom(svc.list());
      vi.spyOn(TestBed.inject(SecureStorageService), 'set').mockImplementation(
        async () => {
          await firstValueFrom(svc.markErasing());
        },
      );

      await firstValueFrom(svc.updateTokens(ALICE.userId, lineage, 'rotated'));

      await expect(firstValueFrom(svc.snapshot())).rejects.toThrow();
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
          cryptoStorePending: true,
          lineage: expect.any(String),
        },
      ],
    });
  });

  describe('on a host with native crypto', () => {
    it('creates no JavaScript store key for a new device', async () => {
      const { svc, keys } = setup({ nativeBridge: true, nativeCrypto: true });
      const stored = await firstValueFrom(save(svc, ALICE));
      expect(stored).toEqual({
        ...ALICE,
        cryptoPrefix: 'trinity-crypto:@alice:hs:DEV1',
        lineage: expect.any(String),
      });
      expect(keys.create).not.toHaveBeenCalled();
      expect(
        JSON.parse(prefs.get('matrix.accounts') ?? '').accounts[0],
      ).not.toHaveProperty('cryptoStoreKeyed');
    });

    it('deletes the old native store on a device change only', async () => {
      const { svc, nativeStoresDeleted } = setup({
        nativeBridge: true,
        nativeCrypto: true,
      });
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, ALICE));
      expect(nativeStoresDeleted).toEqual([]);
      const moved = await firstValueFrom(
        save(svc, { ...ALICE, deviceId: 'DEV9' }),
      );
      expect(moved.deviceId).toBe('DEV9');
      expect(moved.cryptoStoreKeyed).toBeUndefined();
      await vi.waitFor(() =>
        expect(nativeStoresDeleted).toEqual(['@alice:hs|DEV1']),
      );
    });

    it('saves nothing when native crypto cannot be asked', async () => {
      const { svc } = setup({ nativeBridge: true, nativeCrypto: true });
      vi.mocked(nativeCryptoHost).mockRejectedValue(
        new Error('Native crypto is not in this build.'),
      );
      await expect(firstValueFrom(save(svc, ALICE))).rejects.toThrow(
        'Native crypto is not in this build.',
      );
      expect(prefs.get('matrix.accounts')).toBeUndefined();
    });

    it('reads a record an earlier build marked as native', async () => {
      const { svc } = setup({ nativeBridge: true, nativeCrypto: true });
      await firstValueFrom(save(svc, ALICE));
      const registry = JSON.parse(prefs.get('matrix.accounts') ?? '');
      registry.accounts[0].cryptoBackend = 'native';
      prefs.set('matrix.accounts', JSON.stringify(registry));
      const again = await firstValueFrom(save(svc, ALICE));
      expect(again.deviceId).toBe('DEV1');
      expect(again.cryptoStoreKeyed).toBeUndefined();
    });

    it('keeps an existing keyed record keyed on a same-device sign-in', async () => {
      const wasm = setup();
      await firstValueFrom(save(wasm.svc, ALICE));
      TestBed.resetTestingModule();
      const { svc, keys } = setup({ nativeBridge: true, nativeCrypto: true });
      const again = await firstValueFrom(save(svc, ALICE));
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

  it('leaves no token behind when a first sign-in cannot save its account', async () => {
    const { svc, secure } = setup();
    vi.spyOn(Preferences, 'set').mockRejectedValueOnce(
      new Error('storage full'),
    );

    await expect(firstValueFrom(save(svc, CAROL))).rejects.toThrow(
      'storage full',
    );

    expect([...secure.store.keys()]).toEqual([]);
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

  it('recordAfterWrites() sees a save whose caller has already left', async () => {
    const { svc } = setup();
    save(svc, ALICE).subscribe().unsubscribe();
    const now = firstValueFrom(svc.record('@alice:hs'));
    const afterWrites = firstValueFrom(svc.recordAfterWrites('@alice:hs'));

    expect(await now).toBeNull();
    expect(await afterWrites).toMatchObject({ deviceId: 'DEV1' });
  });

  // A locked iPhone or desktop keyring is not a signed-out account, so it must not come back
  // as "no session" and ask for a sign-in.
  it.each(['matrix.accessToken:@alice:hs', 'matrix.refreshToken:@alice:hs'])(
    'rejects a load whose %s the keychain has but cannot open',
    async (locked) => {
      const { svc } = setup();
      await firstValueFrom(save(svc, ALICE));
      const secure = TestBed.inject(SecureStorageService);
      const read = vi.mocked(secure.read).getMockImplementation()!;
      vi.mocked(secure.read).mockImplementation(async (key) =>
        key === locked ? { kind: 'unavailable' } : read(key),
      );

      await expect(
        firstValueFrom(svc.load('@alice:hs')),
      ).rejects.toBeInstanceOf(SecureStorageUnavailableError);
    },
  );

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

    it('saves the new refresh token first, so a rotation cut short can still refresh', async () => {
      const { svc, secure } = setup();
      const { lineage } = await firstValueFrom(save(svc, CAROL));
      vi.spyOn(TestBed.inject(SecureStorageService), 'set')
        .mockImplementationOnce(async (key, value) => {
          secure.store.set(key, value);
        })
        .mockRejectedValueOnce(new Error('keychain write failed'));

      await expect(
        firstValueFrom(
          svc.updateTokens(
            '@carol:hs',
            lineage,
            'new-access',
            'new-refresh',
            2,
          ),
        ),
      ).rejects.toThrow('keychain write failed');

      expect(await firstValueFrom(svc.load('@carol:hs'))).toMatchObject({
        accessToken: 'carol-access',
        refreshToken: 'new-refresh',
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

  it('finds an account by the tag its pushes carry until its removal begins', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    await firstValueFrom(save(svc, BOB));
    const { accounts } = await firstValueFrom(svc.snapshot());
    const tag = pushTag(accounts[1]) ?? null;
    const find = (value: string | null) =>
      firstValueFrom(svc.accountTagged(value));

    expect(await find(tag)).toBe('@bob:other');
    expect(await find('@bob:other')).toBeNull();
    expect(await find(null)).toBeNull();

    await firstValueFrom(svc.markRemoving('@bob:other'));
    expect(await find(tag)).toBeNull();
    prefs.set('matrix.accounts', '{');
    expect(await find(pushTag(accounts[0]) ?? null)).toBeNull();
  });

  it('finds no account by its user ID when its session has no tag', async () => {
    const { svc } = setup();
    await firstValueFrom(save(svc, ALICE));
    const stored = prefs.get('matrix.accounts') ?? '';
    prefs.set('matrix.accounts', stored.replace(/,?"lineage":"[^"]*"/, ''));

    const { accounts } = await firstValueFrom(svc.snapshot());
    expect(accounts[0].lineage).toBeUndefined();
    expect(await firstValueFrom(svc.accountTagged('@alice:hs'))).toBeNull();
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
        cryptoStorePending: true,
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
