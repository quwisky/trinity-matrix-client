// Shared mocks, sessions and setup for the session-storage specs.
//
// Every spec file must import this one FIRST: the `vi.mock` blocks below have to be registered
// before anything pulls in `./native-crypto` or `@capacitor/preferences`, and import order is
// what decides that.
import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { type Observable, concatMap, firstValueFrom, map, of } from 'rxjs';
import { PushHandoffBridge } from '@trinity/capacitor-push';
import { expect, vi } from 'vitest';
import { SessionStorageService } from './session-storage.service';
import { SecureStorageService } from './secure-storage.service';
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

export { prefs };

// Login-shaped sessions (no crypto prefix yet — storage assigns one).
export const ALICE: MatrixSession = {
  baseUrl: 'https://hs',
  userId: '@alice:hs',
  deviceId: 'DEV1',
  accessToken: 'alice-token-xyz',
};
export const BOB: MatrixSession = {
  baseUrl: 'https://other',
  userId: '@bob:other',
  deviceId: 'DEV2',
  accessToken: 'bob-token-abc',
};
// How each looks once stored: a per-account, per-device crypto store is assigned on
// first save (device id in the prefix so a new-device login never reopens an old store),
// and each save names its sign-in with a fresh lineage.
export const ALICE_STORED: MatrixSession = {
  ...ALICE,
  cryptoPrefix: 'trinity-crypto:@alice:hs:DEV1',
  cryptoStoreKeyed: true,
  cryptoStorePending: true,
  lineage: expect.any(String),
};
export const BOB_STORED: MatrixSession = {
  ...BOB,
  cryptoPrefix: 'trinity-crypto:@bob:other:DEV2',
  cryptoStoreKeyed: true,
  cryptoStorePending: true,
  lineage: expect.any(String),
};

// An OIDC-native ("next-gen auth") session: a refresh token + expiry + provider binding.
export const OIDC_BINDING = {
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
export const CAROL: MatrixSession = {
  baseUrl: 'https://hs',
  userId: '@carol:hs',
  deviceId: 'DEVC',
  accessToken: 'carol-access',
  refreshToken: 'carol-refresh',
  accessTokenExpiresAt: 1234567890,
  oidc: OIDC_BINDING,
};

/** Sign an account in as Account Runtime does: persist it, then make it the active one. */
export function save(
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
export function setup(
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

/** Seed + migrate a legacy single-slot session for ALICE (device DEV1, no prefix). */
export async function migrateLegacyAlice(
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
