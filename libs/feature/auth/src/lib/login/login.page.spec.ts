import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ReauthAccountMismatchError,
  UnacceptableAccountError,
  AuthService,
  NewDeviceSignInCancelledError,
  QrSignInAvailability,
  QrSignInService,
  RegistrationService,
  UnprotectedStorageDeclinedError,
} from '@trinity/data-access/auth';
import { TranslocoService } from '@jsverse/transloco';
import { fireEvent, screen } from '@trinity/testing';
import { NEVER, Subject, of, throwError, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { READY_OUTCOME, renderLogin } from './login-page.spec-harness';

const platform = vi.hoisted(() => ({ android: false }));
const nativeKey = vi.hoisted(() => ({
  lost: null as null | (() => Promise<boolean>),
}));
vi.mock('@trinity/platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trinity/platform-native')>()),
  isNativeAndroid: () => platform.android,
  nativeCryptoHost: async () =>
    nativeKey.lost ? { keyLost: nativeKey.lost } : null,
}));
import { ConnectionError, KeyedError, MatrixError } from '@trinity/util/matrix';

describe('LoginPage', () => {
  it('renders the homeserver through the public field contract', async () => {
    const { fixture } = await renderLogin(
      {} as unknown as Partial<AuthService>,
    );
    const root = fixture.nativeElement as HTMLElement;
    const field = root.querySelector('trn-field');
    const label = field?.querySelector('label');
    const input = field?.querySelector('input');

    expect(label?.htmlFor).toBe('homeserver');
    expect(input?.id).toBe('homeserver');
    expect(label?.textContent?.trim()).toBe('Homeserver');
    expect(label?.getAttribute('data-emphasis')).toBe('strong');
  });

  it('reveals the password from a toggle inside the password field', async () => {
    const { fixture, cmp } = await renderLogin(
      {} as unknown as Partial<AuthService>,
    );
    cmp.baseUrl.set('https://hs.example');
    cmp.passwordSupported.set(true);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const input = root.querySelector<HTMLInputElement>('#password');
    const toggle = root.querySelector<HTMLButtonElement>(
      'trn-password-input button',
    );

    expect(input?.parentElement?.localName).toBe('trn-password-input');
    expect(input?.type).toBe('password');
    expect(toggle?.getAttribute('aria-label')).toBe('Show password');

    fireEvent.click(toggle as HTMLButtonElement);
    fixture.detectChanges();

    expect(input?.type).toBe('text');
    expect(toggle?.getAttribute('aria-label')).toBe('Hide password');
    expect(toggle?.getAttribute('aria-pressed')).toBe('true');
  });

  it('renders its page title as the first and only heading', async () => {
    const { fixture } = await renderLogin(
      {} as unknown as Partial<AuthService>,
    );
    const root = fixture.nativeElement as HTMLElement;
    const outline = Array.from(
      root.querySelectorAll<HTMLHeadingElement>('h1, h2, h3, h4, h5, h6'),
    ).map((heading) => ({
      level: Number(heading.tagName.slice(1)),
      text: heading.textContent?.trim(),
    }));

    expect(outline).toEqual([{ level: 1, text: 'Sign in to Trinity Chat' }]);
  });

  it('discovers the homeserver and surfaces its login flows', async () => {
    const { cmp } = await renderLogin({
      discoverHomeserver: vi.fn(() => of('https://hs.example')),
      getSupportedFlows: vi.fn(() => of(['m.login.password', 'm.login.sso'])),
      getDelegatedAuthConfig: vi.fn(() => of(null)),
    } as unknown as Partial<AuthService>);

    cmp.discover();

    expect(cmp.baseUrl()).toBe('https://hs.example');
    expect(cmp.passwordSupported()).toBe(true);
    expect(cmp.ssoSupported()).toBe(true);
    expect(cmp.oidcSupported()).toBe(false);
  });

  it('names the sign-in button in the active language', async () => {
    const { fixture, cmp } = await renderLogin({
      discoverHomeserver: vi.fn(() => of('https://hs.example')),
      getSupportedFlows: vi.fn(() => of(['m.login.password'])),
      getDelegatedAuthConfig: vi.fn(() => of(null)),
    } as unknown as Partial<AuthService>);
    cmp.discover();
    await fixture.whenStable();
    const transloco = TestBed.inject(TranslocoService);
    const english = transloco.getTranslation('auth/en');

    transloco.setAvailableLangs(['en', 'de']);
    transloco.setTranslation(transloco.getTranslation('en'), 'de');
    transloco.setTranslation(
      { ...english, login: { ...english['login'], signIn: 'Anmelden' } },
      'auth/de',
    );
    transloco.setActiveLang('de');
    await fixture.whenStable();

    expect(screen.getByRole('button', { name: 'Anmelden' })).toBeTruthy();
  });

  it('does not start a second discovery when Continue is pressed while one is running', async () => {
    const discoverHomeserver = vi.fn(() => NEVER);
    const { fixture } = await renderLogin({
      discoverHomeserver,
    } as unknown as Partial<AuthService>);
    const button = (
      fixture.nativeElement as HTMLElement
    ).querySelector<HTMLButtonElement>('.login-card__submit');

    button?.click();
    fixture.detectChanges();
    button?.click();

    expect(discoverHomeserver).toHaveBeenCalledTimes(1);
  });

  it('shows legacy registration only after its side-effect-free probe reports open', async () => {
    const getAvailability = vi.fn(() => of('open' as const));
    const { fixture, cmp } = await renderLogin({
      discoverHomeserver: vi.fn(() => of('https://hs.example')),
      getSupportedFlows: vi.fn(() => of(['m.login.password'])),
      getDelegatedAuthConfig: vi.fn(() => of(null)),
    } as unknown as Partial<AuthService>);
    vi.mocked(
      TestBed.inject(RegistrationService).getAvailability,
    ).mockImplementation(getAvailability);

    cmp.discover();
    await fixture.whenStable();

    expect(getAvailability).toHaveBeenCalledWith('https://hs.example');
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="password-register"]',
      ),
    ).not.toBeNull();
  });

  it('does not probe legacy registration when delegated OIDC owns signup', async () => {
    const { cmp } = await renderLogin({
      discoverHomeserver: vi.fn(() => of('https://hs.example')),
      getSupportedFlows: vi.fn(() => of(['m.login.password'])),
      getDelegatedAuthConfig: vi.fn(() => of({ issuer: 'https://op' })),
    } as unknown as Partial<AuthService>);
    const getAvailability = vi.mocked(
      TestBed.inject(RegistrationService).getAvailability,
    );

    cmp.discover();

    expect(getAvailability).not.toHaveBeenCalled();
    expect(cmp.registrationAvailability()).toBe('unknown');
  });

  it('adds an account when someone already signed in opens plain /login', async () => {
    const loginWithPassword = vi.fn(() => of(READY_OUTCOME));
    const { cmp, fixture } = await renderLogin(
      {
        getSupportedFlows: vi.fn(() => of(['m.login.password'])),
        getDelegatedAuthConfig: vi.fn(() => of(null)),
        loginWithPassword,
      } as unknown as Partial<AuthService>,
      { liveAccount: true },
    );
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();

    cmp.discover();
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(loginWithPassword).toHaveBeenCalledWith(
      'https://matrix.org',
      '',
      '',
      undefined,
      undefined,
      'matrix.org',
    );
  });

  it('carries the selected homeserver and add-account mode into registration', async () => {
    const { cmp, router } = await renderLogin(
      {} as unknown as Partial<AuthService>,
      { add: true },
    );
    cmp.registrationAvailability.set('open');
    cmp.homeserverForm.homeserver().value.set('example.org');

    cmp.startRegistration();

    expect(router.navigate).toHaveBeenCalledWith(['/register'], {
      queryParams: { homeserver: 'example.org', add: '' },
    });
  });

  describe("where this app cannot offer the homeserver's SSO (Android)", () => {
    const ANDROID_SSO_NOTICE =
      "This server's single sign-on isn't supported in the Android app yet. Sign in on the web or desktop app.";
    const OTHER_SSO_NOTICE =
      "This server's single sign-on isn't available in this app. Sign in on the web or desktop app.";

    beforeEach(() => (platform.android = true));
    afterEach(() => (platform.android = false));

    async function discoverWith(flows: string[]) {
      const rendered = await renderLogin(
        {
          discoverHomeserver: vi.fn(() => of('https://hs.example')),
          getSupportedFlows: vi.fn(() => of(flows)),
          getDelegatedAuthConfig: vi.fn(() => of(null)),
        } as unknown as Partial<AuthService>,
        { redirect: { ssoAvailable: vi.fn(() => false) } },
      );
      rendered.cmp.discover();
      rendered.fixture.detectChanges();
      return rendered;
    }

    it('hides Continue with SSO and says why, instead of the generic error', async () => {
      const { cmp, fixture } = await discoverWith(['m.login.sso']);
      const root = fixture.nativeElement as HTMLElement;

      expect(cmp.ssoSupported()).toBe(false);
      expect(root.textContent).not.toContain('Continue with SSO');
      expect(
        root
          .querySelector('[data-testid="sso-unavailable"]')
          ?.textContent?.trim(),
      ).toBe(ANDROID_SSO_NOTICE);
      expect(cmp.error()).toBeNull();
    });

    it('names no platform it is not running on', async () => {
      platform.android = false;
      const { fixture } = await discoverWith(['m.login.sso']);

      expect(
        (fixture.nativeElement as HTMLElement)
          .querySelector('[data-testid="sso-unavailable"]')
          ?.textContent?.trim(),
      ).toBe(OTHER_SSO_NOTICE);
    });

    it('keeps password sign-in beside the notice', async () => {
      const { cmp, fixture } = await discoverWith([
        'm.login.password',
        'm.login.sso',
      ]);
      const root = fixture.nativeElement as HTMLElement;

      expect(cmp.passwordSupported()).toBe(true);
      expect(root.querySelector('#password')).not.toBeNull();
      expect(
        root.querySelector('[data-testid="sso-unavailable"]'),
      ).not.toBeNull();
    });

    it('never starts SSO', async () => {
      const { cmp, redirect } = await discoverWith(['m.login.sso']);

      cmp.startSso();

      expect(redirect.startSso).not.toHaveBeenCalled();
    });

    it('says nothing on a homeserver without SSO', async () => {
      const { fixture } = await discoverWith(['m.login.password']);

      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="sso-unavailable"]',
        ),
      ).toBeNull();
    });
  });

  it('shows Continue with SSO where this app can offer it (web, desktop, iOS)', async () => {
    const { cmp, fixture } = await renderLogin({
      discoverHomeserver: vi.fn(() => of('https://hs.example')),
      getSupportedFlows: vi.fn(() => of(['m.login.sso'])),
      getDelegatedAuthConfig: vi.fn(() => of(null)),
    } as unknown as Partial<AuthService>);

    cmp.discover();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    expect(root.textContent).toContain('Continue with SSO');
    expect(root.querySelector('[data-testid="sso-unavailable"]')).toBeNull();
  });

  it('hides password/SSO when the homeserver does not offer them', async () => {
    const { cmp } = await renderLogin({
      discoverHomeserver: vi.fn(() => of('https://hs.example')),
      getSupportedFlows: vi.fn(() => of([])),
      getDelegatedAuthConfig: vi.fn(() => of(null)),
    } as unknown as Partial<AuthService>);

    cmp.discover();

    expect(cmp.passwordSupported()).toBe(false);
    expect(cmp.ssoSupported()).toBe(false);
    // A homeserver offering no supported method must surface an explanation rather
    // than leaving the user on a blank card.
    expect(cmp.error()).toBe(
      "This homeserver doesn't offer a sign-in method Trinity Chat supports.",
    );
  });

  describe('when the sign-in methods could not be read', () => {
    const offline = () => throwError(() => new ConnectionError('offline'));
    const auth = (
      flows: () => Observable<string[]>,
      oidc: () => Observable<unknown>,
    ) =>
      ({
        discoverHomeserver: vi.fn(() => of('https://hs.example')),
        getSupportedFlows: vi.fn(flows),
        getDelegatedAuthConfig: vi.fn(oidc),
      }) as unknown as Partial<AuthService>;

    it.each([
      ['both requests fail', offline, offline],
      ['only legacy sign-in answers, with nothing', () => of([]), offline],
      ['only OAuth answers, with nothing', offline, () => of(null)],
    ])(
      'stays on the homeserver step and says why when %s',
      async (_name, flows, oidc) => {
        const { cmp } = await renderLogin(auth(flows, oidc));

        cmp.discover();

        expect(cmp.baseUrl()).toBeNull();
        expect(cmp.homeserverError()).toBe(
          'Check your connection and try again.',
        );
        expect(cmp.error()).toBeNull();
      },
    );

    it('keeps password sign-in when only the OAuth request fails', async () => {
      const { cmp } = await renderLogin(
        auth(() => of(['m.login.password']), offline),
      );

      cmp.discover();

      expect(cmp.passwordSupported()).toBe(true);
      expect(cmp.error()).toBeNull();
    });
  });

  it('still surfaces OIDC when the legacy loginFlows() probe fails', async () => {
    // An OIDC-native homeserver may not serve /login at all; a rejected getSupportedFlows
    // must not abort discovery and hide the working OIDC provider.
    const { cmp } = await renderLogin({
      discoverHomeserver: vi.fn(() => of('https://hs.example')),
      getSupportedFlows: vi.fn(() => throwError(() => new Error('404'))),
      getDelegatedAuthConfig: vi.fn(() => of({ issuer: 'https://op' })),
    } as unknown as Partial<AuthService>);

    cmp.discover();

    expect(cmp.baseUrl()).toBe('https://hs.example');
    expect(cmp.oidcSupported()).toBe(true);
    expect(cmp.error()).toBeNull();
  });

  it('prefers OIDC and suppresses password/SSO when the homeserver delegates auth', async () => {
    const { cmp } = await renderLogin({
      discoverHomeserver: vi.fn(() => of('https://hs.example')),
      // A migrating homeserver may still advertise password + SSO…
      getSupportedFlows: vi.fn(() => of(['m.login.password', 'm.login.sso'])),
      // …but OIDC metadata being present means the provider owns credentials.
      getDelegatedAuthConfig: vi.fn(() => of({ issuer: 'https://op' })),
    } as unknown as Partial<AuthService>);

    cmp.discover();

    expect(cmp.oidcSupported()).toBe(true);
    expect(cmp.passwordSupported()).toBe(false);
    expect(cmp.ssoSupported()).toBe(false);
  });

  it('explains a failed homeserver discovery next to the homeserver field', async () => {
    const { cmp, fixture } = await renderLogin({
      discoverHomeserver: vi.fn(() =>
        throwError(() => new Error('Invalid homeserver discovery response')),
      ),
      getSupportedFlows: vi.fn(),
    } as unknown as Partial<AuthService>);

    cmp.discover();
    fixture.detectChanges();

    expect(cmp.baseUrl()).toBeNull();
    expect(cmp.homeserverError()).toBe(
      "We couldn't find a homeserver at that address. Check it and try again.",
    );
    const root = fixture.nativeElement as HTMLElement;
    const input = root.querySelector<HTMLInputElement>('#homeserver');
    const described = root.querySelector(
      `#${input?.getAttribute('aria-describedby')}`,
    );
    expect(described?.textContent).toContain("We couldn't find a homeserver");
    expect(root.querySelector('trn-field')?.contains(described ?? null)).toBe(
      true,
    );
  });

  it('says when the homeserver is not reached over https', async () => {
    const { cmp } = await renderLogin({
      discoverHomeserver: vi.fn(() =>
        throwError(
          () => new KeyedError('Not https.', 'requestFailure.insecureServer'),
        ),
      ),
      getSupportedFlows: vi.fn(),
    } as unknown as Partial<AuthService>);

    cmp.discover();

    expect(cmp.homeserverError()).toContain('secure (https) connection');
  });

  describe('when the sign-in provider is not reached over https', () => {
    const discoverWith = async (flows: string[]) => {
      const { cmp } = await renderLogin({
        discoverHomeserver: vi.fn(() => of('https://hs.example')),
        getSupportedFlows: vi.fn(() => of(flows)),
        getDelegatedAuthConfig: vi.fn(() =>
          throwError(
            () =>
              new KeyedError('Not https.', 'requestFailure.insecureProvider'),
          ),
        ),
      } as unknown as Partial<AuthService>);
      cmp.discover();
      return cmp;
    };

    it('says so when nothing else is offered', async () => {
      const cmp = await discoverWith([]);

      expect(cmp.homeserverError()).toContain('sign-in page');
    });

    it('still offers a password sign-in', async () => {
      const cmp = await discoverWith(['m.login.password']);

      expect(cmp.passwordSupported()).toBe(true);
      expect(cmp.homeserverError()).toBeNull();
    });
  });

  it('says the homeserver is unreachable when discovery hits a network error', async () => {
    const { cmp } = await renderLogin({
      discoverHomeserver: vi.fn(() =>
        throwError(() => new ConnectionError('fetch failed')),
      ),
    } as unknown as Partial<AuthService>);

    cmp.discover();

    expect(cmp.homeserverError()).toBe('Check your connection and try again.');
  });

  it('logs in with a password and navigates to rooms', async () => {
    const loginWithPassword = vi.fn(() => of(READY_OUTCOME));
    const { cmp, router } = await renderLogin({
      loginWithPassword,
    } as unknown as Partial<AuthService>);
    cmp.baseUrl.set('https://hs.example');
    cmp.credentialsForm.username().value.set('alice');
    cmp.credentialsForm.password().value.set('hunter2');

    cmp.loginPassword();

    expect(loginWithPassword).toHaveBeenCalledWith(
      'https://hs.example',
      'alice',
      'hunter2',
      undefined, // no device id → a fresh (not re-auth) login
      undefined, // and no expected user
      undefined, // nor a discovered server: the base URL was set directly
    );
    expect(router.navigateByUrl).toHaveBeenCalledWith('/rooms', {
      replaceUrl: true,
    });
  });

  it('passes the server the person entered on to a password sign-in', async () => {
    const loginWithPassword = vi.fn(() => of(READY_OUTCOME));
    const { cmp } = await renderLogin({
      discoverHomeserver: vi.fn(() => of('https://chat.provider.net')),
      getSupportedFlows: vi.fn(() => of(['m.login.password'])),
      getDelegatedAuthConfig: vi.fn(() => of(null)),
      loginWithPassword,
    } as unknown as Partial<AuthService>);
    cmp.homeserverForm.homeserver().value.set('example.com');
    cmp.discover();
    cmp.credentialsForm.username().value.set('x');
    cmp.credentialsForm.password().value.set('hunter2');

    cmp.loginPassword();

    expect(loginWithPassword).toHaveBeenCalledWith(
      'https://chat.provider.net',
      'x',
      'hunter2',
      undefined,
      undefined,
      'example.com',
    );
  });

  it('logs in in add mode when /login?add is set', async () => {
    const loginWithPassword = vi.fn(() => of(READY_OUTCOME));
    const { cmp } = await renderLogin(
      { loginWithPassword } as unknown as Partial<AuthService>,
      { add: true },
    );
    cmp.baseUrl.set('https://hs.example');
    cmp.credentialsForm.username().value.set('bob');
    cmp.credentialsForm.password().value.set('hunter2');

    expect(cmp.addMode).toBe(true);
    cmp.loginPassword();

    expect(loginWithPassword).toHaveBeenCalledWith(
      'https://hs.example',
      'bob',
      'hunter2',
      undefined,
      undefined,
      undefined,
    );
  });

  it('re-auth mode prefills the account and reuses its device (add + deviceId)', async () => {
    const loginWithPassword = vi.fn(() => of(READY_OUTCOME));
    const getSupportedFlows = vi.fn(() => of(['m.login.password']));
    const { cmp } = await renderLogin(
      {
        loginWithPassword,
        getSupportedFlows,
        getDelegatedAuthConfig: vi.fn(() => of(null)),
      } as unknown as Partial<AuthService>,
      {
        reauth: '@bob:hs',
        record: {
          baseUrl: 'https://hs.example',
          userId: '@bob:hs',
          deviceId: 'OLDDEV',
        },
      },
    );

    // The constructor loaded the record: homeserver known, username locked in.
    expect(cmp.reauthUserId()).toBe('@bob:hs');
    expect(cmp.baseUrl()).toBe('https://hs.example');
    expect(cmp.credentialsForm.username().value()).toBe('@bob:hs');
    expect(getSupportedFlows).toHaveBeenCalledWith('https://hs.example');

    cmp.credentialsForm.password().value.set('hunter2');
    cmp.loginPassword();

    // Re-auth logs in ADD mode, re-authenticating the EXISTING device.
    expect(loginWithPassword).toHaveBeenCalledWith(
      'https://hs.example',
      '@bob:hs',
      'hunter2',
      'OLDDEV',
      '@bob:hs', // the callback must return as this account
      undefined,
    );
  });

  it('re-auth signs in as a new device when the stored keys can no longer be unlocked', async () => {
    const loginWithPassword = vi.fn(() => of(READY_OUTCOME));
    const { cmp } = await renderLogin(
      {
        loginWithPassword,
        getSupportedFlows: vi.fn(() => of(['m.login.password'])),
        getDelegatedAuthConfig: vi.fn(() => of(null)),
      } as unknown as Partial<AuthService>,
      {
        reauth: '@bob:hs',
        record: {
          baseUrl: 'https://hs.example',
          userId: '@bob:hs',
          deviceId: 'OLDDEV',
          cryptoPrefix: 'trinity-crypto:@bob:hs:OLDDEV',
          cryptoStoreKeyed: true,
        },
        reusableDevice: null,
      },
    );

    cmp.credentialsForm.password().value.set('hunter2');
    cmp.loginPassword();

    // No device id: the server makes a new device, which gets a new store and key. The
    // sign-in is still bound to the account being reconnected.
    expect(loginWithPassword).toHaveBeenCalledWith(
      'https://hs.example',
      '@bob:hs',
      'hunter2',
      undefined,
      '@bob:hs',
      undefined,
    );
  });

  describe('a native account', () => {
    afterEach(() => {
      nativeKey.lost = null;
    });

    async function reauthNative(
      lost: () => Promise<boolean>,
      loginWithPassword: ReturnType<typeof vi.fn> = vi.fn(() =>
        of(READY_OUTCOME),
      ),
      attempts = 1,
    ) {
      nativeKey.lost = vi.fn(lost);
      const { cmp } = await renderLogin(
        {
          loginWithPassword,
          getSupportedFlows: vi.fn(() => of(['m.login.password'])),
          getDelegatedAuthConfig: vi.fn(() => of(null)),
        } as unknown as Partial<AuthService>,
        {
          reauth: '@bob:hs',
          record: {
            baseUrl: 'https://hs.example',
            userId: '@bob:hs',
            deviceId: 'OLDDEV',
            cryptoPrefix: 'trinity-crypto:@bob:hs:OLDDEV',
          },
        },
      );
      cmp.credentialsForm.password().value.set('hunter2');
      for (let i = 0; i < attempts; i++) cmp.loginPassword();
      return loginWithPassword.mock.calls.map((call) => call[3]);
    }

    it('signs in as a new device when its native store key is gone for good', async () => {
      // Reusing the device would reopen the same store, whose key is gone: a loop of sign-ins.
      expect(await reauthNative(async () => true)).toEqual([undefined]);
      expect(nativeKey.lost).toHaveBeenCalledWith(
        expect.objectContaining({ userId: '@bob:hs', deviceId: 'OLDDEV' }),
      );
    });

    it.each([
      ['the key is there', async () => false],
      [
        'the key cannot be checked right now',
        () => Promise.reject(new Error('keystore busy')),
      ],
    ])('keeps its device when %s', async (_case, lost) => {
      expect(await reauthNative(lost)).toEqual(['OLDDEV']);
    });

    it('moves to a new device when the kept device then fails with its key lost', async () => {
      // The check could not prove the key gone, but opening the store did: retrying the same
      // device would fail the same way until the person left the page.
      const loginWithPassword = vi.fn(() =>
        of({
          kind: 'failed' as const,
          accountId: '@bob:hs',
          placement: 'active' as const,
          failure: 'crypto-store-key-lost' as const,
        }),
      );
      const deviceIds = await reauthNative(
        async () => false,
        loginWithPassword,
        2,
      );
      expect(deviceIds).toEqual(['OLDDEV', undefined]);
    });
  });

  it('re-auth asked to replace the store signs in as a new device', async () => {
    const loginWithPassword = vi.fn(() => of(READY_OUTCOME));
    const { cmp } = await renderLogin(
      {
        loginWithPassword,
        getSupportedFlows: vi.fn(() => of(['m.login.password'])),
        getDelegatedAuthConfig: vi.fn(() => of(null)),
      } as unknown as Partial<AuthService>,
      {
        reauth: '@bob:hs',
        newDevice: true,
        record: {
          baseUrl: 'https://hs.example',
          userId: '@bob:hs',
          deviceId: 'OLDDEV',
        },
      },
    );

    cmp.credentialsForm.password().value.set('hunter2');
    cmp.loginPassword();

    // A store without a key stays unencrypted on its own device; only a new one gets a key.
    expect(loginWithPassword).toHaveBeenCalledWith(
      'https://hs.example',
      '@bob:hs',
      'hunter2',
      undefined,
      '@bob:hs',
      undefined,
    );
  });

  it('says a locked account is locked rather than calling the password wrong', async () => {
    const { cmp, fixture } = await renderLogin({
      loginWithPassword: vi.fn(() =>
        throwError(
          () =>
            new MatrixError(
              { errcode: 'M_USER_LOCKED', soft_logout: true },
              401,
            ),
        ),
      ),
    } as unknown as Partial<AuthService>);
    cmp.baseUrl.set('https://hs.example');
    cmp.passwordSupported.set(true);

    cmp.loginPassword();
    fixture.detectChanges();

    expect(cmp.credentialsError()).toBe(
      "Your account is locked. Contact your server's administrator.",
    );
  });

  it('says a deleted account has been deleted rather than calling the password wrong', async () => {
    const { cmp, fixture } = await renderLogin({
      loginWithPassword: vi.fn(() =>
        throwError(
          () =>
            new MatrixError(
              { errcode: 'M_USER_DEACTIVATED', error: 'deactivated' },
              403,
            ),
        ),
      ),
    } as unknown as Partial<AuthService>);
    cmp.baseUrl.set('https://hs.example');
    cmp.passwordSupported.set(true);

    cmp.loginPassword();
    fixture.detectChanges();

    expect(cmp.credentialsError()).toBe('This account has been deleted.');
  });

  describe('forgot password', () => {
    async function discovered(
      flows: string[],
      oidc: object | null,
      opts: Parameters<typeof renderLogin>[1] = {},
    ) {
      const rendered = await renderLogin(
        {
          discoverHomeserver: vi.fn(() => of('https://hs.example')),
          getSupportedFlows: vi.fn(() => of(flows)),
          getDelegatedAuthConfig: vi.fn(() => of(oidc)),
        } as unknown as Partial<AuthService>,
        opts,
      );
      rendered.cmp.homeserverForm.homeserver().value.set('hs.example');
      rendered.cmp.discover();
      rendered.fixture.detectChanges();
      return rendered.fixture.nativeElement.querySelector(
        '[data-testid="password-forgot"]',
      ) as HTMLAnchorElement | null;
    }

    it('links a password server to the reset page with the chosen server', async () => {
      const link = await discovered(['m.login.password'], null);

      expect(link?.textContent?.trim()).toBe('Forgot password?');
      expect(link?.getAttribute('href')).toBe(
        '/reset-password?homeserver=hs.example',
      );
    });

    it('carries add mode to the reset page', async () => {
      const link = await discovered(['m.login.password'], null, { add: true });

      expect(link?.getAttribute('href')).toBe(
        '/reset-password?homeserver=hs.example&add=',
      );
    });

    it('offers no link on an SSO-only server', async () => {
      expect(await discovered(['m.login.sso'], null)).toBeNull();
    });

    it('offers no link on an OIDC server', async () => {
      const oidc = { issuer: 'https://auth.example' };
      expect(await discovered(['m.login.password'], oidc)).toBeNull();
    });

    it('offers no link when re-authenticating', async () => {
      const { fixture } = await renderLogin(
        {
          getSupportedFlows: vi.fn(() => of(['m.login.password'])),
          getDelegatedAuthConfig: vi.fn(() => of(null)),
        } as unknown as Partial<AuthService>,
        {
          reauth: '@bob:hs',
          record: { baseUrl: 'https://hs.example', userId: '@bob:hs' },
        },
      );
      await fixture.whenStable();
      fixture.detectChanges();

      expect(
        fixture.nativeElement.querySelector('[data-testid="password-forgot"]'),
      ).toBeNull();
    });
  });

  describe('focus after Continue', () => {
    async function afterContinue(auth: Record<string, unknown>) {
      const page = await renderLogin(auth as Partial<AuthService>);
      const root = page.fixture.nativeElement as HTMLElement;
      root.querySelector<HTMLInputElement>('#homeserver')!.focus();
      page.cmp.discover();
      page.fixture.detectChanges();
      await page.fixture.whenStable();
      return root;
    }

    it('moves to the username on a password server', async () => {
      const root = await afterContinue({
        getSupportedFlows: vi.fn(() => of(['m.login.password'])),
        getDelegatedAuthConfig: vi.fn(() => of(null)),
      });

      expect(document.activeElement).toBe(root.querySelector('#username'));
    });

    it('moves to what the step asks for on a server with its own sign-in page', async () => {
      await afterContinue({
        getSupportedFlows: vi.fn(() => of([])),
        getDelegatedAuthConfig: vi.fn(() => of({ issuer: 'https://op' })),
      });

      expect(document.activeElement?.textContent?.trim()).toBe(
        'Sign in to your account',
      );
    });

    it('returns to the homeserver field when it was not found', async () => {
      const looked = new Subject<string>();
      const { cmp, fixture } = await renderLogin({
        discoverHomeserver: vi.fn(() => looked),
      } as unknown as Partial<AuthService>);
      const field = (
        fixture.nativeElement as HTMLElement
      ).querySelector<HTMLInputElement>('#homeserver')!;
      field.focus();
      cmp.discover();
      fixture.detectChanges();
      // A browser drops the focus of a field it disables; jsdom keeps it.
      field.blur();

      looked.error(new Error('not found'));
      fixture.detectChanges();
      await fixture.whenStable();

      expect(document.activeElement).toBe(field);
    });
  });

  describe('Change homeserver', () => {
    const changeButton = () =>
      screen.queryByRole<HTMLButtonElement>('button', {
        name: 'Change homeserver',
      });
    const passwordServer = {
      getSupportedFlows: vi.fn(() => of(['m.login.password'])),
      getDelegatedAuthConfig: vi.fn(() => of(null)),
    } as unknown as Partial<AuthService>;

    it('goes back to the homeserver field with nothing of the last server left', async () => {
      const { cmp, fixture } = await renderLogin({
        ...passwordServer,
        loginWithPassword: vi.fn(() =>
          throwError(() => new MatrixError({ errcode: 'M_FORBIDDEN' }, 403)),
        ),
      });
      const root = fixture.nativeElement as HTMLElement;
      expect(changeButton()).toBeNull();
      cmp.discover();
      cmp.credentialsForm.password().value.set('secret');
      cmp.loginPassword();
      fixture.detectChanges();

      fireEvent.click(changeButton()!);
      fixture.detectChanges();
      await fixture.whenStable();

      const field = root.querySelector<HTMLInputElement>('#homeserver');
      expect(field?.value).toBe('matrix.org');
      expect(document.activeElement).toBe(field);
      expect(cmp.passwordSupported()).toBe(false);
      expect(cmp.credentialsForm.password().value()).toBe('');
      expect(cmp.credentialsError()).toBeNull();
      expect(changeButton()).toBeNull();
    });

    it('clears an error that said the server has no sign-in method', async () => {
      const { cmp, fixture } = await renderLogin({
        getSupportedFlows: vi.fn(() => of([])),
        getDelegatedAuthConfig: vi.fn(() => of(null)),
      } as unknown as Partial<AuthService>);
      cmp.discover();
      fixture.detectChanges();
      expect(cmp.error()).not.toBeNull();

      fireEvent.click(changeButton()!);

      expect(cmp.error()).toBeNull();
    });

    it('ignores a QR answer that arrives for the server left behind', async () => {
      const { cmp, fixture } = await renderLogin(passwordServer);
      const answer = new Subject<boolean>();
      vi.mocked(TestBed.inject(QrSignInAvailability).supports).mockReturnValue(
        answer,
      );
      cmp.discover();
      fixture.detectChanges();
      fireEvent.click(changeButton()!);

      answer.next(true);

      expect(cmp.qrSignInSupported()).toBe(false);
    });

    it('is not offered on a re-auth, whose homeserver is fixed', async () => {
      const { fixture } = await renderLogin(passwordServer, {
        reauth: '@bob:hs',
        record: {
          baseUrl: 'https://hs.example',
          userId: '@bob:hs',
          deviceId: 'OLDDEV',
        },
      });
      fixture.detectChanges();

      expect(changeButton()).toBeNull();
    });
  });

  describe('?homeserver=', () => {
    function homeserverValue(fixture: { nativeElement: HTMLElement }): string {
      return (
        fixture.nativeElement.querySelector(
          'input[name="homeserver"], #homeserver, input',
        ) as HTMLInputElement
      ).value;
    }

    it('prefills the server it is given without looking it up', async () => {
      const discoverHomeserver = vi.fn(() => of('https://hs.example'));
      const { cmp, fixture } = await renderLogin(
        { discoverHomeserver } as unknown as Partial<AuthService>,
        { homeserver: 'hs.example' },
      );
      fixture.detectChanges();

      expect(cmp.homeserverForm.homeserver().value()).toBe('hs.example');
      expect(homeserverValue(fixture)).toBe('hs.example');
      expect(discoverHomeserver).not.toHaveBeenCalled();
    });

    it('keeps matrix.org without one', async () => {
      const { cmp } = await renderLogin({});

      expect(cmp.homeserverForm.homeserver().value()).toBe('matrix.org');
    });
  });

  describe('after a password reset', () => {
    it('opens with a focused notice that the password was changed', async () => {
      const { fixture } = await renderLogin(
        {},
        { navigationState: { passwordReset: true } },
      );
      await fixture.whenStable();

      const notice = (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="login-password-reset"]',
      );
      expect(notice?.textContent?.trim()).toBe(
        'Your password was changed. Sign in with your new password.',
      );
      expect(document.activeElement).toBe(notice);
    });

    it('shows no notice on a fresh load', async () => {
      const { fixture } = await renderLogin({});
      await fixture.whenStable();

      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="login-password-reset"]',
        ),
      ).toBeNull();
    });
  });

  it('opens with a focused notice naming the account that was deleted', async () => {
    const { fixture } = await renderLogin(
      {},
      { deleted: '@alice:example.org' },
    );
    await fixture.whenStable();

    const root = fixture.nativeElement as HTMLElement;
    const notice = root.querySelector<HTMLElement>(
      '[data-testid="login-account-deleted"]',
    );
    expect(notice?.textContent).toContain(
      'Your account @alice:example.org was deleted.',
    );
    expect(notice?.tagName).toBe('H2');
    expect(document.activeElement).toBe(notice);
  });

  it('shows the notice when the deletion settles after sign-in has opened', async () => {
    const notice = signal<string | null>(null);
    const { fixture } = await renderLogin({}, { deleted: notice });
    const root = fixture.nativeElement as HTMLElement;
    expect(
      root.querySelector('[data-testid="login-account-deleted"]'),
    ).toBeNull();

    notice.set('@alice:example.org');
    await fixture.whenStable();

    expect(
      root.querySelector('[data-testid="login-account-deleted"]')?.textContent,
    ).toContain('Your account @alice:example.org was deleted.');
  });

  it('shows no deletion notice on an ordinary visit', async () => {
    const { fixture } = await renderLogin({});

    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="login-account-deleted"]',
      ),
    ).toBeNull();
  });

  it('reads a wrong password in plain language, linked to the password field', async () => {
    const { cmp, router, fixture } = await renderLogin({
      loginWithPassword: vi.fn(() =>
        throwError(
          () =>
            new MatrixError(
              { errcode: 'M_FORBIDDEN', error: 'Invalid username or password' },
              403,
              'https://hs.example/_matrix/client/v3/login',
            ),
        ),
      ),
    } as unknown as Partial<AuthService>);
    cmp.baseUrl.set('https://hs.example');
    cmp.passwordSupported.set(true);

    cmp.loginPassword();
    fixture.detectChanges();

    expect(cmp.credentialsError()).toBe('Incorrect username or password.');
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    const root = fixture.nativeElement as HTMLElement;
    const input = root.querySelector<HTMLInputElement>('#password');
    const described = root.querySelector(
      `#${input?.getAttribute('aria-describedby')}`,
    );
    expect(described?.textContent).toContain('Incorrect username or password.');
    expect(root.textContent).not.toContain('M_FORBIDDEN');
  });

  it('says the homeserver is unreachable when password sign-in hits a network error', async () => {
    const { cmp } = await renderLogin({
      loginWithPassword: vi.fn(() =>
        throwError(() => new ConnectionError('fetch failed')),
      ),
    } as unknown as Partial<AuthService>);
    cmp.baseUrl.set('https://hs.example');

    cmp.loginPassword();

    expect(cmp.credentialsError()).toBe('Check your connection and try again.');
  });

  it('never shows an unrecognised sign-in error verbatim', async () => {
    const { cmp } = await renderLogin({
      loginWithPassword: vi.fn(() =>
        throwError(
          () => new Error('MatrixError: [500] boom (https://hs/login)'),
        ),
      ),
    } as unknown as Partial<AuthService>);
    cmp.baseUrl.set('https://hs.example');

    cmp.loginPassword();

    expect(cmp.credentialsError()).toBe("We couldn't sign you in. Try again.");
  });

  it('explains a sign-in cancelled to keep a stored account’s keys', async () => {
    const { cmp, router } = await renderLogin({
      loginWithPassword: vi.fn(() =>
        throwError(() => new NewDeviceSignInCancelledError('@me:hs')),
      ),
    } as unknown as Partial<AuthService>);
    cmp.baseUrl.set('https://hs.example');

    cmp.loginPassword();

    expect(cmp.credentialsError()).toBe(
      'Sign-in cancelled. @me:hs stays on this device with its keys.',
    );
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('explains a sign-in declined at the keyring question', async () => {
    const { cmp, router } = await renderLogin({
      loginWithPassword: vi.fn(() =>
        throwError(() => new UnprotectedStorageDeclinedError()),
      ),
    } as unknown as Partial<AuthService>);
    cmp.baseUrl.set('https://hs.example');

    cmp.loginPassword();

    expect(cmp.credentialsError()).toBe(
      'Sign-in cancelled. Nothing was stored on this device.',
    );
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('surfaces an expected Account Runtime failure without navigating', async () => {
    const { cmp, router } = await renderLogin({
      loginWithPassword: vi.fn(() =>
        of({
          kind: 'failed' as const,
          accountId: '@me:hs',
          placement: 'active' as const,
          failure: 'local-state-unavailable' as const,
        }),
      ),
    } as unknown as Partial<AuthService>);
    cmp.baseUrl.set('https://hs.example');

    cmp.loginPassword();

    expect(cmp.credentialsError()).toMatch(/local account storage/i);
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('names the stored account and its server when a sign-in is refused', async () => {
    // A sign-in for a user id saved under another server is refused. The refusal is an
    // ordinary sign-in error beside the password field, not a crash or a silent no-op.
    const { cmp, router, fixture } = await renderLogin({
      loginWithPassword: vi.fn(() =>
        of({
          kind: 'failed' as const,
          accountId: '@alice:example.org',
          placement: 'active' as const,
          failure: 'homeserver-mismatch' as const,
          storedBaseUrl: 'https://example.org',
        }),
      ),
    } as unknown as Partial<AuthService>);
    cmp.baseUrl.set('https://other-server.example');
    cmp.passwordSupported.set(true);

    cmp.loginPassword();
    fixture.detectChanges();

    expect(cmp.credentialsError()).toContain(
      '@alice:example.org is already signed in through https://example.org',
    );
    // The way out matches the menu item that removes an account.
    expect(cmp.credentialsError()).toContain(
      'Remove that account from this device first',
    );
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    const root = fixture.nativeElement as HTMLElement;
    const input = root.querySelector<HTMLInputElement>('#password');
    const described = root.querySelector(
      `#${input?.getAttribute('aria-describedby')}`,
    );
    expect(described?.textContent).toContain(
      '@alice:example.org is already signed in through https://example.org',
    );
  });

  it('explains a password re-auth that came back as a different account', async () => {
    const { cmp, router } = await renderLogin({
      loginWithPassword: vi.fn(() =>
        throwError(
          () => new ReauthAccountMismatchError('@bob:hs', '@alice:hs'),
        ),
      ),
    } as unknown as Partial<AuthService>);
    cmp.baseUrl.set('https://hs.example');

    cmp.loginPassword();

    expect(cmp.credentialsError()).toMatch(/@bob:hs.*@alice:hs/);
    expect(cmp.credentialsError()).not.toBe(
      "We couldn't sign you in. Try again.",
    );
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('explains a sign-in refused for the account the server returned', async () => {
    const error = new UnacceptableAccountError(
      'other-server',
      '@bob:other.example',
    );
    const { cmp, router } = await renderLogin({
      loginWithPassword: vi.fn(() => throwError(() => error)),
    } as unknown as Partial<AuthService>);
    cmp.baseUrl.set('https://hs.example');

    cmp.loginPassword();

    expect(cmp.credentialsError()).toBe(error.message);
    expect(cmp.credentialsError()).toContain('@bob:other.example');
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('starts SSO through the redirect service under the busy state', async () => {
    const handoff = new Subject<void>();
    const { cmp, redirect } = await renderLogin(
      {} as unknown as Partial<AuthService>,
      { redirect: { startSso: vi.fn(() => handoff) } },
    );
    cmp.baseUrl.set('https://hs.example');

    cmp.startSso();

    expect(redirect.startSso).toHaveBeenCalledWith(
      'https://hs.example',
      undefined,
      undefined,
    );
    expect(cmp.busy()).toBe(true);

    handoff.complete();
    expect(cmp.busy()).toBe(false);
  });

  it('re-auth SSO is add mode bound to the existing device', async () => {
    const { cmp, redirect } = await renderLogin(
      {
        getSupportedFlows: vi.fn(() => of(['m.login.sso'])),
        getDelegatedAuthConfig: vi.fn(() => of(null)),
      } as unknown as Partial<AuthService>,
      {
        reauth: '@bob:hs',
        record: {
          baseUrl: 'https://hs.example',
          userId: '@bob:hs',
          deviceId: 'OLDDEV',
        },
      },
    );

    cmp.startSso();

    expect(redirect.startSso).toHaveBeenCalledWith(
      'https://hs.example',
      'OLDDEV',
      '@bob:hs',
    );
  });

  it('shows a failed SSO handoff as a page error and clears busy', async () => {
    const { cmp } = await renderLogin({} as unknown as Partial<AuthService>, {
      redirect: {
        startSso: vi.fn(() => throwError(() => new Error('write failed'))),
      },
    });
    cmp.baseUrl.set('https://hs.example');

    cmp.startSso();

    expect(cmp.error()).toBe("We couldn't sign you in. Try again.");
    expect(cmp.busy()).toBe(false);
  });

  describe('clear all data', () => {
    it('erases and restarts once the word is typed', async () => {
      const { cmp, reset, restart } = await renderLogin(
        {} as unknown as Partial<AuthService>,
        { typed: 'RESET TRINITY CHAT' },
      );

      await cmp.clearAllData();

      expect(reset.resetInstallation).toHaveBeenCalled();
      expect(restart.restart).toHaveBeenCalled();
    });

    it('renders the button, disabled only while erasing', async () => {
      // Every other test here calls the method directly, so without this one the button
      // could be deleted from the template — or wired to a different handler — and the
      // whole describe block would stay green.
      const { fixture, cmp } = await renderLogin(
        {} as unknown as Partial<AuthService>,
      );
      const button = (): HTMLButtonElement | null =>
        fixture.nativeElement.querySelector('[data-testid="clear-all-data"]');

      expect(button()).not.toBeNull();
      expect(button()?.disabled).toBe(false);

      cmp.erasing.set(true);
      fixture.detectChanges();

      expect(button()?.disabled).toBe(true);
    });

    it('keeps the erase action a quiet link instead of a red surface', async () => {
      // A red or filled control would out-weigh signing in, which remains the task this
      // screen is for. Browser coverage measures the actual themed result; jsdom can only
      // pin the recipe boundary here.
      const { fixture } = await renderLogin(
        {} as unknown as Partial<AuthService>,
      );
      const button: HTMLButtonElement = fixture.nativeElement.querySelector(
        '[data-testid="clear-all-data"]',
      );

      expect(button.className).not.toContain('bg-destructive');
      expect(button.getAttribute('data-trn-variant')).not.toBe('danger');
    });

    it('erases nothing when the word is mistyped, and says so', async () => {
      // Silence here is indistinguishable from a broken button, and this is the screen
      // someone reaches when things are already broken.
      const { cmp, reset, restart } = await renderLogin(
        {} as unknown as Partial<AuthService>,
        { typed: 'yes please' },
      );

      await cmp.clearAllData();

      expect(reset.resetInstallation).not.toHaveBeenCalled();
      expect(restart.restart).not.toHaveBeenCalled();
      expect(cmp.error()).toMatch(/Type RESET TRINITY CHAT exactly/);
    });

    it('erases nothing and stays quiet when cancelled', async () => {
      const { cmp, reset } = await renderLogin(
        {} as unknown as Partial<AuthService>,
        { typed: null },
      );

      await cmp.clearAllData();

      expect(reset.resetInstallation).not.toHaveBeenCalled();
      expect(cmp.error()).toBeNull(); // they changed their mind; nagging would be rude
    });

    it('retains partial residue for a safe retry instead of claiming success', async () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      try {
        const { cmp, restart } = await renderLogin(
          {} as unknown as Partial<AuthService>,
          {
            typed: 'RESET TRINITY CHAT',
            report: {
              blocked: ['matrix-js-sdk:trinity-sync:@a:hs'],
              failed: ['other-db'],
            },
          },
        );

        await cmp.clearAllData();

        expect(restart.restart).not.toHaveBeenCalled();
        expect(cmp.erasing()).toBe(false);
        expect(cmp.error()).toMatch(/Restart Trinity Chat/i);
        expect(warn).toHaveBeenCalledWith(expect.any(String), [
          { scope: 'indexed-db', recovery: 'restart-application' },
        ]);
        expect(JSON.stringify(warn.mock.calls)).not.toContain('@a:hs');
      } finally {
        warn.mockRestore();
      }
    });

    it('does not restart when another Account transition blocks the reset', async () => {
      const { cmp, reset, restart } = await renderLogin(
        {} as unknown as Partial<AuthService>,
        { typed: 'RESET TRINITY CHAT' },
      );
      vi.mocked(reset.resetInstallation).mockReturnValue(
        of({
          kind: 'transition-in-progress',
          operation: 'signing-out-account',
        }),
      );

      await cmp.clearAllData();

      expect(restart.restart).not.toHaveBeenCalled();
      expect(cmp.erasing()).toBe(false);
      expect(cmp.error()).toMatch(/in progress/i);
    });

    it('does not call an observation timeout cancellation or restart', async () => {
      const { cmp, reset, restart } = await renderLogin(
        {} as unknown as Partial<AuthService>,
        { typed: 'RESET TRINITY CHAT' },
      );
      vi.mocked(reset.resetInstallation).mockReturnValue(
        of({
          kind: 'uncertain-cleanup',
          issues: [],
          pending: [{ scope: 'indexed-db', recovery: 'restart-application' }],
        }),
      );

      await cmp.clearAllData();

      expect(restart.restart).not.toHaveBeenCalled();
      expect(cmp.error()).toMatch(/does not cancel/i);
    });

    it('stays clickable while the page is busy discovering a dead homeserver', async () => {
      // The failure this button exists for puts the page in `busy` for a full HTTP
      // timeout — and on /login?reauth= from first paint. Asserted through the RENDERED
      // button, not by comparing the two signals: `erasing` is independent of `busy` by
      // construction, so a signal-level assertion cannot fail, while re-adding
      // `|| busy()` to the template binding is the one-line change that would actually
      // disable the escape hatch exactly when it is needed.
      const { fixture, cmp } = await renderLogin(
        {} as unknown as Partial<AuthService>,
      );
      const button = (): HTMLButtonElement | null =>
        fixture.nativeElement.querySelector('[data-testid="clear-all-data"]');

      cmp.busy.set(true);
      fixture.detectChanges();

      expect(button()?.disabled).toBe(false);
    });

    it('warns that accounts may be signed out when the registry cannot be read', async () => {
      // A registry too broken to read is one of the states this button is for. Saying
      // nothing would read as "no accounts signed in" and let someone erase live ones
      // having seen the gentlest version of the dialog.
      const { cmp, alert } = await renderLogin(
        {} as unknown as Partial<AuthService>,
        { typed: null, listFails: true },
      );

      await cmp.clearAllData();

      const message = vi.mocked(alert.prompt$).mock.calls[0][0].message ?? '';
      expect(message).toMatch(/Any accounts signed in on this device/);
    });

    it('names the signed-in accounts in the confirmation', async () => {
      // /login?add is reachable while accounts are live, and someone who came here to ADD
      // an account has to be told what erasing would take with it.
      const { cmp, alert } = await renderLogin(
        {} as unknown as Partial<AuthService>,
        {
          add: true,
          typed: null,
          stored: [{ userId: '@a:hs' }, { userId: '@b:hs' }],
        },
      );

      await cmp.clearAllData();

      const message = vi.mocked(alert.prompt$).mock.calls[0][0].message ?? '';
      expect(message).toContain('@a:hs');
      expect(message).toContain('@b:hs');
    });
  });

  describe('Cancel', () => {
    const AUTH = {
      getSupportedFlows: vi.fn(() => of(['m.login.password'])),
      getDelegatedAuthConfig: vi.fn(() => of(null)),
    } as unknown as Partial<AuthService>;
    const RECORD = {
      baseUrl: 'https://hs.example',
      userId: '@bob:hs',
      deviceId: 'OLDDEV',
    };

    function cancelButton(
      fixture: Awaited<ReturnType<typeof renderLogin>>['fixture'],
    ): HTMLButtonElement | null {
      fixture.detectChanges();
      return fixture.nativeElement.querySelector('[data-testid="cancel-add"]');
    }

    it('is hidden on a re-auth with no live account, where the guard would send it back', async () => {
      const { fixture } = await renderLogin(AUTH, {
        reauth: '@bob:hs',
        record: RECORD,
      });

      expect(cancelButton(fixture)).toBeNull();
    });

    it('stays on a re-auth with another account live', async () => {
      const { fixture } = await renderLogin(AUTH, {
        reauth: '@bob:hs',
        record: RECORD,
        liveAccount: true,
      });

      expect(cancelButton(fixture)).not.toBeNull();
    });

    it('stays in add mode', async () => {
      const { fixture } = await renderLogin(AUTH, { add: true });

      expect(cancelButton(fixture)).not.toBeNull();
    });
  });

  describe('Report a bug', () => {
    it('sits just before the erase button, which stays last, and opens the report without signing in', async () => {
      const open = vi.fn();
      const { fixture } = await renderLogin(
        {} as unknown as Partial<AuthService>,
        { bugReport: { open } },
      );
      const button = (
        fixture.nativeElement as HTMLElement
      ).querySelector<HTMLButtonElement>('[data-testid="login-report-bug"]');

      expect(button?.textContent?.trim()).toBe('Report a bug');
      expect(button?.nextElementSibling?.getAttribute('data-testid')).toBe(
        'clear-all-data',
      );
      expect(
        button?.nextElementSibling?.nextElementSibling,
        'erase is the last action',
      ).toBeNull();
      button?.click();

      expect(open).toHaveBeenCalledOnce();
    });

    it('is left out when the app provides no way to report', async () => {
      const { fixture } = await renderLogin(
        {} as unknown as Partial<AuthService>,
      );

      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="login-report-bug"]',
        ),
      ).toBeNull();
    });
  });

  describe('QR sign-in', () => {
    /** The page enters matrix.org, which delegates to `issuer`. */
    const serverWithProvider = (issuer: string) =>
      ({
        discoverHomeserver: vi.fn(() => of('https://matrix-client.matrix.org')),
        getSupportedFlows: vi.fn(() => of([])),
        getDelegatedAuthConfig: vi.fn(() => of({ issuer })),
      }) as unknown as Partial<AuthService>;
    const oidcServer = serverWithProvider('https://account.matrix.org/');
    const qrButton = (root: HTMLElement) =>
      root.querySelector<HTMLButtonElement>('[data-testid="qr-sign-in"]');

    it('hides "Sign in with QR code" when the server does not support it', async () => {
      const { cmp, fixture } = await renderLogin(oidcServer);

      cmp.discover();
      fixture.detectChanges();

      expect(qrButton(fixture.nativeElement as HTMLElement)).toBeNull();
    });

    it('offers "Sign in with QR code" once the server supports it', async () => {
      const { cmp, fixture } = await renderLogin(oidcServer, {
        qrSupported: true,
      });

      cmp.discover();
      fixture.detectChanges();

      expect(
        qrButton(fixture.nativeElement as HTMLElement)?.textContent?.trim(),
      ).toBe('Sign in with QR code');
    });

    it('swaps the sign-in choices for the QR panel and back', async () => {
      const { cmp, fixture } = await renderLogin(oidcServer, {
        qrSupported: true,
      });
      const root = fixture.nativeElement as HTMLElement;
      cmp.discover();
      fixture.detectChanges();

      fireEvent.click(qrButton(root)!);
      fixture.detectChanges();

      expect(root.querySelector('trn-qr-sign-in-panel')).not.toBeNull();
      expect(root.querySelector('[data-testid="oidc-continue"]')).toBeNull();

      fireEvent.click(
        [...root.querySelectorAll('button')].find(
          (b) => b.textContent?.trim() === 'Sign in another way',
        )!,
      );
      fixture.detectChanges();

      expect(root.querySelector('trn-qr-sign-in-panel')).toBeNull();
      expect(
        root.querySelector('[data-testid="oidc-continue"]'),
      ).not.toBeNull();
    });

    it('shows the code at once for a provider on the server’s own site, bound to the server entered', async () => {
      const { cmp, fixture } = await renderLogin(oidcServer, {
        qrSupported: true,
      });
      const root = fixture.nativeElement as HTMLElement;
      cmp.discover();
      fixture.detectChanges();

      fireEvent.click(qrButton(root)!);
      fixture.detectChanges();

      expect(root.querySelector('[data-testid="oidc-other-site"]')).toBeNull();
      expect(root.querySelector('trn-qr-sign-in-panel')).not.toBeNull();
      expect(
        TestBed.inject(QrSignInService).signInByShowingCode,
      ).toHaveBeenCalledWith('https://matrix-client.matrix.org', 'matrix.org');
    });

    it('asks before showing a code for a provider on another site', async () => {
      const { cmp, fixture } = await renderLogin(
        serverWithProvider('https://auth.provider.test/'),
        { qrSupported: true },
      );
      const root = fixture.nativeElement as HTMLElement;
      const qrSignIn = TestBed.inject(QrSignInService);
      cmp.discover();
      fixture.detectChanges();

      fireEvent.click(qrButton(root)!);
      fixture.detectChanges();

      expect(
        root
          .querySelector('[data-testid="oidc-other-site"]')
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
      ).toBe(
        'You’ll sign in with auth.provider.test, which isn’t part of matrix.org. ' +
          'Continue only if you expect matrix.org to use this provider.',
      );
      expect(root.querySelector('trn-qr-sign-in-panel')).toBeNull();
      expect(qrSignIn.signInByShowingCode).not.toHaveBeenCalled();

      fireEvent.click(
        root.querySelector('[data-testid="oidc-other-site-continue"]')!,
      );
      fixture.detectChanges();

      expect(root.querySelector('trn-qr-sign-in-panel')).not.toBeNull();
      expect(qrSignIn.signInByShowingCode).toHaveBeenCalledWith(
        'https://matrix-client.matrix.org',
        'matrix.org',
      );
    });

    it('returns focus to "Sign in with QR code" when the panel is left', async () => {
      const { cmp, fixture } = await renderLogin(oidcServer, {
        qrSupported: true,
      });
      const root = fixture.nativeElement as HTMLElement;
      cmp.discover();
      fixture.detectChanges();
      fireEvent.click(qrButton(root)!);
      fixture.detectChanges();

      fireEvent.keyDown(root.querySelector('trn-qr-sign-in-panel')!, {
        key: 'Escape',
      });
      fixture.detectChanges();
      await fixture.whenStable();

      expect(document.activeElement).toBe(qrButton(root));
    });

    it.each([true, false])(
      'opens the rooms after a QR sign-in like any other (verified: %s)',
      async (verified) => {
        const { cmp, fixture, router } = await renderLogin(oidcServer, {
          qrSupported: true,
          qrFlow: of({ kind: 'done', verified } as const),
        });
        cmp.discover();
        fixture.detectChanges();

        fireEvent.click(qrButton(fixture.nativeElement as HTMLElement)!);
        fixture.detectChanges();

        expect(router.navigateByUrl).toHaveBeenCalledWith('/rooms', {
          replaceUrl: true,
        });
      },
    );

    it('opens the rooms when the panel is left after its account is signed in', async () => {
      const activeAccount = signal<string | null>(null);
      const { fixture, cmp, router } = await renderLogin(oidcServer, {
        qrSupported: true,
        activeAccount,
      });
      cmp.discover();
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      fireEvent.click(qrButton(root)!);
      fixture.detectChanges();

      activeAccount.set('@me:hs');
      fireEvent.keyDown(root.querySelector('trn-qr-sign-in-panel')!, {
        key: 'Escape',
      });

      expect(router.navigateByUrl).toHaveBeenCalledWith('/rooms', {
        replaceUrl: true,
      });
    });

    it('does not offer QR sign-in while re-authenticating an account', async () => {
      const { fixture } = await renderLogin(oidcServer, {
        reauth: '@me:hs.example',
        record: {
          userId: '@me:hs.example',
          baseUrl: 'https://hs.example',
          deviceId: 'D',
        },
        qrSupported: true,
      });
      fixture.detectChanges();

      expect(qrButton(fixture.nativeElement as HTMLElement)).toBeNull();
    });
  });
});
