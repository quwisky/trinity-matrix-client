import { Location } from '@angular/common';
import { Component, signal } from '@angular/core';
import { Router, RouterOutlet, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { TestBed } from '@angular/core/testing';
import {
  ADMIN_ACCESS_RECEIVER,
  AdminSignInService,
  AuthService,
  OidcStateStore,
  SignInRedirectService,
  SignInTimedOutError,
  SignedInAsOtherError,
  SsoStateStore,
  type OidcStateStash,
} from '@trinity/data-access/auth';
import { TrnSurfaceService } from '@trinity/components/overlay';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, screen } from '@trinity/testing';
import type { AdminGrant } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { NEVER, Subject, of, throwError, type Observable } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SsoCallbackPage } from './sso-callback.page';

const ALICE = '@alice:one.example';
const USERS = '/admin/users?account=@alice:one.example';
const ANSWER = '/sso-callback?code=CODE&state=STATE';

const GRANT: AdminGrant = {
  accountId: ALICE,
  homeserverUrl: 'https://matrix.one.example',
  accessToken: 'access',
  issuer: 'https://op.example/',
  clientId: 'CLIENT',
  tokenEndpoint: 'https://op.example/oauth2/token',
};
const STASH: OidcStateStash = {
  state: 'STATE',
  baseUrl: 'https://matrix.one.example',
  redirectUri: 'https://app/sso-callback',
  issuer: 'https://op.example/',
  authorizationEndpoint: 'https://op.example/authorize',
  tokenEndpoint: 'https://op.example/oauth2/token',
  revocationEndpoint: 'https://op.example/oauth2/revoke',
  clientId: 'CLIENT',
  deviceId: 'UNUSED',
  codeVerifier: 'VERIFIER',
  expectedUserId: ALICE,
  adminReturnPath: 'users',
};

@Component({ selector: 'trn-other-page', template: '' })
class OtherPage {}

@Component({
  selector: 'trn-admin-page',
  imports: [RouterOutlet],
  template: '<router-outlet />',
})
class AdminPage {}

describe('an admin sign-in that comes back', () => {
  const complete = vi.fn<(...args: unknown[]) => Observable<AdminGrant>>();
  const begin = vi.fn<(grant: AdminGrant) => void>();
  const completeOidcLogin = vi.fn(() => NEVER);
  const forgetOidcClientId = vi.fn(() => of(undefined));
  const clear = vi.fn(async () => undefined);
  const hasOpen = vi.fn(() => false);
  let harness: RouterTestingHarness;

  beforeEach(() => {
    vi.clearAllMocks();
    complete.mockReturnValue(of(GRANT));
    hasOpen.mockReturnValue(false);
  });

  async function open(
    url: string,
    stash: Partial<OidcStateStash> = {},
  ): Promise<void> {
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(['common', 'auth']),
        provideRouter([
          { path: 'sso-callback', component: SsoCallbackPage },
          {
            path: 'admin',
            component: AdminPage,
            children: [{ path: '**', component: OtherPage }],
          },
          { path: 'rooms', component: OtherPage },
        ]),
        MockProvider(AuthService, { completeOidcLogin, forgetOidcClientId }),
        MockProvider(AdminSignInService, { complete }),
        { provide: ADMIN_ACCESS_RECEIVER, useValue: { begin } },
        MockProvider(MatrixClientService, {
          activeUserId: signal(ALICE),
          reauthTargets: signal([]),
        }),
        MockProvider(TrnSurfaceService, { hasOpen }),
        MockProvider(SsoStateStore),
        MockProvider(OidcStateStore, {
          peek: async () => ({ ...STASH, ...stash }),
          clear,
        }),
        MockProvider(SignInRedirectService, { callbackIsDeepLink: () => true }),
      ],
    });
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    await settle();
  }

  /** The page's own chain of promises is not one that stability waits for. */
  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve));
    await harness.fixture.whenStable();
  }

  const address = () => TestBed.inject(Router).url;
  const status = () =>
    screen.getByTestId('sso-callback-status').textContent?.trim();

  async function expectWayBack(): Promise<void> {
    fireEvent.click(
      screen.getByRole('button', { name: 'Back to server admin' }),
    );
    await settle();
    expect(address()).toBe(USERS);
  }

  it('hands over the access and returns to the page it was started from', async () => {
    await open(`${ANSWER}&iss=https:%2F%2Fop.example%2F`);

    expect(complete).toHaveBeenCalledExactlyOnceWith(
      'CODE',
      {
        baseUrl: 'https://matrix.one.example',
        redirectUri: 'https://app/sso-callback',
        clientId: 'CLIENT',
        deviceId: 'UNUSED',
        codeVerifier: 'VERIFIER',
        issuer: 'https://op.example/',
        authorizationEndpoint: 'https://op.example/authorize',
        tokenEndpoint: 'https://op.example/oauth2/token',
        revocationEndpoint: 'https://op.example/oauth2/revoke',
        iss: 'https://op.example/',
      },
      ALICE,
    );
    expect(begin).toHaveBeenCalledExactlyOnceWith(GRANT);
    expect(clear).toHaveBeenCalledOnce();
    expect(completeOidcLogin).not.toHaveBeenCalled();
    expect(address()).toBe(USERS);
  });

  it.each([
    ['', '/admin?account=@alice:one.example'],
    ['users/QGI/rooms', '/admin/users/QGI/rooms?account=@alice:one.example'],
  ])('returns to "%s" at %s', async (adminReturnPath, expected) => {
    await open(ANSWER, { adminReturnPath });

    expect(begin).toHaveBeenCalledOnce();
    expect(address()).toBe(expected);
  });

  it('says what it is doing while the access is on its way', async () => {
    complete.mockReturnValue(NEVER);

    await open(ANSWER);

    expect(status()).toBe('Getting admin access…');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([
    ['&error_description=Not%20today', 'Not today'],
    ['', "Your server's sign-in page didn't give Trinity Chat admin access."],
  ])(
    'explains a refusal by the sign-in page (%s)',
    async (description, reason) => {
      await open(`/sso-callback?error=access_denied&state=STATE${description}`);

      expect(status()).toBe("Couldn't get admin access");
      expect(screen.getByRole('alert').textContent?.trim()).toBe(reason);
      expect(complete).not.toHaveBeenCalled();
      expect(completeOidcLogin).not.toHaveBeenCalled();
      await expectWayBack();
    },
  );

  it('names both accounts when somebody else signed in', async () => {
    complete.mockReturnValue(
      throwError(() => new SignedInAsOtherError('@other:one.example')),
    );

    await open(ANSWER);

    expect(status()).toBe("Couldn't get admin access");
    expect(screen.getByRole('alert').textContent?.trim()).toBe(
      'You signed in as @other:one.example. Sign in as @alice:one.example to manage this server.',
    );
    expect(begin).not.toHaveBeenCalled();
    expect(completeOidcLogin).not.toHaveBeenCalled();
    await expectWayBack();
  });

  it('gives the usual reason for a lost connection', async () => {
    complete.mockReturnValue(throwError(() => new Error('Failed to fetch')));

    await open(ANSWER);

    expect(status()).toBe("Couldn't get admin access");
    expect(screen.getByRole('alert').textContent?.trim()).toBe(
      'Failed to fetch',
    );
    expect(forgetOidcClientId).not.toHaveBeenCalled();
    expect(completeOidcLogin).not.toHaveBeenCalled();
    await expectWayBack();
  });

  it('does not speak of a new device when the server never answers', async () => {
    complete.mockReturnValue(throwError(() => new SignInTimedOutError()));

    await open(ANSWER);

    expect(screen.getByRole('alert').textContent?.trim()).toBe(
      "Your server's sign-in page didn't give Trinity Chat admin access.",
    );
  });

  it('names the page after what it is doing, then after the failure', async () => {
    const exchange = new Subject<AdminGrant>();
    complete.mockReturnValue(exchange);
    await open(ANSWER);
    const heading = () =>
      screen.getByRole('heading', { level: 1 }).textContent?.trim();
    expect(heading()).toBe('Getting admin access…');

    exchange.error(new Error('Failed to fetch'));
    await settle();

    expect(heading()).toBe("Couldn't get admin access");
  });

  it('forgets a registration the provider no longer knows', async () => {
    complete.mockReturnValue(
      throwError(() => new Error('invalid_client: unknown client')),
    );

    await open(ANSWER);

    expect(forgetOidcClientId).toHaveBeenCalledExactlyOnceWith(
      'https://matrix.one.example',
      'https://op.example/',
    );
    expect(completeOidcLogin).not.toHaveBeenCalled();
  });

  it.each(['expectedUserId', 'codeVerifier'] as const)(
    'sends no code without the %s it was started with',
    async (field) => {
      await open(ANSWER, { [field]: null });

      expect(status()).toBe("Couldn't get admin access");
      expect(screen.getByRole('alert').textContent?.trim()).toBe(
        'The sign-in took too long. Please try again.',
      );
      expect(complete).not.toHaveBeenCalled();
      expect(completeOidcLogin).not.toHaveBeenCalled();
    },
  );

  it('changes nothing for an answer with another state', async () => {
    await open('/sso-callback?code=CODE&state=FORGED');

    expect(clear).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
    expect(completeOidcLogin).not.toHaveBeenCalled();
    expect(address()).toMatch(/^\/sso-callback/);
  });

  describe('in an app that stayed open meanwhile', () => {
    /** The answer comes as a link to an app that shows `url`. */
    async function openFrom(url: string): Promise<Location> {
      await open(url);
      const location = TestBed.inject(Location);
      TestBed.inject(Router).setUpLocationChangeListener();
      vi.spyOn(location, 'back');
      await harness.navigateByUrl(ANSWER);
      await settle();
      await settle();
      return location;
    }

    it('steps back to the page it was started from, which still knows its place', async () => {
      const location = await openFrom(USERS);

      expect(location.back).toHaveBeenCalledOnce();
      expect(address()).toBe(USERS);
      expect(begin).toHaveBeenCalledExactlyOnceWith(GRANT);
    });

    it('opens that page below an open dialog, which a step back would close instead', async () => {
      hasOpen.mockReturnValue(true);
      const location = await openFrom(USERS);

      expect(location.back).not.toHaveBeenCalled();
      expect(address()).toBe(USERS);
    });

    it('steps back once for two presses of the button', async () => {
      complete.mockReturnValue(throwError(() => new Error('Failed to fetch')));
      const location = await openFrom(USERS);
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');
      const button = screen.getByRole('button', {
        name: 'Back to server admin',
      });

      fireEvent.click(button);
      fireEvent.click(button);
      await settle();

      expect(location.back).toHaveBeenCalledOnce();
      // Replacing the entry would lose what lies beneath it.
      expect(navigate).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ replaceUrl: true }),
      );
      expect(address()).toBe(USERS);
    });

    it('opens that page when another one is shown by then', async () => {
      const location = await openFrom('/rooms');

      expect(location.back).not.toHaveBeenCalled();
      expect(address()).toBe(USERS);
    });
  });

  it('leaves an ordinary sign-in of the same account to the ordinary path', async () => {
    await open(ANSWER, { adminReturnPath: null });

    expect(completeOidcLogin).toHaveBeenCalledExactlyOnceWith(
      'CODE',
      expect.objectContaining({ codeVerifier: 'VERIFIER' }),
      ALICE,
    );
    expect(complete).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
  });

  it('still begins the access when the page was left meanwhile, and stays away', async () => {
    const exchange = new Subject<AdminGrant>();
    complete.mockReturnValue(exchange);
    await open(ANSWER);
    await harness.navigateByUrl('/rooms');

    exchange.next(GRANT);
    await settle();

    expect(begin).toHaveBeenCalledExactlyOnceWith(GRANT);
    expect(address()).toBe('/rooms');
  });
});
