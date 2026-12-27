import { TestBed } from '@angular/core/testing';
import { MatrixError, createClient } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import { Subject, firstValueFrom, lastValueFrom, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RegistrationService } from './registration.service';
import { AUTHENTICATION_HOMESERVER_DISCOVERY } from './homeserver-discovery.port';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { MATRIX_REQUEST_TIMEOUT_MS } from '@trinity/data-access/matrix-client';
import { HostAuthenticationHandoffService } from '@trinity/runtime/host';
import {
  SessionStorageService,
  type AccountRecord,
} from '@trinity/platform-native';

vi.mock('matrix-js-sdk', async (importActual) => {
  const actual = await importActual<typeof import('matrix-js-sdk')>();
  return { ...actual, createClient: vi.fn() };
});

const createClientMock = vi.mocked(createClient);
const registered = {
  user_id: '@new:hs',
  device_id: 'DEVICE',
  access_token: 'access',
  refresh_token: 'refresh',
  expires_in_ms: 60_000,
};

function uia(
  stages: string[],
  extra: Record<string, unknown> = {},
): MatrixError {
  return new MatrixError(
    {
      session: 'uia-session',
      flows: [{ stages }],
      ...extra,
    },
    401,
  );
}

function client(overrides: Record<string, unknown> = {}) {
  return {
    isUsernameAvailable: vi.fn().mockResolvedValue(true),
    registerRequest: vi.fn(),
    requestRegisterEmailToken: vi.fn().mockResolvedValue({ sid: 'email-sid' }),
    generateClientSecret: vi.fn(() => 'client-secret'),
    getIdentityServerUrl: vi.fn(() => undefined),
    getFallbackAuthUrl: vi.fn(
      (stage: string, session: string) =>
        `https://hs/_matrix/client/v3/auth/${stage}/fallback/web?session=${session}`,
    ),
    ...overrides,
  };
}

describe('RegistrationService', () => {
  let service: RegistrationService;
  let accounts: AccountRuntimeService;
  /** The record saved on this device for `@new:hs`, as the account runtime left it. */
  let savedRecord: AccountRecord | null;
  let interactiveAuthLog: ReturnType<typeof vi.spyOn>;
  const lookUp = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    interactiveAuthLog = vi
      .spyOn(console, 'debug')
      .mockImplementation(() => {});
    savedRecord = null;
    lookUp.mockReturnValue(
      of({ domain: 'other-server', baseUrl: 'https://other-server' }),
    );
    TestBed.configureTestingModule({
      providers: [
        RegistrationService,
        { provide: AUTHENTICATION_HOMESERVER_DISCOVERY, useValue: { lookUp } },
        MockProvider(SessionStorageService, {
          record: vi.fn(() => of(savedRecord)),
        }),
        MockProvider(AccountRuntimeService, {
          establishAuthenticatedAccount: vi.fn(() =>
            of({
              kind: 'ready' as const,
              accountId: '@new:hs',
              placement: 'active' as const,
            }),
          ),
        }),
      ],
    });
    service = TestBed.inject(RegistrationService);
    accounts = TestBed.inject(AccountRuntimeService);
  });

  afterEach(() => {
    const calls = [...interactiveAuthLog.mock.calls];
    interactiveAuthLog.mockRestore();
    for (const args of calls) {
      expect(args).toHaveLength(2);
      if (args[0] === 'Active flow => %s') {
        expect(args[1]).toMatch(/^\{"stages":\[.*\]\}$/u);
      } else {
        expect(args[0]).toBe('Next stage: %s');
        expect(args[1]).toMatch(/^\S+$/u);
      }
    }
  });

  describe('registration availability', () => {
    it('uses the side-effect-free username endpoint and reports an open server', async () => {
      const matrixClient = client();
      createClientMock.mockReturnValue(matrixClient as never);

      await expect(
        firstValueFrom(service.getAvailability('https://hs')),
      ).resolves.toBe('open');

      expect(matrixClient.isUsernameAvailable).toHaveBeenCalledWith(
        expect.stringMatching(/^trinity[0-9a-f]{12}$/),
      );
      expect(matrixClient.registerRequest).not.toHaveBeenCalled();
    });

    it('distinguishes a closed server from an unavailable probe', async () => {
      const forbidden = client({
        isUsernameAvailable: vi
          .fn()
          .mockRejectedValue(new MatrixError({ errcode: 'M_FORBIDDEN' }, 403)),
      });
      createClientMock.mockReturnValue(forbidden as never);
      await expect(
        firstValueFrom(service.getAvailability('https://closed')),
      ).resolves.toBe('closed');

      const offline = client({
        isUsernameAvailable: vi.fn().mockRejectedValue(new Error('offline')),
      });
      createClientMock.mockReturnValue(offline as never);
      await expect(
        firstValueFrom(service.getAvailability('https://offline')),
      ).resolves.toBe('unknown');
    });

    it('gives up on a server that never answers', async () => {
      vi.useFakeTimers();
      try {
        createClientMock.mockReturnValue(
          client({
            isUsernameAvailable: () => new Promise(() => undefined),
          }) as never,
        );
        const availability = firstValueFrom(
          service.getAvailability('https://hs'),
        );
        await vi.advanceTimersByTimeAsync(MATRIX_REQUEST_TIMEOUT_MS);
        await expect(availability).resolves.toBe('unknown');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('does not ask for a refresh token, which only an OAuth session can use', async () => {
    // The SDK refreshes through an OAuth client only; with the flag a homeserver may issue
    // an expiring token, and the new account would be signed out when it expires.
    const registerRequest = vi.fn().mockResolvedValue(registered);
    createClientMock.mockReturnValue(client({ registerRequest }) as never);

    await firstValueFrom(
      service.begin('https://hs', '@New:hs', 'password', 'hs'),
    );

    expect(registerRequest.mock.calls[0][0]).not.toHaveProperty(
      'refresh_token',
    );
  });

  it('lets InteractiveAuth complete a dummy stage and establishes the session', async () => {
    const registerRequest = vi
      .fn()
      .mockRejectedValueOnce(uia(['m.login.dummy']))
      .mockResolvedValueOnce(registered);
    createClientMock.mockReturnValue(client({ registerRequest }) as never);

    await firstValueFrom(
      service.begin('https://hs', '@New:hs', 'password', 'hs'),
    );

    expect(registerRequest).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        username: 'New',
        password: 'password',
        auth: { type: 'm.login.dummy', session: 'uia-session' },
      }),
    );
    expect(accounts.establishAuthenticatedAccount).toHaveBeenCalledWith(
      expect.anything(),
      {
        placement: 'active',
        liveAccounts: 'keep',
        accountRecord: 'new',
        placementWanted: expect.any(Function),
      },
    );
  });

  it('chooses an in-app token flow over a shorter hosted fallback flow', async () => {
    const chosenFlows = [
      { stages: ['m.login.recaptcha'] },
      { stages: ['m.login.registration_token', 'm.login.dummy'] },
    ];
    const registerRequest = vi
      .fn()
      .mockRejectedValueOnce(
        new MatrixError({ session: 'uia-session', flows: chosenFlows }, 401),
      )
      .mockRejectedValueOnce(
        new MatrixError(
          {
            session: 'uia-session',
            flows: chosenFlows,
            completed: ['m.login.registration_token'],
          },
          401,
        ),
      )
      .mockResolvedValueOnce(registered);
    createClientMock.mockReturnValue(client({ registerRequest }) as never);

    const completion = firstValueFrom(
      service.begin('https://hs', 'new', 'password', 'hs'),
    );
    await vi.waitFor(() =>
      expect(service.stage().kind).toBe('registration-token'),
    );
    await firstValueFrom(service.submitRegistrationToken('token'));
    await completion;
  });

  it.each([
    'm.login.registration_token',
    'org.matrix.msc3231.login.registration_token',
  ])('submits the %s stage type returned by the server', async (authType) => {
    const registerRequest = vi
      .fn()
      .mockRejectedValueOnce(uia([authType]))
      .mockResolvedValueOnce(registered);
    createClientMock.mockReturnValue(client({ registerRequest }) as never);

    const completion = firstValueFrom(
      service.begin('https://hs', 'new', 'password', 'hs'),
    );
    await vi.waitFor(() =>
      expect(service.stage().kind).toBe('registration-token'),
    );

    await firstValueFrom(service.submitRegistrationToken(' invite-token '));
    await completion;
    expect(registerRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        auth: {
          type: authType,
          token: 'invite-token',
          session: 'uia-session',
        },
      }),
    );
  });

  it('repairs a partial 401 and moves from terms to hosted captcha fallback', async () => {
    const registerRequest = vi
      .fn()
      .mockRejectedValueOnce(
        uia(['m.login.terms', 'm.login.recaptcha'], {
          params: {
            'm.login.terms': {
              policies: {
                privacy: {
                  version: '1.0',
                  en: { name: 'Privacy policy', url: 'https://hs/privacy' },
                },
              },
            },
          },
        }),
      )
      // Later responses may omit params, but retain flow progress and the session.
      .mockRejectedValueOnce(
        new MatrixError(
          {
            session: 'uia-session',
            flows: [{ stages: ['m.login.terms', 'm.login.recaptcha'] }],
            completed: ['m.login.terms'],
          },
          401,
        ),
      )
      .mockResolvedValueOnce(registered);
    const matrixClient = client({ registerRequest });
    createClientMock.mockReturnValue(matrixClient as never);

    const completion = firstValueFrom(
      service.begin('https://hs', 'new', 'password', 'hs'),
    );
    await vi.waitFor(() => expect(service.stage().kind).toBe('terms'));

    await firstValueFrom(service.acceptTerms());
    await vi.waitFor(() => expect(service.stage().kind).toBe('fallback'));
    expect(service.stage()).toMatchObject({
      kind: 'fallback',
      authType: 'm.login.recaptcha',
    });
    expect(matrixClient.getFallbackAuthUrl).toHaveBeenCalledWith(
      'm.login.recaptcha',
      'uia-session',
    );

    await firstValueFrom(service.poll());
    await completion;
  });

  it('falls back for the whole terms stage when any required policy is malformed', async () => {
    const registerRequest = vi.fn().mockRejectedValue(
      uia(['m.login.terms'], {
        params: {
          'm.login.terms': {
            policies: {
              privacy: {
                version: '1.0',
                en: { name: 'Privacy policy', url: 'https://hs/privacy' },
              },
              unsafe: {
                version: '1.0',
                en: { name: 'Unsafe policy', url: 'javascript:alert(1)' },
              },
            },
          },
        },
      }),
    );
    const matrixClient = client({ registerRequest });
    createClientMock.mockReturnValue(matrixClient as never);

    const subscription = service
      .begin('https://hs', 'new', 'password', 'hs')
      .subscribe();
    await vi.waitFor(() => expect(service.stage().kind).toBe('fallback'));

    expect(service.stage()).toMatchObject({
      kind: 'fallback',
      authType: 'm.login.terms',
    });
    expect(matrixClient.getFallbackAuthUrl).toHaveBeenCalledWith(
      'm.login.terms',
      'uia-session',
    );
    subscription.unsubscribe();
  });

  it('collects email only when the chosen flow requires it, then polls its sid', async () => {
    const registerRequest = vi
      .fn()
      .mockRejectedValueOnce(uia(['m.login.email.identity']))
      .mockResolvedValueOnce(registered);
    const matrixClient = client({ registerRequest });
    createClientMock.mockReturnValue(matrixClient as never);

    const completion = firstValueFrom(
      service.begin('https://hs', 'new', 'password', 'hs'),
    );
    await vi.waitFor(() => expect(service.stage().kind).toBe('email-address'));

    service.provideEmail('new@example.org');
    await vi.waitFor(() =>
      expect(service.stage().kind).toBe('email-verification'),
    );
    expect(matrixClient.requestRegisterEmailToken).toHaveBeenCalledWith(
      'new@example.org',
      'client-secret',
      1,
    );

    await firstValueFrom(service.poll());
    await completion;
    expect(registerRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        auth: {
          type: 'm.login.email.identity',
          session: 'uia-session',
          threepid_creds: {
            sid: 'email-sid',
            client_secret: 'client-secret',
          },
        },
      }),
    );
  });

  it('retries local establishment without posting registration a second time', async () => {
    const registerRequest = vi
      .fn()
      .mockRejectedValueOnce(uia(['m.login.dummy']))
      .mockResolvedValueOnce(registered);
    createClientMock.mockReturnValue(client({ registerRequest }) as never);
    vi.mocked(accounts.establishAuthenticatedAccount)
      .mockReturnValueOnce(throwError(() => new Error('storage failed')))
      .mockReturnValueOnce(
        of({
          kind: 'ready',
          accountId: '@new:hs',
          placement: 'active',
        }),
      );

    await lastValueFrom(service.begin('https://hs', 'new', 'password', 'hs'), {
      defaultValue: undefined,
    });
    expect(service.stage()).toMatchObject({
      kind: 'session-error',
      userId: '@new:hs',
      retryable: true,
    });
    expect(registerRequest).toHaveBeenCalledTimes(2);

    await firstValueFrom(service.retryEstablishment());
    expect(registerRequest).toHaveBeenCalledTimes(2);
    expect(accounts.establishAuthenticatedAccount).toHaveBeenCalledTimes(2);
  });

  it('signs the created session out when registration is left after local setup failed', async () => {
    const logout = vi.fn().mockResolvedValue({});
    const registerRequest = vi.fn().mockResolvedValue(registered);
    createClientMock.mockReturnValue(
      client({ registerRequest, logout }) as never,
    );
    vi.mocked(accounts.establishAuthenticatedAccount).mockReturnValue(
      throwError(() => new Error('storage failed')),
    );
    await lastValueFrom(service.begin('https://hs', 'new', 'password', 'hs'), {
      defaultValue: undefined,
    });
    expect(service.stage()).toMatchObject({ kind: 'session-error' });

    service.cancel();

    expect(createClientMock).toHaveBeenLastCalledWith({
      baseUrl: 'https://hs',
      accessToken: 'access',
    });
    expect(logout).toHaveBeenCalledExactlyOnceWith(true);
    expect(service.stage().kind).toBe('idle');
  });

  it('keeps the session when left after local setup failed but the account was saved', async () => {
    const logout = vi.fn().mockResolvedValue({});
    const registerRequest = vi.fn().mockResolvedValue(registered);
    createClientMock.mockReturnValue(
      client({ registerRequest, logout }) as never,
    );
    vi.mocked(accounts.establishAuthenticatedAccount).mockReturnValue(
      throwError(() => new Error('start failed')),
    );
    await lastValueFrom(service.begin('https://hs', 'new', 'password', 'hs'), {
      defaultValue: undefined,
    });
    // The record was saved before the start failed: the next launch restores it.
    savedRecord = {
      baseUrl: 'https://hs',
      userId: '@new:hs',
      deviceId: 'DEVICE',
    } as AccountRecord;

    service.cancel();

    expect(logout).not.toHaveBeenCalled();
  });

  describe('leaving after a Retry', () => {
    const READY = {
      kind: 'ready',
      accountId: '@new:hs',
      placement: 'active',
    } as const;

    async function failedSetup() {
      const logout = vi.fn().mockResolvedValue({});
      const registerRequest = vi.fn().mockResolvedValue(registered);
      createClientMock.mockReturnValue(
        client({ registerRequest, logout }) as never,
      );
      vi.mocked(accounts.establishAuthenticatedAccount).mockReturnValueOnce(
        throwError(() => new Error('storage failed')),
      );
      await lastValueFrom(
        service.begin('https://hs', 'new', 'password', 'hs'),
        { defaultValue: undefined },
      );
      expect(service.stage()).toMatchObject({ kind: 'session-error' });
      return logout;
    }

    it('keeps the session a successful Retry started', async () => {
      const logout = await failedSetup();
      vi.mocked(accounts.establishAuthenticatedAccount).mockReturnValueOnce(
        of(READY),
      );

      await firstValueFrom(service.retryEstablishment());
      service.cancel();

      expect(logout).not.toHaveBeenCalled();
    });

    it('keeps the session when left while a Retry is still starting it', async () => {
      const logout = await failedSetup();
      const started = new Subject<typeof READY>();
      vi.mocked(accounts.establishAuthenticatedAccount).mockReturnValueOnce(
        started,
      );

      service.retryEstablishment().subscribe({ error: () => undefined });
      const intent = vi.mocked(accounts.establishAuthenticatedAccount).mock
        .lastCall?.[1];
      expect(intent?.placement === 'active' && intent.placementWanted?.()).toBe(
        true,
      );
      service.cancel();
      // Started, but not placed over the account the person uses now.
      expect(intent?.placement === 'active' && intent.placementWanted?.()).toBe(
        false,
      );
      savedRecord = {
        baseUrl: 'https://hs',
        userId: '@new:hs',
        deviceId: 'DEVICE',
      } as AccountRecord;
      started.next(READY);
      started.complete();

      expect(logout).not.toHaveBeenCalled();
    });

    it('lets a Retry finish when the page that started it goes away', async () => {
      await failedSetup();
      const started = new Subject<typeof READY>();
      vi.mocked(accounts.establishAuthenticatedAccount).mockReturnValueOnce(
        started,
      );

      service.retryEstablishment().subscribe().unsubscribe();
      service.cancel();

      expect(started.observed).toBe(true);
    });

    it('signs the session out when a Retry left mid-way saves nothing', async () => {
      const logout = await failedSetup();
      const started = new Subject<typeof READY>();
      vi.mocked(accounts.establishAuthenticatedAccount).mockReturnValueOnce(
        started,
      );

      service.retryEstablishment().subscribe().unsubscribe();
      service.cancel();
      expect(logout).not.toHaveBeenCalled();
      started.error(new Error('storage failed'));

      expect(logout).toHaveBeenCalledExactlyOnceWith(true);
    });
  });

  it('does not retry a registration response that omitted its login tokens', async () => {
    const registerRequest = vi.fn().mockResolvedValue({ user_id: '@new:hs' });
    createClientMock.mockReturnValue(client({ registerRequest }) as never);

    await lastValueFrom(service.begin('https://hs', 'new', 'password', 'hs'), {
      defaultValue: undefined,
    });

    expect(service.stage()).toEqual({
      kind: 'session-error',
      userId: '@new:hs',
      retryable: false,
    });
    expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
    expect(registerRequest).toHaveBeenCalledOnce();
  });

  it('rejects a registration response whose MXID does not match the target identity', async () => {
    const registerRequest = vi.fn().mockResolvedValue({
      ...registered,
      user_id: '@victim:other-server',
    });
    createClientMock.mockReturnValue(client({ registerRequest }) as never);

    await lastValueFrom(service.begin('https://hs', 'new', 'password', 'hs'), {
      defaultValue: undefined,
    });

    expect(service.stage()).toEqual({
      kind: 'session-error',
      userId: '@victim:other-server',
      retryable: false,
    });
    expect(service.error()).toEqual({
      kind: 'unsafe-session',
      reason: 'identity-mismatch',
    });
    expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
    expect(registerRequest).toHaveBeenCalledOnce();
  });

  it('accepts an account on the server name the entered base URL belongs to', async () => {
    const registerRequest = vi.fn().mockResolvedValue({
      ...registered,
      user_id: '@new:example.org',
    });
    createClientMock.mockReturnValue(client({ registerRequest }) as never);

    await lastValueFrom(
      service.begin(
        'https://matrix.example.org',
        'new',
        'password',
        'matrix.example.org',
      ),
      { defaultValue: undefined },
    );

    expect(service.error()).toBeNull();
    expect(accounts.establishAuthenticatedAccount).toHaveBeenCalledOnce();
  });

  it('lets a registration whose server could not be confirmed be retried', async () => {
    lookUp.mockReturnValue(throwError(() => new Error('offline')));
    const registerRequest = vi.fn().mockResolvedValue({
      ...registered,
      user_id: '@new:example.org',
    });
    createClientMock.mockReturnValue(client({ registerRequest }) as never);

    await lastValueFrom(service.begin('https://hs', 'new', 'password', 'hs'), {
      defaultValue: undefined,
    });

    expect(service.stage()).toEqual({
      kind: 'session-error',
      userId: '@new:example.org',
      retryable: true,
    });
    expect(service.error()).toEqual({
      kind: 'unacceptable-account',
      reason: 'unconfirmed',
      userId: '@new:example.org',
    });
    expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
  });

  it('accepts an account whose server names the entered base URL', async () => {
    lookUp.mockReturnValue(
      of({ domain: 'example.org', baseUrl: 'https://hs' }),
    );
    const registerRequest = vi.fn().mockResolvedValue({
      ...registered,
      user_id: '@new:example.org',
    });
    createClientMock.mockReturnValue(client({ registerRequest }) as never);

    await lastValueFrom(service.begin('https://hs', 'new', 'password', 'hs'), {
      defaultValue: undefined,
    });

    expect(lookUp).toHaveBeenCalledExactlyOnceWith('@new:example.org');
    expect(service.error()).toBeNull();
    expect(accounts.establishAuthenticatedAccount).toHaveBeenCalledOnce();
  });

  it('signs the created session out when left while its server is being confirmed', async () => {
    const found = new Subject<{ domain: string; baseUrl: string }>();
    lookUp.mockReturnValue(found);
    const logout = vi.fn().mockResolvedValue({});
    const registerRequest = vi.fn().mockResolvedValue({
      ...registered,
      user_id: '@new:example.org',
    });
    createClientMock.mockReturnValue(
      client({ registerRequest, logout }) as never,
    );
    service.begin('https://hs', 'new', 'password', 'hs').subscribe();
    await vi.waitFor(() => expect(lookUp).toHaveBeenCalled());

    service.cancel();

    expect(createClientMock).toHaveBeenLastCalledWith({
      baseUrl: 'https://hs',
      accessToken: 'access',
    });
    expect(logout).toHaveBeenCalledExactlyOnceWith(true);
    found.next({ domain: 'example.org', baseUrl: 'https://hs' });
    expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
  });

  it('keeps the session when left while it is being saved', async () => {
    const saving = new Subject<never>();
    const logout = vi.fn().mockResolvedValue({});
    const registerRequest = vi.fn().mockResolvedValue(registered);
    createClientMock.mockReturnValue(
      client({ registerRequest, logout }) as never,
    );
    vi.mocked(accounts.establishAuthenticatedAccount).mockReturnValue(saving);
    service.begin('https://hs', 'new', 'password', 'hs').subscribe();
    await vi.waitFor(() =>
      expect(accounts.establishAuthenticatedAccount).toHaveBeenCalled(),
    );

    service.cancel();

    expect(logout).not.toHaveBeenCalled();
  });

  it('rejects a registration response whose device id is not usable', async () => {
    const registerRequest = vi.fn().mockResolvedValue({
      ...registered,
      device_id: 'hs:DEVICE',
    });
    createClientMock.mockReturnValue(client({ registerRequest }) as never);

    await lastValueFrom(service.begin('https://hs', 'new', 'password', 'hs'), {
      defaultValue: undefined,
    });

    expect(service.stage()).toEqual({
      kind: 'session-error',
      userId: '@new:hs',
      retryable: false,
    });
    expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
  });

  it('signs the new session out when storing it without a keychain is declined', async () => {
    const logout = vi.fn().mockResolvedValue({});
    const registerRequest = vi.fn().mockResolvedValue(registered);
    createClientMock.mockReturnValue(
      client({ registerRequest, logout }) as never,
    );
    vi.mocked(accounts.establishAuthenticatedAccount).mockReturnValue(
      of({
        kind: 'failed',
        failure: 'unprotected-storage-declined',
        accountId: '@new:hs',
        placement: 'active',
      }),
    );

    await lastValueFrom(service.begin('https://hs', 'new', 'password', 'hs'), {
      defaultValue: undefined,
    });

    expect(createClientMock).toHaveBeenLastCalledWith({
      baseUrl: 'https://hs',
      accessToken: 'access',
    });
    expect(logout).toHaveBeenCalledWith(true);
    // The session is gone, so retrying local setup with it cannot work.
    expect(service.stage()).toEqual({
      kind: 'session-error',
      userId: '@new:hs',
      retryable: false,
    });
    expect(service.error()).toEqual({ kind: 'nothing-stored' });
  });

  it('refuses to overwrite an account already stored under the returned MXID', async () => {
    const registerRequest = vi.fn().mockResolvedValue(registered);
    createClientMock.mockReturnValue(client({ registerRequest }) as never);
    vi.mocked(accounts.establishAuthenticatedAccount).mockReturnValue(
      of({
        kind: 'failed',
        failure: 'account-already-stored',
        accountId: '@new:hs',
        placement: 'active',
      }),
    );

    await lastValueFrom(service.begin('https://hs', 'new', 'password', 'hs'), {
      defaultValue: undefined,
    });

    expect(service.stage()).toEqual({
      kind: 'session-error',
      userId: '@new:hs',
      retryable: false,
    });
    expect(service.error()).toEqual({ kind: 'replace-refused' });
    expect(registerRequest).toHaveBeenCalledOnce();
  });

  it('fails clearly when the UIA response is malformed', async () => {
    const registerRequest = vi
      .fn()
      .mockRejectedValue(new MatrixError({ flows: [] }, 401));
    createClientMock.mockReturnValue(client({ registerRequest }) as never);

    await lastValueFrom(service.begin('https://hs', 'new', 'password', 'hs'), {
      defaultValue: undefined,
    });

    expect(service.stage().kind).toBe('credentials');
    // The challenge is malformed, so there is no step for the person to correct.
    expect(service.error()).toEqual({ kind: 'failed' });
  });

  it('ignores a registration response that arrives after cancel', async () => {
    let resolve!: (response: typeof registered) => void;
    const held = new Promise<typeof registered>((r) => (resolve = r));
    const registerRequest = vi.fn().mockReturnValue(held);
    createClientMock.mockReturnValue(client({ registerRequest }) as never);
    const completed = lastValueFrom(
      service.begin('https://hs', 'new', 'password', 'hs'),
      { defaultValue: undefined },
    );

    service.cancel();
    resolve(registered);
    await completed;

    expect(service.stage().kind).toBe('idle');
    expect(service.busy()).toBe(false);
    expect(service.error()).toBeNull();
    expect(registerRequest).toHaveBeenCalledOnce();
    expect(accounts.establishAuthenticatedAccount).not.toHaveBeenCalled();
  });

  it('names the registered device after the host app', async () => {
    vi.spyOn(
      TestBed.inject(HostAuthenticationHandoffService),
      'deviceDisplayName',
    ).mockReturnValue('Trinity Next');
    const matrixClient = client({
      registerRequest: vi
        .fn()
        .mockRejectedValue(new MatrixError({ errcode: 'M_FORBIDDEN' }, 403)),
    });
    createClientMock.mockReturnValue(matrixClient as never);

    service
      .begin('https://hs', 'alice', 'not-a-real-password', 'hs')
      .subscribe({ error: () => undefined });

    await vi.waitFor(() =>
      expect(matrixClient.registerRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          initial_device_display_name: 'Trinity Next',
        }),
      ),
    );
  });

  it('shows an error instead of registering when the host cannot name the device', () => {
    vi.spyOn(
      TestBed.inject(HostAuthenticationHandoffService),
      'deviceDisplayName',
    ).mockImplementation(() => {
      throw new Error('The desktop shell did not report its app identity.');
    });
    const matrixClient = client({ registerRequest: vi.fn() });
    createClientMock.mockReturnValue(matrixClient as never);
    const error = vi.fn();
    const complete = vi.fn();

    service
      .begin('https://hs', 'alice', 'not-a-real-password', 'hs')
      .subscribe({ error, complete });

    expect(error).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledOnce();
    expect(service.error()).toEqual({ kind: 'failed' });
    expect(service.stage().kind).toBe('credentials');
    expect(service.busy()).toBe(false);
    expect(matrixClient.registerRequest).not.toHaveBeenCalled();
  });
});
