// Shared TestBed scaffolding for the TrustService specs.
//
// trust.service.spec.ts, trust-setup.spec.ts and trust-recovery-reset.spec.ts drive the
// same service over the same fake crypto, secret storage and client, so they share one
// copy of the doubles here instead of three that can drift.
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockProvider, ngMocks } from 'ng-mocks';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { MatrixError } from 'matrix-js-sdk';
import { CryptoEvent } from 'matrix-js-sdk/lib/crypto-api';
import {
  PREFERENCE_STORAGE_ADAPTER,
  type PreferenceStorageAdapter,
} from '@trinity/runtime/preferences';
import { TrustService } from './trust.service';
import {
  TRUST_PROVIDER_RECOVERY,
  type TrustProviderManagement,
} from './trust-provider-recovery.port';
import {
  MatrixClientService,
  SecretStorageKeyHolder,
} from '@trinity/data-access/matrix-client';

/** Preferences on this device: `stored` is what outlives a page load. */
export const savedPreferences = (stored = new Map<string, string>()) => ({
  provide: PREFERENCE_STORAGE_ADAPTER,
  useValue: {
    read: ({ key }) => {
      const payload = stored.get(key);
      return of(
        payload === undefined
          ? { kind: 'missing' }
          : { kind: 'found', payload },
      );
    },
    write: ({ key, payload }) => {
      stored.set(key, payload);
      return of({ kind: 'completed' });
    },
  } satisfies PreferenceStorageAdapter,
});

/** A 401 UIA challenge carrying flows + session, as the SDK surfaces it. */
export function uiaError(session: string): MatrixError {
  return new MatrixError(
    { flows: [{ stages: ['m.login.password'] }], session },
    401,
  );
}

/** The 401 a password-less account gets: the server offers only an SSO stage. */
export function ssoOnlyUiaError(): MatrixError {
  return new MatrixError(
    { flows: [{ stages: ['m.login.sso'] }], session: 's' },
    401,
  );
}

interface CryptoOpts {
  crossSigningReady?: boolean;
  secretStorageReady?: boolean;
  backupVersion?: string | null;
  deviceVerified?: boolean;
  defaultKeyId?: string | null;
  keyInfo?: Record<string, unknown>;
  checkKey?: boolean;
  backupInfo?: { version: string } | null;
  /**
   * The key backup versions the homeserver holds, newest first, none by default. It only ever
   * reports the newest. `opensHere`: whether this device has its decryption key.
   */
  serverBackups?: { version: string; count: number; opensHere: boolean }[];
  hasCrypto?: boolean;
  recoveryKey?: { encodedPrivateKey?: string; privateKey: Uint8Array };
  exportedKeys?: string;
  /** The cross-signing seeds 4S hands back, keyed by secret name. */
  storedSecrets?: Record<string, string>;
  /**
   * Whether the olm machine already holds all three cross-signing privates. Only true
   * for a device that imported them — or for one an interrupted reset left holding the
   * rotated set it never published, which is the state the repair exists for.
   */
  privatesCachedLocally?: boolean;
  /**
   * Whether the homeserver holds a cross-signing identity for the account. False by
   * default: most tests model a first device or one that already unlocked recovery.
   */
  identityOnServer?: boolean;
  /**
   * Whether `/keys/query` returns a master key for the account. Defaults to
   * `identityOnServer`. Set false for the device a cancelled first setup left with keys
   * it never published.
   */
  masterKeyOnServer?: boolean;
  /** The master key this device's identity has; the server publishes `MASTER`. */
  localMasterKey?: string;
  providerManagement?: TrustProviderManagement | null;
  providerLookupFails?: boolean;
}

/** The three seed names `getCrossSigningStatus` reports on. */
const SEED_NAMES = [
  'm.cross_signing.master',
  'm.cross_signing.self_signing',
  'm.cross_signing.user_signing',
];

/** The shape matrix-js-sdk exports for a SecretsBundle (serde field names). */
export function secretsBundle(seeds = 'stale') {
  return {
    cross_signing: {
      master_key: `${seeds}-master`,
      self_signing_key: `${seeds}-self`,
      user_signing_key: `${seeds}-user`,
    },
    backup: { algorithm: 'm.megolm_backup.v1', key: 'bk', backup_version: '1' },
  };
}

/** The cross-signing master key `/keys/query` returns for a published identity. */
function masterKeyFor(userId: string) {
  return {
    user_id: userId,
    usage: ['master'],
    keys: { 'ed25519:MASTER': 'MASTER' },
  };
}

export function setup(opts: CryptoOpts = {}) {
  let backups = opts.serverBackups ?? [];
  /** The upload of a new identity, as the server gates it: a password challenge, then accepted. */
  const uploadIdentity = vi.fn(async (auth: unknown): Promise<unknown> => {
    if (!auth) {
      throw uiaError('upload');
    }
    return {};
  });
  const crypto = {
    isCrossSigningReady: vi
      .fn()
      .mockResolvedValue(opts.crossSigningReady ?? false),
    isSecretStorageReady: vi
      .fn()
      .mockResolvedValue(opts.secretStorageReady ?? false),
    getActiveSessionBackupVersion: vi
      .fn()
      .mockResolvedValue(opts.backupVersion ?? null),
    getDeviceVerificationStatus: vi.fn().mockResolvedValue({
      crossSigningVerified: opts.deviceVerified ?? false,
    }),
    createRecoveryKeyFromPassphrase: vi.fn().mockResolvedValue(
      opts.recoveryKey ?? {
        encodedPrivateKey: 'EsTRecoveryKey',
        privateKey: new Uint8Array(32),
      },
    ),
    bootstrapCrossSigning: vi.fn().mockResolvedValue(undefined),
    bootstrapSecretStorage: vi.fn().mockResolvedValue(undefined),
    resetEncryption: vi.fn(
      async (
        authorize: (
          upload: (auth: unknown) => Promise<unknown>,
        ) => Promise<unknown>,
      ): Promise<void> => {
        await authorize(uploadIdentity);
      },
    ),
    getKeyBackupInfo: vi
      .fn()
      .mockResolvedValue(
        'backupInfo' in opts
          ? opts.backupInfo
          : { version: '1', opensHere: true },
      ),
    loadSessionBackupPrivateKeyFromSecretStorage: vi
      .fn()
      .mockResolvedValue(undefined),
    checkKeyBackupAndEnable: vi.fn(async () =>
      backups.length
        ? {
            backupInfo: backups[0],
            trustInfo: { matchesDecryptionKey: backups[0].opensHere },
          }
        : null,
    ),
    isKeyBackupTrusted: vi.fn(async (info: { opensHere?: boolean }) => ({
      trusted: false,
      matchesDecryptionKey: info.opensHere ?? false,
    })),
    deleteKeyBackupVersion: vi.fn(async (version: string) => {
      backups = backups.filter((backup) => backup.version !== version);
    }),
    isDehydrationSupported: vi.fn().mockResolvedValue(true),
    // The SDK says so once a new key is in secret storage and saved on this device.
    startDehydration: vi.fn(async (options?: { createNewKey?: boolean }) => {
      if (options?.createNewKey) client.emit(CryptoEvent.DehydrationKeyCached);
    }),
    exportRoomKeysAsJson: vi.fn().mockResolvedValue(opts.exportedKeys ?? '[]'),
    importRoomKeysAsJson: vi.fn().mockResolvedValue(undefined),
    getUserVerificationStatus: vi.fn(),
    getUserCrossSigningKeys: vi.fn(async (userId: string) => ({
      master_key: { keys: { ed25519: `KEY-${userId}` } },
    })),
    userHasCrossSigningKeys: vi
      .fn()
      .mockResolvedValue(opts.identityOnServer ?? false),
    getCrossSigningKeyId: vi
      .fn()
      .mockResolvedValue(opts.localMasterKey ?? 'MASTER'),
    // Modelled on rust-crypto's own: 4S "contains" the keys only when all three are
    // there, and the locally cached set is what the olm machine happens to hold.
    getCrossSigningStatus: vi.fn().mockResolvedValue({
      publicKeysOnDevice: opts.identityOnServer ?? false,
      privateKeysInSecretStorage: SEED_NAMES.every(
        (name) => opts.storedSecrets?.[name],
      ),
      privateKeysCachedLocally: {
        masterKey: opts.privatesCachedLocally ?? false,
        selfSigningKey: opts.privatesCachedLocally ?? false,
        userSigningKey: opts.privatesCachedLocally ?? false,
      },
    }),
    exportSecretsBundle: vi.fn().mockResolvedValue(secretsBundle()),
    importSecretsBundle: vi.fn().mockResolvedValue(undefined),
    crossSignDevice: vi.fn().mockResolvedValue(undefined),
  };

  const secretStorage = {
    getDefaultKeyId: vi
      .fn()
      .mockResolvedValue(
        opts.defaultKeyId === undefined ? null : opts.defaultKeyId,
      ),
    getKey: vi
      .fn()
      .mockResolvedValue(
        opts.defaultKeyId ? [opts.defaultKeyId, opts.keyInfo ?? {}] : null,
      ),
    checkKey: vi.fn().mockResolvedValue(opts.checkKey ?? true),
    setDefaultKeyId: vi.fn().mockResolvedValue(undefined),
    store: vi.fn().mockResolvedValue(undefined),
    get: vi.fn(async (name: string) => opts.storedSecrets?.[name]),
  };

  // Dispatching rather than inert, so a test can drive the event path the service
  // actually listens on — `on: vi.fn()` records a subscription but can never fire it.
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const listen = vi.fn((event: string, fn: (...args: unknown[]) => void) => {
    listeners.set(event, (listeners.get(event) ?? new Set()).add(fn));
  });
  const client = {
    getCrypto: () => (opts.hasCrypto === false ? undefined : crypto),
    secretStorage,
    getDeviceId: () => 'DEV',
    getUserId: () => '@me:hs',
    getFallbackAuthUrl: (stage: string, session: string) =>
      `https://hs/auth/${stage}/fallback/web?session=${session}`,
    // The account's published identity, as `/keys/query` reports it.
    downloadKeysForUsers: vi.fn(async (userIds: string[]) =>
      (opts.masterKeyOnServer ?? opts.identityOnServer ?? false)
        ? { master_keys: { [userIds[0]]: masterKeyFor(userIds[0]) } }
        : {},
    ),
    http: {
      authedRequest: vi.fn(
        async (_method: string, path: string): Promise<unknown> => {
          if (path !== '/room_keys/version') return {};
          if (backups.length) return backups[0];
          throw new MatrixError({ errcode: 'M_NOT_FOUND' }, 404);
        },
      ),
    },
    getAccountData: vi.fn(),
    on: listen,
    off: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      listeners.get(event)?.delete(fn);
    }),
    emit: (event: string, ...args: unknown[]) => {
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    },
  };

  const holder = new SecretStorageKeyHolder();
  // Writable so tests can flip the active account and fire the reproject effect.
  const activeUserId = signal<string | null>('@me:hs');
  TestBed.configureTestingModule({
    providers: [
      TrustService,
      MockProvider(MatrixClientService, {
        activeUserId: activeUserId.asReadonly(),
      }),
      {
        provide: TRUST_PROVIDER_RECOVERY,
        useValue: {
          accountManagement: () =>
            opts.providerLookupFails
              ? throwError(() => new Error('provider unavailable'))
              : of(opts.providerManagement ?? null),
        },
      },
    ],
  });

  const matrix = TestBed.inject(MatrixClientService);
  ngMocks.stubMember(matrix, 'isInitialized', true);
  ngMocks.stubMember(
    matrix,
    'instance',
    client as unknown as MatrixClientService['instance'],
  );
  ngMocks.stubMember(matrix, 'clientFor', ((id: string) =>
    id === '@me:hs' ? client : null) as never);
  // TrustService caches the unlocked 4S key on the ACTIVE account's holder.
  ngMocks.stubMember(matrix, 'activeHolder', () => holder);

  return {
    svc: TestBed.inject(TrustService),
    /** Answer only the read of the Account's recovery-key pointer. */
    onPointerRead: (answer: () => Promise<unknown>) => {
      const others = client.http.authedRequest.getMockImplementation();
      client.http.authedRequest.mockImplementation(async (method, path) =>
        path.endsWith('m.secret_storage.default_key')
          ? answer()
          : others?.(method, path),
      );
    },
    keys: holder,
    crypto,
    uploadIdentity,
    secretStorage,
    client,
    matrix,
    activeUserId,
  };
}
