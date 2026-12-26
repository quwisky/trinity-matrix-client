import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { NEVER, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Stub the SDK client constructor while keeping every other real export.
vi.mock('matrix-js-sdk', async (importActual) => {
  const actual = await importActual<typeof import('matrix-js-sdk')>();
  return {
    ...actual,
    createClient: vi.fn(),
  };
});

import { ConnectionError, HTTPError, createClient } from 'matrix-js-sdk';
import {
  ACCOUNT_LIFECYCLE_PORT,
  AccountRuntimeService,
  UnprotectedStorageGate,
  type AccountEstablishmentOutcome,
} from '@trinity/data-access/accounts';
import { AuthService } from './auth.service';
import { AUTHENTICATION_HOMESERVER_DISCOVERY } from './homeserver-discovery.port';
import {
  NEW_DEVICE_SIGN_IN,
  NewDeviceSignInCancelledError,
} from './new-device-sign-in.port';
import {
  OidcClientService,
  type OidcGrantContext,
} from './oidc-client.service';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { SessionStorageService } from '@trinity/platform-native';
const createClientMock = vi.mocked(createClient);

describe('AuthService', () => {
  let auth: AuthService;
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        AuthService,
        MockProvider(AccountRuntimeService, {
          whenRestored: vi.fn(() => of(undefined)),
          establishAuthenticatedAccount: vi.fn(() =>
            of({
              kind: 'ready' as const,
              accountId: '@me:hs',
              placement: 'active' as const,
            }),
          ),
        }),
        MockProvider(MatrixClientService),
        MockProvider(SessionStorageService),
        MockProvider(OidcClientService),
        {
          provide: AUTHENTICATION_HOMESERVER_DISCOVERY,
          useValue: {
            discover: vi.fn(() => throwError(() => new Error('no well-known'))),
            lookUp: vi.fn(() => throwError(() => new Error('no well-known'))),
          },
        },
        MockProvider(UnprotectedStorageGate, {
          allowed: vi.fn(() => of(true)),
        }),
        // The app composes the real warning; here every sign-in goes ahead unless a test says no.
        {
          provide: NEW_DEVICE_SIGN_IN,
          useValue: { confirm: vi.fn(() => of(true)) },
        },
        {
          provide: ACCOUNT_LIFECYCLE_PORT,
          useValue: { hasMentionHistory: vi.fn(() => of(false)) },
        },
      ],
    });
    auth = TestBed.inject(AuthService);
    vi.mocked(TestBed.inject(SessionStorageService).load).mockReturnValue(
      of(null),
    );
    // Most sign-ins here are for an account this device does not store yet.
    vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
      of(null),
    );
  });

  describe('a sign-in that returns while saved accounts are still restoring', () => {
    const logout = vi.fn().mockResolvedValue({});

    function arrange() {
      createClientMock.mockReturnValue({
        loginRequest: vi.fn().mockResolvedValue({
          user_id: '@me:hs',
          device_id: 'NEW',
          access_token: 'new-tok',
        }),
        logout,
      } as never);
      const restored = new Subject<void>();
      const accounts = TestBed.inject(AccountRuntimeService);
      vi.mocked(accounts.whenRestored).mockReturnValue(restored);
      return { accounts, restored };
    }

    it('waits for them, then goes ahead', async () => {
      const { accounts, restored } = arrange();

      const signIn = firstValueFrom(auth.completeSsoLogin('https://hs', 'tok'));
      await vi.waitFor(() => expect(restored.observed).toBe(true));
      expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
      restored.next();

      await expect(signIn).resolves.toMatchObject({ kind: 'ready' });
      expect(logout).not.toHaveBeenCalled();
    });

    it('signs the new device out when the page is left meanwhile', async () => {
      const { accounts, restored } = arrange();

      const signIn = auth.completeSsoLogin('https://hs', 'tok').subscribe();
      await vi.waitFor(() => expect(restored.observed).toBe(true));
      signIn.unsubscribe();

      expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
      expect(logout).toHaveBeenCalledWith(true);
    });
  });

  describe('a sign-in that the account runtime refuses', () => {
    const logout = vi.fn().mockResolvedValue({});
    const refuse = (
      outcome:
        | {
            kind: 'failed';
            failure: 'homeserver-mismatch';
            storedBaseUrl: string;
          }
        | { kind: 'failed'; failure: 'account-already-stored' }
        | { kind: 'failed'; failure: 'unprotected-storage-declined' }
        | { kind: 'failed'; failure: 'transient-network' }
        | { kind: 'failed'; failure: 'local-state-unavailable' }
        | { kind: 'transition-in-progress' },
    ) =>
      vi
        .mocked(
          TestBed.inject(AccountRuntimeService).establishAuthenticatedAccount,
        )
        .mockReturnValue(
          of({
            ...outcome,
            accountId: '@me:hs',
            placement: 'active',
          } as AccountEstablishmentOutcome),
        );

    beforeEach(() => {
      createClientMock.mockReturnValue({
        loginRequest: vi.fn().mockResolvedValue({
          user_id: '@me:hs',
          device_id: 'NEW',
          access_token: 'new-tok',
        }),
        logout,
      } as never);
    });

    it.each([
      [
        'a homeserver mismatch',
        {
          kind: 'failed',
          failure: 'homeserver-mismatch',
          storedBaseUrl: 'https://stored.example',
        } as const,
      ],
      [
        'an already-stored account',
        { kind: 'failed', failure: 'account-already-stored' } as const,
      ],
      ['a transition in progress', { kind: 'transition-in-progress' } as const],
      [
        'a refusal to store it without a keychain',
        { kind: 'failed', failure: 'unprotected-storage-declined' } as const,
      ],
    ])('signs the new session out after %s', async (_case, outcome) => {
      refuse(outcome);

      const result = await firstValueFrom(
        auth.loginWithPassword('https://hs', '@me:hs', 'pw'),
      );

      expect(result.kind).toBe(outcome.kind);
      expect(createClientMock).toHaveBeenLastCalledWith({
        baseUrl: 'https://hs',
        accessToken: 'new-tok',
      });
      expect(logout).toHaveBeenCalledWith(true);
    });

    it('keeps a re-authenticated device signed in when the runtime is busy', async () => {
      refuse({ kind: 'transition-in-progress' });
      vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
        of({ baseUrl: 'https://hs', userId: '@me:hs', deviceId: 'NEW' }),
      );

      const result = await firstValueFrom(
        auth.loginWithPassword(
          'https://hs',
          '@me:hs',
          'pw',
          'add',
          'NEW',
          '@me:hs',
        ),
      );

      expect(result.kind).toBe('transition-in-progress');
      expect(logout).not.toHaveBeenCalled();
    });

    it('keeps an OIDC re-authenticated device when the runtime is busy', async () => {
      refuse({ kind: 'transition-in-progress' });
      vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
        of({ baseUrl: 'https://hs', userId: '@me:hs', deviceId: 'KEPT' }),
      );
      const oidc = TestBed.inject(OidcClientService);
      vi.mocked(oidc.completeGrant).mockReturnValue(
        of({
          homeserverUrl: 'https://hs',
          userId: '@me:hs',
          deviceId: 'KEPT',
          accessToken: 'atok',
          oidc: { issuer: 'https://op' },
        }) as never,
      );

      await firstValueFrom(
        auth.completeOidcLogin(
          'CODE',
          {
            baseUrl: 'https://hs',
            redirectUri: 'https://app/cb',
            clientId: 'c1',
            deviceId: 'KEPT',
            codeVerifier: 'v',
            issuer: 'https://op',
            authorizationEndpoint: 'https://op/authorize',
            tokenEndpoint: 'https://op/token',
          },
          'add',
          '@me:hs',
        ),
      );

      expect(oidc.revokeTokens).not.toHaveBeenCalled();
    });

    it('keeps a re-authenticated device when its stored record cannot be read', async () => {
      vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
        throwError(() => new Error('registry unreadable')),
      );

      await expect(
        firstValueFrom(
          auth.loginWithPassword(
            'https://hs',
            '@me:hs',
            'pw',
            'add',
            'NEW',
            '@me:hs',
          ),
        ),
      ).rejects.toThrow('registry unreadable');
      expect(logout).not.toHaveBeenCalled();
    });

    it('still signs out a refused sign-in that got a new device for a stored account', async () => {
      refuse({ kind: 'transition-in-progress' });
      vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
        of({ baseUrl: 'https://hs', userId: '@me:hs', deviceId: 'OLD' }),
      );
      vi.mocked(
        TestBed.inject(MatrixClientService).roomKeysBackedUp,
      ).mockReturnValue(of(true));

      await firstValueFrom(
        auth.loginWithPassword('https://hs', '@me:hs', 'pw'),
      );

      expect(createClientMock).toHaveBeenLastCalledWith({
        baseUrl: 'https://hs',
        accessToken: 'new-tok',
      });
      expect(logout).toHaveBeenCalledWith(true);
    });

    it('signs out a new session whose save failed', async () => {
      refuse({ kind: 'failed', failure: 'local-state-unavailable' });
      vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
        of(null),
      );

      await firstValueFrom(
        auth.loginWithPassword('https://hs', '@me:hs', 'pw'),
      );

      expect(createClientMock).toHaveBeenLastCalledWith({
        baseUrl: 'https://hs',
        accessToken: 'new-tok',
      });
      expect(logout).toHaveBeenCalledWith(true);
    });

    it('keeps a new session that was saved, whatever went wrong after', async () => {
      refuse({ kind: 'failed', failure: 'transient-network' });
      vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
        of({ baseUrl: 'https://hs', userId: '@me:hs', deviceId: 'NEW' }),
      );

      await firstValueFrom(
        auth.loginWithPassword('https://hs', '@me:hs', 'pw'),
      );

      expect(logout).not.toHaveBeenCalled();
    });

    describe('a save that throws', () => {
      const failure = new Error('secure store rejected');
      beforeEach(() => {
        vi.mocked(
          TestBed.inject(AccountRuntimeService).establishAuthenticatedAccount,
        ).mockReturnValue(throwError(() => failure));
      });

      it('signs out the new session and passes the error on', async () => {
        vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
          of(null),
        );

        await expect(
          firstValueFrom(auth.loginWithPassword('https://hs', '@me:hs', 'pw')),
        ).rejects.toBe(failure);

        expect(createClientMock).toHaveBeenLastCalledWith({
          baseUrl: 'https://hs',
          accessToken: 'new-tok',
        });
        expect(logout).toHaveBeenCalledExactlyOnceWith(true);
      });

      it('keeps a new session that was saved before the error', async () => {
        const record = vi.mocked(TestBed.inject(SessionStorageService).record);
        record.mockReturnValue(of(null));
        vi.mocked(
          TestBed.inject(AccountRuntimeService).establishAuthenticatedAccount,
        ).mockImplementation(() => {
          record.mockReturnValue(
            of({ baseUrl: 'https://hs', userId: '@me:hs', deviceId: 'NEW' }),
          );
          return throwError(() => failure);
        });

        await expect(
          firstValueFrom(auth.loginWithPassword('https://hs', '@me:hs', 'pw')),
        ).rejects.toBe(failure);

        expect(logout).not.toHaveBeenCalled();
      });

      it('keeps a re-authenticated device signed in', async () => {
        vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
          of(null),
        );

        await expect(
          firstValueFrom(
            auth.loginWithPassword(
              'https://hs',
              '@me:hs',
              'pw',
              'add',
              'NEW',
              '@me:hs',
            ),
          ),
        ).rejects.toBe(failure);

        expect(logout).not.toHaveBeenCalled();
      });
    });

    it('keeps a new session whose save failed when its record cannot be read', async () => {
      const record = vi.mocked(TestBed.inject(SessionStorageService).record);
      record.mockReturnValue(of(null));
      vi.mocked(
        TestBed.inject(AccountRuntimeService).establishAuthenticatedAccount,
      ).mockImplementation(() => {
        record.mockReturnValue(
          throwError(() => new Error('registry unreadable')),
        );
        return of({
          kind: 'failed',
          failure: 'local-state-unavailable',
          accountId: '@me:hs',
          placement: 'active',
        } as AccountEstablishmentOutcome);
      });

      await firstValueFrom(
        auth.loginWithPassword('https://hs', '@me:hs', 'pw'),
      );

      expect(record).toHaveBeenCalledTimes(3);
      expect(logout).not.toHaveBeenCalled();
    });

    it('revokes a refused OIDC session at its provider', async () => {
      refuse({
        kind: 'failed',
        failure: 'homeserver-mismatch',
        storedBaseUrl: 'https://stored.example',
      });
      const oidc = TestBed.inject(OidcClientService);
      const binding = { issuer: 'https://op' } as never;
      vi.mocked(oidc.completeGrant).mockReturnValue(
        of({
          homeserverUrl: 'https://hs',
          userId: '@me:hs',
          deviceId: 'NEW',
          accessToken: 'atok',
          refreshToken: 'rtok',
          oidc: binding,
        }) as never,
      );
      vi.mocked(oidc.revokeTokens).mockReturnValue(of(undefined));

      await firstValueFrom(
        auth.completeOidcLogin('CODE', {
          baseUrl: 'https://hs',
          redirectUri: 'https://app/cb',
          clientId: 'c1',
          deviceId: 'NEW',
          codeVerifier: 'v',
          issuer: 'https://op',
          authorizationEndpoint: 'https://op/authorize',
          tokenEndpoint: 'https://op/token',
        }),
      );

      expect(oidc.revokeTokens).toHaveBeenCalledWith('https://hs', binding, {
        accessToken: 'atok',
        refreshToken: 'rtok',
      });
    });
  });

  describe('a sign-in that reused a stored device', () => {
    const STORED = {
      baseUrl: 'https://hs',
      userId: '@me:hs',
      deviceId: 'DEV',
      cryptoPrefix: 'trinity-crypto:@me:hs:DEV',
    };
    const grant = {
      homeserverUrl: 'https://hs',
      userId: '@me:hs',
      deviceId: 'DEV',
      accessToken: 'atok',
      refreshToken: 'rtok',
      oidc: { issuer: 'https://op', clientId: 'c1' },
    };
    const context: OidcGrantContext = {
      baseUrl: 'https://hs',
      redirectUri: 'https://app/cb',
      clientId: 'c1',
      deviceId: 'DEV',
      codeVerifier: 'verifier',
      issuer: 'https://op',
      authorizationEndpoint: 'https://op/authorize',
      tokenEndpoint: 'https://op/token',
    };
    const hasKeys = { device_keys: { '@me:hs': { DEV: { keys: {} } } } };
    const noKeys = { device_keys: { '@me:hs': {} } };
    const downloadKeysForUsers = vi.fn();
    const logout = vi.fn().mockResolvedValue({});
    const loginRequest = vi.fn();

    /** A re-auth through the OAuth provider, for an account stored on `record`'s device. */
    function reauth(record: object | null = STORED) {
      createClientMock.mockReturnValue({
        downloadKeysForUsers,
        logout,
        loginRequest,
      } as never);
      vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
        of(record) as never,
      );
      const oidc = TestBed.inject(OidcClientService);
      vi.mocked(oidc.completeGrant).mockReturnValue(of(grant) as never);
      vi.mocked(oidc.revokeTokens).mockReturnValue(of(undefined));
      return firstValueFrom(
        auth.completeOidcLogin('CODE', context, 'add', '@me:hs'),
      );
    }

    beforeEach(() => {
      downloadKeysForUsers.mockReset();
      loginRequest.mockReset();
      logout.mockClear();
    });

    it('keeps the device when the server still has its keys', async () => {
      downloadKeysForUsers.mockResolvedValue(hasKeys);

      await expect(reauth()).resolves.toMatchObject({ kind: 'ready' });

      expect(createClientMock).toHaveBeenCalledWith({
        baseUrl: 'https://hs',
        accessToken: 'atok',
      });
      expect(downloadKeysForUsers).toHaveBeenCalledExactlyOnceWith(['@me:hs']);
      expect(
        TestBed.inject(AccountRuntimeService).establishAuthenticatedAccount,
      ).toHaveBeenCalledOnce();
      expect(
        TestBed.inject(OidcClientService).revokeTokens,
      ).not.toHaveBeenCalled();
    });

    it('reads another device of the account as this one having no keys', async () => {
      downloadKeysForUsers.mockResolvedValue({
        device_keys: { '@me:hs': { OTHER: { keys: {} } } },
      });

      await expect(reauth()).resolves.toMatchObject({
        kind: 'new-device-required',
      });
    });

    it('starts no client and saves no session when the device has no keys', async () => {
      downloadKeysForUsers.mockResolvedValue(noKeys);

      await reauth();

      expect(
        TestBed.inject(AccountRuntimeService).establishAuthenticatedAccount,
      ).not.toHaveBeenCalled();
      const matrix = TestBed.inject(MatrixClientService);
      expect(matrix.roomKeysBackedUp).not.toHaveBeenCalled();
      expect(
        TestBed.inject(UnprotectedStorageGate).allowed,
      ).not.toHaveBeenCalled();
    });

    it('revokes the tokens it just received when the device has no keys', async () => {
      downloadKeysForUsers.mockResolvedValue(noKeys);

      await reauth();

      expect(
        TestBed.inject(OidcClientService).revokeTokens,
      ).toHaveBeenCalledExactlyOnceWith('https://hs', grant.oidc, {
        accessToken: 'atok',
        refreshToken: 'rtok',
      });
    });

    it('signs a password session out when the device has no keys', async () => {
      downloadKeysForUsers.mockResolvedValue(noKeys);
      createClientMock.mockReturnValue({
        downloadKeysForUsers,
        logout,
        loginRequest,
      } as never);
      loginRequest.mockResolvedValue({
        user_id: '@me:hs',
        device_id: 'DEV',
        access_token: 'tok',
      });
      vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
        of(STORED) as never,
      );

      await expect(
        firstValueFrom(
          auth.loginWithPassword(
            'https://hs',
            '@me:hs',
            'pw',
            'add',
            'DEV',
            '@me:hs',
          ),
        ),
      ).resolves.toEqual({
        kind: 'new-device-required',
        accountId: '@me:hs',
      });

      expect(logout).toHaveBeenCalledWith(true);
    });

    it('sends the person to the new-device sign-in', async () => {
      downloadKeysForUsers.mockResolvedValue(noKeys);

      await expect(reauth()).resolves.toEqual({
        kind: 'new-device-required',
        accountId: '@me:hs',
      });
    });

    it('still sends the person on when the revocation never answers', async () => {
      downloadKeysForUsers.mockResolvedValue(noKeys);
      createClientMock.mockReturnValue({ downloadKeysForUsers } as never);
      vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
        of(STORED) as never,
      );
      const oidc = TestBed.inject(OidcClientService);
      vi.mocked(oidc.completeGrant).mockReturnValue(of(grant) as never);
      vi.mocked(oidc.revokeTokens).mockReturnValue(NEVER);

      await expect(
        firstValueFrom(
          auth.completeOidcLogin('CODE', context, 'add', '@me:hs'),
        ),
      ).resolves.toMatchObject({ kind: 'new-device-required' });
    });

    it.each([
      ['a network error', () => Promise.reject(new ConnectionError('offline'))],
      [
        'a refused request',
        () => Promise.reject(new HTTPError('Bad gateway', 502)),
      ],
      ['a body that is no object', () => Promise.resolve('<html>')],
      ['a body without device keys', () => Promise.resolve({})],
      [
        'a body without this account',
        () => Promise.resolve({ device_keys: {} }),
      ],
      [
        'a device list that is no map',
        () => Promise.resolve({ device_keys: { '@me:hs': [] } }),
      ],
      [
        'a device entry that is no object',
        () => Promise.resolve({ device_keys: { '@me:hs': { DEV: 'x' } } }),
      ],
    ])(
      'keeps the device when the check fails, after one retry: %s',
      async (_name, answer) => {
        downloadKeysForUsers.mockImplementation(answer);

        await expect(reauth()).resolves.toMatchObject({ kind: 'ready' });

        expect(downloadKeysForUsers).toHaveBeenCalledTimes(2);
        expect(
          TestBed.inject(OidcClientService).revokeTokens,
        ).not.toHaveBeenCalled();
      },
    );

    it('believes the retry when the first check failed', async () => {
      downloadKeysForUsers
        .mockRejectedValueOnce(new ConnectionError('offline'))
        .mockResolvedValueOnce(noKeys);

      await expect(reauth()).resolves.toMatchObject({
        kind: 'new-device-required',
      });
    });

    it('keeps the device when the check never answers', async () => {
      vi.useFakeTimers();
      try {
        downloadKeysForUsers.mockReturnValue(new Promise(() => undefined));

        const attempt = reauth();
        await vi.runAllTimersAsync();

        await expect(attempt).resolves.toMatchObject({ kind: 'ready' });
        expect(downloadKeysForUsers).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not check a sign-in that did not reuse a device', async () => {
      vi.mocked(
        TestBed.inject(MatrixClientService).roomKeysBackedUp,
      ).mockReturnValue(of(true));

      await reauth({ ...STORED, deviceId: 'OLD' });
      await reauth(null);

      expect(downloadKeysForUsers).not.toHaveBeenCalled();
    });

    it('leaves an account stored through another server to the save, which refuses it', async () => {
      await reauth({ ...STORED, baseUrl: 'https://other' });

      expect(downloadKeysForUsers).not.toHaveBeenCalled();
    });
  });

  describe('a sign-in that gets a new device for a stored account', () => {
    // Persisting the new device deletes the stored device's crypto store (session-storage
    // upsert). The stored account's live client is asked about key backup first.
    const newDevice = {
      user_id: '@me:hs',
      device_id: 'NEW',
      access_token: 'new-tok',
    };
    const logout = vi.fn().mockResolvedValue({});

    function arrange({
      backedUp,
      choice,
      storedDevice = 'OLD',
    }: {
      backedUp: boolean | null;
      choice: boolean;
      storedDevice?: string;
    }) {
      createClientMock.mockReturnValue({
        loginRequest: vi.fn().mockResolvedValue(newDevice),
        logout,
      } as never);
      const storage = TestBed.inject(SessionStorageService);
      vi.mocked(storage.record).mockReturnValue(
        of({
          baseUrl: 'https://hs',
          userId: '@me:hs',
          deviceId: storedDevice,
          cryptoPrefix: `trinity-crypto:@me:hs:${storedDevice}`,
        }),
      );
      const matrix = TestBed.inject(MatrixClientService);
      vi.mocked(matrix.roomKeysBackedUp).mockReturnValue(of(backedUp));
      const confirm = vi
        .spyOn(TestBed.inject(NEW_DEVICE_SIGN_IN), 'confirm')
        .mockReturnValue(of(choice));
      return {
        confirm,
        matrix,
        accounts: TestBed.inject(AccountRuntimeService),
      };
    }

    it('asks before the stored device is replaced, and Cancel keeps it', async () => {
      const { confirm, matrix, accounts } = arrange({
        backedUp: false,
        choice: false,
      });

      await expect(
        firstValueFrom(auth.loginWithPassword('https://hs', '@me:hs', 'pw')),
      ).rejects.toBeInstanceOf(NewDeviceSignInCancelledError);

      expect(matrix.roomKeysBackedUp).toHaveBeenCalledWith('@me:hs');
      expect(confirm).toHaveBeenCalledWith({
        userId: '@me:hs',
        roomKeysBackedUp: false,
      });
      // Nothing was persisted, so the stored record and its crypto store are untouched.
      expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
      // The device this sign-in created is signed out again.
      expect(createClientMock).toHaveBeenLastCalledWith({
        baseUrl: 'https://hs',
        accessToken: 'new-tok',
      });
      expect(logout).toHaveBeenCalledWith(true);
    });

    it('replaces the stored device only after the user agrees', async () => {
      const { confirm, accounts } = arrange({ backedUp: false, choice: true });

      await firstValueFrom(
        auth.loginWithPassword('https://hs', '@me:hs', 'pw'),
      );

      expect(accounts.establishAuthenticatedAccount).toHaveBeenCalledOnce();
      expect(confirm.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(accounts.establishAuthenticatedAccount).mock
          .invocationCallOrder[0],
      );
      expect(logout).not.toHaveBeenCalled();
    });

    it('does not ask about a stored account saved through another server', async () => {
      const { confirm, matrix, accounts } = arrange({
        backedUp: false,
        choice: false,
      });

      await firstValueFrom(
        auth.loginWithPassword('https://matrix.hs', '@me:hs', 'pw'),
      );

      // Saving refuses this sign-in and keeps the stored device, so there is nothing to
      // warn about: the refusal names the server the account is saved through.
      expect(matrix.roomKeysBackedUp).not.toHaveBeenCalled();
      expect(confirm).not.toHaveBeenCalled();
      expect(accounts.establishAuthenticatedAccount).toHaveBeenCalledOnce();
    });

    it('asks without a backup status when the stored account is not live', async () => {
      const { confirm } = arrange({ backedUp: null, choice: true });

      await firstValueFrom(
        auth.loginWithPassword('https://hs', '@me:hs', 'pw'),
      );

      expect(confirm).toHaveBeenCalledWith({
        userId: '@me:hs',
        roomKeysBackedUp: null,
      });
    });

    it('does not ask when key backup holds every room key', async () => {
      const { confirm, accounts } = arrange({ backedUp: true, choice: false });

      await firstValueFrom(
        auth.loginWithPassword('https://hs', '@me:hs', 'pw'),
      );

      expect(confirm).not.toHaveBeenCalled();
      expect(accounts.establishAuthenticatedAccount).toHaveBeenCalledOnce();
    });

    describe('with every key backed up and mention history at stake', () => {
      const withHistory = (choice: boolean) => {
        const test = arrange({ backedUp: true, choice });
        const hasMentionHistory = vi.mocked(
          TestBed.inject(ACCOUNT_LIFECYCLE_PORT).hasMentionHistory,
        );
        hasMentionHistory.mockReturnValue(of(true));
        return { ...test, hasMentionHistory };
      };

      it.each([['replace'], ['add']] as const)(
        'a %s sign-in asks first, and Cancel leaves everything alone',
        async (mode) => {
          const { confirm, accounts, hasMentionHistory } = withHistory(false);

          await expect(
            firstValueFrom(
              auth.loginWithPassword('https://hs', '@me:hs', 'pw', mode),
            ),
          ).rejects.toBeInstanceOf(NewDeviceSignInCancelledError);

          // True on an unread count: asking is the safe side, since this sign-in deletes it.
          expect(hasMentionHistory).toHaveBeenCalledExactlyOnceWith(
            '@me:hs',
            true,
          );
          expect(confirm).toHaveBeenCalledExactlyOnceWith({
            userId: '@me:hs',
            roomKeysBackedUp: true,
          });
          // Nothing saved, so nothing deletes; the device this sign-in made is signed out.
          expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
          expect(logout).toHaveBeenCalledWith(true);
        },
      );

      it('goes ahead only after the person agrees', async () => {
        const { confirm, accounts } = withHistory(true);

        await firstValueFrom(
          auth.loginWithPassword('https://hs', '@me:hs', 'pw'),
        );

        expect(confirm.mock.invocationCallOrder[0]).toBeLessThan(
          vi.mocked(accounts.establishAuthenticatedAccount).mock
            .invocationCallOrder[0] as number,
        );
      });

      it('adds no question to a re-auth, whose page has already said so', async () => {
        const { confirm, accounts, hasMentionHistory } = withHistory(false);

        await firstValueFrom(
          auth.loginWithPassword(
            'https://hs',
            '@me:hs',
            'pw',
            'add',
            undefined,
            '@me:hs',
          ),
        );

        expect(hasMentionHistory).not.toHaveBeenCalled();
        expect(confirm).not.toHaveBeenCalled();
        expect(accounts.establishAuthenticatedAccount).toHaveBeenCalledOnce();
      });

      it('reads the history only when backup would otherwise skip the question', async () => {
        const { hasMentionHistory, confirm } = withHistory(true);
        vi.mocked(
          TestBed.inject(MatrixClientService).roomKeysBackedUp,
        ).mockReturnValue(of(false));

        await firstValueFrom(
          auth.loginWithPassword('https://hs', '@me:hs', 'pw'),
        );

        expect(hasMentionHistory).not.toHaveBeenCalled();
        expect(confirm).toHaveBeenCalledExactlyOnceWith({
          userId: '@me:hs',
          roomKeysBackedUp: false,
        });
      });
    });

    it('does not ask when the sign-in kept the stored device (re-auth)', async () => {
      const { confirm, accounts } = arrange({
        backedUp: false,
        choice: false,
        storedDevice: 'NEW',
      });

      await firstValueFrom(
        auth.loginWithPassword('https://hs', '@me:hs', 'pw'),
      );

      expect(confirm).not.toHaveBeenCalled();
      expect(accounts.establishAuthenticatedAccount).toHaveBeenCalledOnce();
    });

    it('revokes a cancelled OIDC grant at the provider', async () => {
      const { accounts } = arrange({ backedUp: false, choice: false });
      const oidc = TestBed.inject(OidcClientService);
      const binding = {
        issuer: 'https://op',
        clientId: 'c1',
        redirectUri: 'https://app/cb',
      };
      vi.mocked(oidc.completeGrant).mockReturnValue(
        of({
          homeserverUrl: 'https://hs',
          userId: '@me:hs',
          deviceId: 'NEW',
          accessToken: 'atok',
          refreshToken: 'rtok',
          oidc: binding,
        }) as never,
      );
      vi.mocked(oidc.revokeTokens).mockReturnValue(of(undefined));

      await expect(
        firstValueFrom(
          auth.completeOidcLogin('CODE', {
            baseUrl: 'https://hs',
            redirectUri: 'https://app/cb',
            clientId: 'c1',
            deviceId: 'NEW',
            codeVerifier: 'v',
            issuer: 'https://op',
            authorizationEndpoint: 'https://op/authorize',
            tokenEndpoint: 'https://op/token',
          }),
        ),
      ).rejects.toBeInstanceOf(NewDeviceSignInCancelledError);

      expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
      expect(oidc.revokeTokens).toHaveBeenCalledWith('https://hs', binding, {
        accessToken: 'atok',
        refreshToken: 'rtok',
      });
    });

    it('keeps the stored device when the check itself fails', async () => {
      const { accounts } = arrange({ backedUp: false, choice: true });
      vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
        throwError(() => new Error('registry unreadable')),
      );

      await expect(
        firstValueFrom(auth.loginWithPassword('https://hs', '@me:hs', 'pw')),
      ).rejects.toThrow('registry unreadable');

      expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
      // The sign-in did not go ahead, so the device it created is signed out again.
      expect(logout).toHaveBeenCalledWith(true);
    });

    it('signs the new device out when the sign-in is abandoned mid-dialog', async () => {
      const { confirm, accounts } = arrange({ backedUp: false, choice: true });
      confirm.mockReturnValue(NEVER);

      const signIn = auth
        .loginWithPassword('https://hs', '@me:hs', 'pw')
        .subscribe();
      await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
      expect(logout).not.toHaveBeenCalled();
      signIn.unsubscribe(); // e.g. the login page is closed while the warning is open

      expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
      expect(logout).toHaveBeenCalledWith(true);
    });
  });
});
