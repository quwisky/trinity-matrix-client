import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

// Only the homeserver's answers are stubbed; `OAuth2` runs for real over a stubbed `fetch`.
vi.mock('matrix-js-sdk', async (importActual) => {
  const actual = await importActual<typeof import('matrix-js-sdk')>();
  return { ...actual, createClient: vi.fn() };
});

import {
  MatrixError,
  createClient,
  type ValidatedAuthMetadata,
} from 'matrix-js-sdk';
import {
  AccountRuntimeService,
  UnprotectedStorageGate,
} from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  SessionStorageService,
  type AccountRecord,
} from '@trinity/platform-native';
import { HostAuthenticationHandoffService } from '@trinity/runtime/host';
import { AdminSignInService } from './admin-sign-in.service';
import { AUTH_METADATA } from './auth-metadata.fixture';
import {
  AUTHENTICATION_HOMESERVER_DISCOVERY,
  type AuthenticationHomeserverDiscovery,
} from './homeserver-discovery.port';
import { NEW_DEVICE_SIGN_IN } from './new-device-sign-in.port';
import type { OidcGrantContext } from './oidc-client.service';
import { OidcStateStore } from './oidc-state.store';
import { SignInRedirectService } from './sign-in-redirect.service';

const ALICE = '@alice:one.example';
const HOMESERVER = 'https://matrix.one.example';
const REDIRECT_URI = 'https://app/sso-callback';
const TOKEN = {
  token_type: 'Bearer',
  access_token: 'access-tok',
  refresh_token: 'refresh-tok',
  expires_in: 300,
};
/** The stash written when the sign-in started. */
const context: OidcGrantContext = {
  baseUrl: HOMESERVER,
  redirectUri: REDIRECT_URI,
  clientId: 'client-123',
  deviceId: 'UNUSED',
  codeVerifier: 'verifier',
  issuer: AUTH_METADATA.issuer,
  authorizationEndpoint: AUTH_METADATA.authorization_endpoint,
  tokenEndpoint: AUTH_METADATA.token_endpoint,
  revocationEndpoint: AUTH_METADATA.revocation_endpoint,
};
/** The provider {@link ALICE} signed in with. */
const BINDING = {
  issuer: AUTH_METADATA.issuer,
  clientId: 'client-123',
  tokenEndpoint: AUTH_METADATA.token_endpoint,
  revocationEndpoint: AUTH_METADATA.revocation_endpoint,
};

const jsonResponse = (body: unknown, status = 200) => ({
  ok: status === 200,
  status,
  headers: new Headers(),
  json: async () => body,
});

describe('AdminSignInService', () => {
  const realFetch = globalThis.fetch;
  const getAuthMetadata = vi.fn<() => Promise<ValidatedAuthMetadata>>();
  const whoami =
    vi.fn<() => Promise<{ user_id: string; device_id?: string }>>();
  const redeem = vi.fn<() => Promise<unknown>>();
  const open = vi.fn((_request: { url: string }) =>
    of({ kind: 'completed' as const }),
  );
  /** What the well-known of a server name says. */
  const lookUp = vi.fn<AuthenticationHomeserverDiscovery['lookUp']>();
  /** Every POST, as its address and form. */
  let posts: { url: string; form: URLSearchParams }[];
  let service: AdminSignInService;

  beforeEach(() => {
    prefs.clear();
    posts = [];
    open.mockClear();
    lookUp.mockReset();
    getAuthMetadata.mockReset().mockResolvedValue(AUTH_METADATA);
    whoami.mockReset().mockResolvedValue({ user_id: ALICE });
    redeem.mockReset().mockResolvedValue(jsonResponse(TOKEN));
    vi.mocked(createClient).mockReturnValue({
      getAuthMetadata,
      whoami,
    } as never);
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        posts.push({ url, form: new URLSearchParams(String(init.body)) });
      }
      switch (url) {
        case AUTH_METADATA.registration_endpoint:
          return jsonResponse({ client_id: 'client-123' });
        case AUTH_METADATA.token_endpoint:
          return redeem();
        case AUTH_METADATA.revocation_endpoint:
          return jsonResponse({});
        default:
          return jsonResponse({}, 404);
      }
    });
    TestBed.configureTestingModule({
      providers: [
        MockProvider(AccountRuntimeService),
        MockProvider(UnprotectedStorageGate),
        MockProvider(MatrixClientService, {
          clientFor: vi.fn(() => ({ baseUrl: HOMESERVER }) as never),
        }),
        MockProvider(SessionStorageService),
        MockProvider(HostAuthenticationHandoffService, {
          deviceDisplayName: () => 'Trinity Chat',
          callback: () => ({ url: REDIRECT_URI, applicationType: 'web' }),
          open,
        }),
        {
          provide: AUTHENTICATION_HOMESERVER_DISCOVERY,
          useValue: { discover: vi.fn(), lookUp },
        },
        { provide: NEW_DEVICE_SIGN_IN, useValue: { confirm: vi.fn() } },
      ],
    });
    storeAccount({ oidc: BINDING });
    service = TestBed.inject(AdminSignInService);
  });

  afterEach(() => {
    vi.stubGlobal('fetch', realFetch);
  });

  function storeAccount(record: Partial<AccountRecord> | null): void {
    vi.mocked(TestBed.inject(SessionStorageService).record).mockReturnValue(
      of(record as AccountRecord | null),
    );
  }

  /** Which tokens were handed back to the provider, in order. */
  const revoked = () =>
    posts
      .filter(({ url }) => url === AUTH_METADATA.revocation_endpoint)
      .map(({ form }) => form.get('token_type_hint'));

  describe('find', () => {
    const find = () => firstValueFrom(service.find(ALICE));

    it('has another site confirmed even when the account signed in with it', async () => {
      expect(await find()).toEqual({
        accountId: ALICE,
        baseUrl: HOMESERVER,
        metadata: AUTH_METADATA,
        outside: { provider: 'op.example', homeserver: 'one.example' },
      });
    });

    it.each([
      [
        'another provider than the saved one',
        { oidc: { ...BINDING, issuer: 'https://before.example' } },
      ],
      ['no saved provider', {}],
      ['no saved account', null],
    ])('has another site confirmed with %s', async (_case, record) => {
      storeAccount(record);

      expect((await find()).outside).toEqual({
        provider: 'op.example',
        homeserver: 'one.example',
      });
    });

    describe("for a provider on the site of the account's server name", () => {
      const findFor = (accountId: string, baseUrl: string) => {
        vi.mocked(
          TestBed.inject(MatrixClientService).clientFor,
        ).mockReturnValue({ baseUrl } as never);
        return firstValueFrom(service.find(accountId));
      };

      it('needs no confirmation when the homeserver is there itself', async () => {
        const page = await findFor('@bob:op.example', 'https://op.example');

        expect(page.outside).toBeNull();
        expect(lookUp).not.toHaveBeenCalled();
      });

      it('needs no confirmation when that name leads to the homeserver', async () => {
        lookUp.mockReturnValue(
          of({ domain: 'op.example', baseUrl: 'https://matrix.op.example' }),
        );

        const page = await findFor(
          '@bob:op.example',
          'https://matrix.op.example/',
        );

        expect(page.outside).toBeNull();
        expect(lookUp).toHaveBeenCalledWith('@bob:op.example');
      });

      // The homeserver chose the ID, and may have taken a name that covers many sites.
      it.each([
        [
          'leads elsewhere',
          of({ domain: 'example', baseUrl: 'https://example' }),
        ],
        ['leads nowhere', throwError(() => new Error('no well-known'))],
      ])('has it confirmed when that name %s', async (_case, answer) => {
        lookUp.mockReturnValue(answer);

        const page = await findFor('@admin:example', 'https://evil.example');

        expect(page.outside).toEqual({
          provider: 'op.example',
          homeserver: 'evil.example',
        });
      });
    });

    it('takes the server from the saved account while it has no client', async () => {
      vi.mocked(TestBed.inject(MatrixClientService).clientFor).mockReturnValue(
        null,
      );
      storeAccount({ baseUrl: 'https://saved.example', oidc: BINDING });

      expect((await find()).baseUrl).toBe('https://saved.example');
    });

    it('fails for an account that is gone', async () => {
      vi.mocked(TestBed.inject(MatrixClientService).clientFor).mockReturnValue(
        null,
      );
      storeAccount(null);

      await expect(find()).rejects.toThrow('Account unavailable');
      expect(getAuthMetadata).not.toHaveBeenCalled();
    });

    it('fails for a server without a sign-in provider', async () => {
      getAuthMetadata.mockRejectedValue(
        new MatrixError({ errcode: 'M_UNRECOGNIZED' }, 404),
      );

      await expect(find()).rejects.toThrow('admin rights');
    });

    it("fails for a provider that isn't MAS", async () => {
      getAuthMetadata.mockResolvedValue({
        ...AUTH_METADATA,
        token_endpoint: 'https://op.example/_tuwunel/oidc/token',
      });

      await expect(find()).rejects.toThrow('admin rights');
    });

    it('refuses a provider reached over plain http', async () => {
      getAuthMetadata.mockResolvedValue({
        ...AUTH_METADATA,
        token_endpoint: 'http://op.example/oauth2/token',
      });

      await expect(find()).rejects.toMatchObject({
        messageKey: 'requestFailure.insecureProvider',
      });
    });
  });

  describe('open', () => {
    const page = {
      accountId: ALICE,
      baseUrl: HOMESERVER,
      metadata: AUTH_METADATA,
      outside: null,
    };
    const openPage = (returnPath: string) =>
      firstValueFrom(service.open(page, returnPath));
    const stash = () => TestBed.inject(OidcStateStore).peek();

    it('asks for admin rights and no device', async () => {
      await openPage('/server-admin/users');

      expect(open).toHaveBeenCalledOnce();
      const url = new URL(open.mock.calls[0][0].url);
      expect(url.searchParams.get('scope')).toBe(
        'urn:matrix:client:api:* urn:synapse:admin:* urn:mas:admin',
      );
    });

    it.each(['/server-admin/users', ''])(
      'remembers the account and the way back to "%s"',
      async (returnPath) => {
        await openPage(returnPath);

        expect(await stash()).toMatchObject({
          baseUrl: HOMESERVER,
          expectedUserId: ALICE,
          adminReturnPath: returnPath,
        });
      },
    );

    it('leaves no admin mark on an ordinary sign-in started afterwards', async () => {
      await openPage('/server-admin/users');

      await firstValueFrom(
        TestBed.inject(SignInRedirectService).startOidc({
          baseUrl: HOMESERVER,
          metadata: AUTH_METADATA,
          expectedUserId: null,
        }),
      );

      expect(await stash()).toMatchObject({
        expectedUserId: null,
        adminReturnPath: null,
      });
    });
  });

  describe('complete', () => {
    const complete = (change: Partial<OidcGrantContext> = {}) =>
      firstValueFrom(
        service.complete('code', { ...context, ...change }, ALICE),
      );

    it('brings back the access without a device, at the checked endpoints', async () => {
      expect(await complete()).toEqual({
        accountId: ALICE,
        homeserverUrl: HOMESERVER,
        accessToken: 'access-tok',
        refreshToken: 'refresh-tok',
        expiresAt: expect.any(Number),
        issuer: AUTH_METADATA.issuer,
        clientId: 'client-123',
        tokenEndpoint: AUTH_METADATA.token_endpoint,
        revocationEndpoint: AUTH_METADATA.revocation_endpoint,
      });
      expect(revoked()).toEqual([]);
      expect(prefs.size).toBe(0);
    });

    it('counts the expiry from before the request', async () => {
      let answeredAt = 0;
      redeem.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        answeredAt = Date.now();
        return jsonResponse(TOKEN);
      });
      const startedAt = Date.now();

      const { expiresAt } = await complete();

      expect(expiresAt).toBeGreaterThanOrEqual(startedAt + 300_000);
      expect(expiresAt).toBeLessThan(answeredAt + 300_000);
    });

    it('ends the access of somebody else', async () => {
      whoami.mockResolvedValue({ user_id: '@other:one.example' });

      await expect(complete()).rejects.toMatchObject({
        userId: '@other:one.example',
      });
      expect(revoked()).toEqual(['refresh_token', 'access_token']);
    });

    it('refuses the session of a device, which an ordinary sign-in brings', async () => {
      whoami.mockResolvedValue({ user_id: ALICE, device_id: 'DEVICE' });

      await expect(complete()).rejects.toMatchObject({
        messageKey: 'auth.ssoCallback.admin.failed',
      });
      expect(revoked()).toEqual(['refresh_token', 'access_token']);
    });

    it('ends the access when the server does not say whose it is', async () => {
      whoami.mockRejectedValue(new Error('homeserver unavailable'));

      await expect(complete()).rejects.toThrow('homeserver unavailable');
      expect(revoked()).toEqual(['refresh_token', 'access_token']);
    });

    it.each([
      ['another issuer', { issuer: 'https://other.example' }],
      [
        'another token endpoint',
        { token_endpoint: 'https://op.example/other/oauth2/token' },
      ],
    ])(
      'sends no code when the server now names %s',
      async (_case, metadata) => {
        getAuthMetadata.mockResolvedValue({ ...AUTH_METADATA, ...metadata });

        await expect(complete()).rejects.toThrow(/sign-in provider/);
        expect(posts).toEqual([]);
      },
    );

    it('sends no code when the callback names another issuer', async () => {
      await expect(complete({ iss: 'https://other.example' })).rejects.toThrow(
        /sign-in provider/,
      );
      expect(posts).toEqual([]);
    });
  });
});
