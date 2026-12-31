import { Location } from '@angular/common';
import { signal } from '@angular/core';
import { ActivatedRoute, Router, type ParamMap } from '@angular/router';
import { render, screen } from '@trinity/testing';
import {
  ADMIN_ACCESS_RECEIVER,
  AdminSignInService,
  ReauthAccountMismatchError,
  AuthService,
  OidcStateStore,
  SignInRedirectService,
  SsoStateStore,
  type OidcStateStash,
  type SsoStateStash,
} from '@trinity/data-access/auth';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { KeyedError } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { NEVER, from, of, throwError } from 'rxjs';
import { describe, expect, it, type Mock, vi } from 'vitest';
import {
  SsoCallbackPage,
  UNMATCHED_CALLBACK_WAIT_MS,
} from './sso-callback.page';

const EMPTY_SSO: SsoStateStash = {
  state: null,
  baseUrl: null,
  deviceId: null,
  expectedUserId: null,
};
const EMPTY_OIDC: OidcStateStash = {
  state: null,
  baseUrl: null,
  redirectUri: null,
  issuer: null,
  authorizationEndpoint: null,
  tokenEndpoint: null,
  revocationEndpoint: null,
  clientId: null,
  deviceId: null,
  codeVerifier: null,
  expectedUserId: null,
  adminReturnPath: null,
};
const READY_OUTCOME = {
  kind: 'ready',
  accountId: '@me:hs',
  placement: 'active',
} as const;

function paramMap(params: Record<string, string | null>): ParamMap {
  return { get: (k: string) => params[k] ?? null } as ParamMap;
}

async function renderPage(opts: {
  auth: Partial<AuthService>;
  params?: Record<string, string | null>;
  /** Emit several query-param maps in sequence (a reused component / repeated callback). */
  paramsSequence?: Record<string, string | null>[];
  ssoStash?: Partial<SsoStateStash>;
  oidcStash?: Partial<OidcStateStash>;
  /** Per-call OIDC peek behaviour, for callbacks that must not read the same stash. */
  oidcPeek?: () => Promise<OidcStateStash>;
  /** Per-call legacy-SSO peek behaviour, same purpose. */
  ssoPeek?: () => Promise<SsoStateStash>;
  reauthTargets?: readonly string[];
  activeUserId?: string;
  /** Whether the callback returns as a deep link (native) rather than a page load (web). */
  deepLink?: boolean;
  /** Makes the stash clear reject. */
  clearFails?: boolean;
}): Promise<{
  fixture: Awaited<ReturnType<typeof render<SsoCallbackPage>>>['fixture'];
  cmp: SsoCallbackPage;
  navigateByUrl: Mock;
  replaceState: Mock;
  ssoClear: Mock;
  oidcClear: Mock;
}> {
  const navigateByUrl = vi.fn();
  const replaceState = vi.fn();
  const clear = () =>
    opts.clearFails
      ? vi.fn().mockRejectedValue(new Error('storage locked'))
      : vi.fn().mockResolvedValue(undefined);
  const ssoClear = clear();
  const oidcClear = clear();
  // peek() reads WITHOUT clearing; the page consumes (clear) only once state matches.
  const ssoPeek = opts.ssoPeek
    ? vi.fn(opts.ssoPeek)
    : vi.fn().mockResolvedValue({ ...EMPTY_SSO, ...opts.ssoStash });
  const oidcPeek = opts.oidcPeek
    ? vi.fn(opts.oidcPeek)
    : vi.fn().mockResolvedValue({ ...EMPTY_OIDC, ...opts.oidcStash });

  const { fixture } = await render(SsoCallbackPage, {
    providers: [
      provideI18nTesting(['common', 'auth']),
      MockProvider(AuthService, opts.auth),
      MockProvider(AdminSignInService),
      MockProvider(ADMIN_ACCESS_RECEIVER, { begin: vi.fn() }),
      MockProvider(MatrixClientService, {
        activeUserId: signal(opts.activeUserId ?? null).asReadonly(),
        reauthTargets: signal(opts.reauthTargets ?? []).asReadonly(),
      }),
      MockProvider(Router, {
        navigateByUrl,
        currentNavigation: signal(null),
      }),
      MockProvider(Location, { replaceState }),
      MockProvider(SsoStateStore, { peek: ssoPeek, clear: ssoClear }),
      MockProvider(OidcStateStore, { peek: oidcPeek, clear: oidcClear }),
      MockProvider(SignInRedirectService, {
        callbackIsDeepLink: () => opts.deepLink ?? true,
      }),
      {
        provide: ActivatedRoute,
        useValue: {
          queryParamMap: from(
            (opts.paramsSequence ?? [opts.params ?? {}]).map(paramMap),
          ),
        },
      },
    ],
  });

  // `render` triggers ngOnInit, which subscribes to the query params and kicks off the
  // async peek → clear → login chain (fire-and-forget, not tracked by zone stability).
  // A macrotask tick drains that microtask chain.
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve, 0));

  return {
    fixture,
    cmp: fixture.componentInstance,
    navigateByUrl,
    replaceState,
    ssoClear,
    oidcClear,
  };
}

describe('SsoCallbackPage', () => {
  describe('a re-auth whose device the server no longer has', () => {
    const NO_KEYS = {
      kind: 'new-device-required',
      accountId: '@me:hs',
    } as const;

    it('sends the person to the new-device sign-in after OIDC', async () => {
      const { cmp, navigateByUrl } = await renderPage({
        auth: { completeOidcLogin: vi.fn(() => of(NO_KEYS)) },
        params: { code: 'c', state: 's' },
        oidcStash: {
          state: 's',
          baseUrl: 'https://hs',
          redirectUri: 'https://app/cb',
          issuer: 'https://op',
          authorizationEndpoint: 'https://op/authorize',
          tokenEndpoint: 'https://op/token',
          clientId: 'c1',
          deviceId: 'DEV',
          codeVerifier: 'v',
          expectedUserId: '@me:hs',
        },
      });

      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith(
        '/login?reauth=%40me%3Ahs&device=new',
        { replaceUrl: true },
      );
      expect(cmp.error()).toBeNull();
    });

    it('sends the person to the new-device sign-in after legacy SSO', async () => {
      const { navigateByUrl } = await renderPage({
        auth: { completeSsoLogin: vi.fn(() => of(NO_KEYS)) },
        params: { loginToken: 't', sso_state: 's' },
        ssoStash: {
          state: 's',
          baseUrl: 'https://hs',
          deviceId: 'DEV',
          expectedUserId: '@me:hs',
        },
      });

      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith(
        '/login?reauth=%40me%3Ahs&device=new',
        { replaceUrl: true },
      );
    });
  });

  describe('Back to sign in', () => {
    it('offers the first signed-out OAuth account its same device again', async () => {
      const { cmp, navigateByUrl } = await renderPage({
        auth: {},
        reauthTargets: ['@me:hs', '@you:other'],
      });

      cmp.back();

      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith(
        '/login?reauth=%40me%3Ahs',
        { replaceUrl: true },
      );
    });

    it('keeps adding an account with an account live, whatever else is signed out', async () => {
      const { cmp, navigateByUrl } = await renderPage({
        auth: {},
        activeUserId: '@live:hs',
        reauthTargets: ['@me:hs'],
      });

      cmp.back();

      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/login?add', {
        replaceUrl: true,
      });
    });

    it.each<{
      flow: string;
      params: Record<string, string>;
      stash: Pick<
        NonNullable<Parameters<typeof renderPage>[0]>,
        'ssoStash' | 'oidcStash'
      >;
    }>([
      {
        flow: 'SSO',
        params: { loginToken: 't', sso_state: 's' },
        stash: { ssoStash: { state: 's', expectedUserId: '@b:hs' } },
      },
      {
        flow: 'OIDC',
        params: { error: 'access_denied', state: 's' },
        stash: { oidcStash: { state: 's', expectedUserId: '@b:hs' } },
      },
    ])(
      'returns to the account whose sign-in again failed, with another live ($flow)',
      async ({ params, stash }) => {
        const { cmp, navigateByUrl } = await renderPage({
          auth: {},
          params,
          ...stash,
          activeUserId: '@live:hs',
          reauthTargets: ['@other:hs', '@b:hs'],
        });

        cmp.back();

        expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith(
          '/login?reauth=%40b%3Ahs',
          { replaceUrl: true },
        );
      },
    );

    const KEY_LOST = {
      kind: 'failed' as const,
      accountId: '@me:hs',
      placement: 'active' as const,
      failure: 'crypto-store-key-lost' as const,
    };

    it('sends a reused device whose store key proved lost to a new device (SSO)', async () => {
      // Re-probing the same device could keep it again and fail the same way, a loop.
      const { cmp, navigateByUrl } = await renderPage({
        auth: { completeSsoLogin: vi.fn(() => of(KEY_LOST)) },
        params: { loginToken: 't', sso_state: 's' },
        ssoStash: {
          state: 's',
          baseUrl: 'https://hs',
          deviceId: 'OLDDEV',
          expectedUserId: '@me:hs',
        },
        reauthTargets: ['@other:hs'],
      });
      expect(cmp.error()).toMatch(/new session/);

      cmp.back();

      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith(
        '/login?reauth=%40me%3Ahs&device=new',
        { replaceUrl: true },
      );
    });

    it('sends a reused device whose store key proved lost to a new device (OIDC)', async () => {
      const { cmp, navigateByUrl } = await renderPage({
        auth: { completeOidcLogin: vi.fn(() => of(KEY_LOST)) },
        params: { code: 'c', state: 's' },
        oidcStash: {
          state: 's',
          baseUrl: 'https://hs',
          redirectUri: 'https://app/cb',
          issuer: 'https://op',
          authorizationEndpoint: 'https://op/authorize',
          tokenEndpoint: 'https://op/token',
          clientId: 'c1',
          deviceId: 'OLDDEV',
          codeVerifier: 'v',
          expectedUserId: '@me:hs',
        },
      });

      cmp.back();

      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith(
        '/login?reauth=%40me%3Ahs&device=new',
        { replaceUrl: true },
      );
    });

    it('goes to the blank login with no such account', async () => {
      const { cmp, navigateByUrl } = await renderPage({ auth: {} });

      cmp.back();

      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/login', {
        replaceUrl: true,
      });
    });
  });

  it('says a page opened without a sign-in answer has nothing to complete', async () => {
    const { cmp } = await renderPage({ auth: {} });

    expect(cmp.error()).toBe(
      'This sign-in could not be completed. Please sign in again.',
    );
    expect(
      screen.getByRole('button', { name: 'Back to sign in' }),
    ).toBeTruthy();
  });

  it('offers no way back while the exchange runs', async () => {
    await renderPage({
      auth: { completeSsoLogin: vi.fn(() => NEVER) },
      paramsSequence: [
        { loginToken: 't', sso_state: 'other' },
        { loginToken: 't', sso_state: 's' },
      ],
      ssoStash: { state: 's', baseUrl: 'https://hs' },
    });

    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders its page title as the first and only heading', async () => {
    const { fixture } = await renderPage({
      auth: {} as unknown as Partial<AuthService>,
    });
    const root = fixture.nativeElement as HTMLElement;
    const outline = Array.from(
      root.querySelectorAll<HTMLHeadingElement>('h1, h2, h3, h4, h5, h6'),
    ).map((heading) => ({
      level: Number(heading.tagName.slice(1)),
      text: heading.textContent?.trim(),
    }));

    expect(outline).toEqual([{ level: 1, text: 'Completing sign in' }]);
  });

  describe('legacy SSO (loginToken)', () => {
    it('completes login when the state matches, clearing storage + URL', async () => {
      const completeSsoLogin = vi.fn(() => of(READY_OUTCOME));
      const { navigateByUrl, replaceState, ssoClear } = await renderPage({
        auth: { completeSsoLogin } as unknown as Partial<AuthService>,
        params: { loginToken: 'TOKEN', sso_state: 'NONCE' },
        ssoStash: {
          state: 'NONCE',
          baseUrl: 'https://hs.example',
          deviceId: 'OLDDEV',
          expectedUserId: '@bob:hs',
        },
      });

      expect(replaceState).toHaveBeenCalledWith('/sso-callback'); // token off the URL
      expect(completeSsoLogin).toHaveBeenCalledWith(
        'https://hs.example',
        'TOKEN',
        'OLDDEV',
        '@bob:hs',
      );
      expect(ssoClear).toHaveBeenCalledTimes(1); // consumed only after state matched
      expect(navigateByUrl).toHaveBeenCalledWith('/rooms', {
        replaceUrl: true,
      });
    });

    it('redeems the login token once when the same callback is delivered twice', async () => {
      const completeSsoLogin = vi.fn(() => of(READY_OUTCOME));
      const { ssoClear } = await renderPage({
        auth: { completeSsoLogin } as unknown as Partial<AuthService>,
        paramsSequence: [
          { loginToken: 'TOKEN', sso_state: 'NONCE' },
          { loginToken: 'TOKEN', sso_state: 'NONCE' },
        ],
        ssoStash: {
          state: 'NONCE',
          baseUrl: 'https://hs.example',
          deviceId: 'OLDDEV',
        },
      });

      // Same single-use hazard as the OIDC code: a Matrix `m.login.token` is consumed on
      // first use, so the duplicate would fail and surface an error over a session that
      // had already succeeded.
      expect(completeSsoLogin).toHaveBeenCalledTimes(1);
      expect(ssoClear).toHaveBeenCalledTimes(1);
    });

    it('ignores a forged callback without wiping the live stash', async () => {
      const completeSsoLogin = vi.fn();
      const { cmp, ssoClear } = await renderPage({
        auth: { completeSsoLogin } as unknown as Partial<AuthService>,
        params: { loginToken: 'TOKEN', sso_state: 'FORGED' },
        ssoStash: { state: 'EXPECTED', baseUrl: 'https://hs.example' },
      });

      // State mismatch against a LIVE stash → stay silent (the genuine callback, which
      // reuses this component, will still complete) and do NOT clear the stash.
      expect(completeSsoLogin).not.toHaveBeenCalled();
      expect(ssoClear).not.toHaveBeenCalled();
      expect(cmp.error()).toBeNull();
    });

    it('reports a callback that matches no live stash on web, after a short wait', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { cmp, ssoClear } = await renderPage({
          auth: {
            completeSsoLogin: vi.fn(),
          } as unknown as Partial<AuthService>,
          params: { loginToken: 'TOKEN', sso_state: 'STALE' },
          ssoStash: { state: 'EXPECTED', baseUrl: 'https://hs.example' },
          deepLink: false,
        });
        expect(cmp.error()).toBeNull();

        vi.advanceTimersByTime(UNMATCHED_CALLBACK_WAIT_MS);

        expect(cmp.error()).toMatch(/could not be verified/i);
        expect(ssoClear).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('still exchanges the token when clearing the claimed stash fails', async () => {
      const completeSsoLogin = vi.fn(() => of(READY_OUTCOME));
      const { navigateByUrl } = await renderPage({
        auth: { completeSsoLogin } as unknown as Partial<AuthService>,
        params: { loginToken: 'TOKEN', sso_state: 'NONCE' },
        ssoStash: { state: 'NONCE', baseUrl: 'https://hs.example' },
        clearFails: true,
      });

      expect(completeSsoLogin).toHaveBeenCalledOnce();
      expect(navigateByUrl).toHaveBeenCalled();
    });

    it('errors when the homeserver is missing from a state-matched stash', async () => {
      const completeSsoLogin = vi.fn();
      const { cmp } = await renderPage({
        auth: { completeSsoLogin } as unknown as Partial<AuthService>,
        params: { loginToken: 'TOKEN', sso_state: 'NONCE' },
        ssoStash: { state: 'NONCE', baseUrl: null },
      });

      expect(cmp.error()).toMatch(/missing/i);
      expect(completeSsoLogin).not.toHaveBeenCalled();
    });

    it('reports an unverifiable callback when no login is pending', async () => {
      const { cmp } = await renderPage({
        auth: { completeSsoLogin: vi.fn() } as unknown as Partial<AuthService>,
        params: { loginToken: 'TOKEN', sso_state: 'NONCE' },
        ssoStash: {}, // empty (expired/none)
      });

      expect(cmp.error()).toMatch(/could not be verified/i);
    });

    it('clears a straggler’s message once the genuine callback claims', async () => {
      // The same `error.set(null)` on claim exists on both callback paths, but only the
      // OIDC one was pinned — deleting the SSO line left every test green. On native a
      // forged or replayed emission can arrive first and set "could not be verified"
      // through reportUnverified; without the clear, a legacy-SSO user would watch that
      // error render, with a Back button, over a sign-in that is actually going through.
      let peeks = 0;
      const completeSsoLogin = vi.fn(() => of(READY_OUTCOME));
      const { cmp, navigateByUrl } = await renderPage({
        auth: { completeSsoLogin } as unknown as Partial<AuthService>,
        paramsSequence: [
          { loginToken: 'ATTACK', sso_state: 'FORGED' },
          { loginToken: 'TOKEN', sso_state: 'NONCE' },
        ],
        // The first emission reads an EMPTY stash, which is the only path that reports
        // without claiming (a mismatch against a LIVE stash stays deliberately silent).
        ssoPeek: () => {
          peeks += 1;
          return Promise.resolve(
            peeks === 1
              ? EMPTY_SSO
              : { ...EMPTY_SSO, state: 'NONCE', baseUrl: 'https://hs.example' },
          );
        },
      });

      expect(peeks).toBe(2);

      expect(completeSsoLogin).toHaveBeenCalledTimes(1);
      expect(navigateByUrl).toHaveBeenCalledWith('/rooms', {
        replaceUrl: true,
      });
      expect(cmp.error()).toBeNull();
    });

    it('surfaces a completion error', async () => {
      const { cmp, navigateByUrl } = await renderPage({
        auth: {
          completeSsoLogin: vi.fn(() =>
            throwError(() => new Error('token expired')),
          ),
        } as unknown as Partial<AuthService>,
        params: { loginToken: 'TOKEN', sso_state: 'NONCE' },
        ssoStash: { state: 'NONCE', baseUrl: 'https://hs.example' },
      });

      expect(cmp.error()).toBe('token expired');
      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it('names the stored account and its server when the sign-in is refused', async () => {
      const { cmp, navigateByUrl } = await renderPage({
        auth: {
          completeSsoLogin: vi.fn(() =>
            of({
              kind: 'failed' as const,
              accountId: '@alice:example.org',
              placement: 'active' as const,
              failure: 'homeserver-mismatch' as const,
              storedBaseUrl: 'https://example.org',
            }),
          ),
        } as unknown as Partial<AuthService>,
        params: { loginToken: 'TOKEN', sso_state: 'NONCE' },
        ssoStash: { state: 'NONCE', baseUrl: 'https://other-server.example' },
      });

      expect(cmp.error()).toContain(
        '@alice:example.org is already signed in through https://example.org',
      );
      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it('explains a re-auth that came back as a different account', async () => {
      const { cmp, navigateByUrl } = await renderPage({
        auth: {
          completeSsoLogin: vi.fn(() =>
            throwError(
              () => new ReauthAccountMismatchError('@bob:hs', '@alice:hs'),
            ),
          ),
        } as unknown as Partial<AuthService>,
        params: { loginToken: 'TOKEN', sso_state: 'NONCE' },
        ssoStash: {
          state: 'NONCE',
          baseUrl: 'https://hs.example',
          expectedUserId: '@alice:hs',
        },
      });

      expect(cmp.error()).toMatch(/@bob:hs.*@alice:hs/);
      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it('surfaces an expected Account Runtime failure without navigating', async () => {
      const { cmp, navigateByUrl } = await renderPage({
        auth: {
          completeSsoLogin: vi.fn(() =>
            of({
              kind: 'transition-in-progress' as const,
              accountId: '@me:hs',
              placement: 'active' as const,
            }),
          ),
        } as unknown as Partial<AuthService>,
        params: { loginToken: 'TOKEN', sso_state: 'NONCE' },
        ssoStash: { state: 'NONCE', baseUrl: 'https://hs.example' },
      });

      expect(cmp.error()).toMatch(/account change/i);
      expect(navigateByUrl).not.toHaveBeenCalled();
    });
  });

  describe('OIDC (code + state)', () => {
    const OIDC_STASH: OidcStateStash = {
      state: 'STATE1',
      baseUrl: 'https://hs.example',
      redirectUri: 'https://app/sso-callback',
      issuer: 'https://op.example',
      authorizationEndpoint: 'https://op.example/authorize',
      tokenEndpoint: 'https://op.example/token',
      revocationEndpoint: 'https://op.example/revoke',
      clientId: 'CLIENT1',
      deviceId: 'DEVICE1',
      codeVerifier: 'VERIFIER1',
      expectedUserId: null,
      adminReturnPath: null,
    };
    /** What the stash must be handed to the exchange as (matrix-js-sdk 42 keeps none of it). */
    const GRANT_CONTEXT = {
      baseUrl: 'https://hs.example',
      redirectUri: 'https://app/sso-callback',
      clientId: 'CLIENT1',
      deviceId: 'DEVICE1',
      codeVerifier: 'VERIFIER1',
      issuer: 'https://op.example',
      authorizationEndpoint: 'https://op.example/authorize',
      tokenEndpoint: 'https://op.example/token',
      revocationEndpoint: 'https://op.example/revoke',
    };

    it('completes the grant with the stashed PKCE context, then clears the stash + URL', async () => {
      const completeOidcLogin = vi.fn(() => of(READY_OUTCOME));
      const { navigateByUrl, replaceState, oidcClear } = await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        params: { code: 'CODE', state: 'STATE1' },
        oidcStash: OIDC_STASH,
      });

      expect(replaceState).toHaveBeenCalledWith('/sso-callback');
      // The SDK no longer persists the sign-in state anywhere, so the whole PKCE context
      // must be fed back in-band from the stash — nothing is re-seeded into sessionStorage.
      expect(completeOidcLogin).toHaveBeenCalledWith(
        'CODE',
        GRANT_CONTEXT,
        null,
      );
      expect(oidcClear).toHaveBeenCalledTimes(1); // consumed only after state matched
      expect(navigateByUrl).toHaveBeenCalledWith('/rooms', {
        replaceUrl: true,
      });
    });

    it('exchanges the code once when the same callback is delivered twice', async () => {
      const completeOidcLogin = vi.fn(() => of(READY_OUTCOME));
      const { oidcClear } = await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        // The identical genuine callback, emitted twice. A deep link can be delivered more
        // than once (the OS re-firing it, or a repeated navigation), and the `claimed`
        // latch is what is supposed to make the exchange run at most once.
        paramsSequence: [
          { code: 'CODE', state: 'STATE1' },
          { code: 'CODE', state: 'STATE1' },
        ],
        oidcStash: OIDC_STASH,
      });

      // A second exchange would POST an already-redeemed authorization code. Providers
      // MUST reject a reused code (RFC 6749 4.1.2) and SHOULD revoke the tokens issued
      // for it, so the duplicate can invalidate the session the first call just created.
      expect(completeOidcLogin).toHaveBeenCalledTimes(1);
      expect(oidcClear).toHaveBeenCalledTimes(1);
    });

    it('ignores a forged callback without wiping the live stash', async () => {
      const completeOidcLogin = vi.fn();
      const { cmp, oidcClear } = await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        params: { code: 'CODE', state: 'FORGED' },
        oidcStash: OIDC_STASH,
      });

      expect(completeOidcLogin).not.toHaveBeenCalled();
      expect(oidcClear).not.toHaveBeenCalled(); // the live login's stash survives
      expect(cmp.error()).toBeNull();
    });

    it('reports a callback that matches no live stash on web, after a short wait', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { cmp, oidcClear } = await renderPage({
          auth: {
            completeOidcLogin: vi.fn(),
          } as unknown as Partial<AuthService>,
          params: { code: 'CODE', state: 'STALE' },
          oidcStash: OIDC_STASH,
          deepLink: false,
        });
        expect(cmp.error()).toBeNull();

        vi.advanceTimersByTime(UNMATCHED_CALLBACK_WAIT_MS);

        expect(cmp.error()).toMatch(/could not be verified/i);
        expect(oidcClear).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('stays silent on a deep link that matches no live stash, however long it waits', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { cmp } = await renderPage({
          auth: {
            completeOidcLogin: vi.fn(),
          } as unknown as Partial<AuthService>,
          params: { code: 'CODE', state: 'FORGED' },
          oidcStash: OIDC_STASH,
        });

        vi.advanceTimersByTime(UNMATCHED_CALLBACK_WAIT_MS * 10);

        expect(cmp.error()).toBeNull();
        expect(
          screen.getByRole('button', { name: 'Back to sign in' }),
        ).toBeTruthy();
      } finally {
        vi.useRealTimers();
      }
    });

    it('still exchanges the code when clearing the claimed stash fails', async () => {
      const completeOidcLogin = vi.fn(() => of(READY_OUTCOME));
      const { navigateByUrl } = await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        params: { code: 'CODE', state: 'STATE1' },
        oidcStash: OIDC_STASH,
        clearFails: true,
      });

      expect(completeOidcLogin).toHaveBeenCalledOnce();
      expect(navigateByUrl).toHaveBeenCalled();
    });

    it('words a keyed error of the auth library through its key', async () => {
      const { cmp } = await renderPage({
        auth: {
          completeOidcLogin: vi.fn(() =>
            throwError(
              () =>
                new KeyedError('log text', 'auth.ssoCallback.error.noDevice'),
            ),
          ),
        } as unknown as Partial<AuthService>,
        params: { code: 'CODE1', state: 'STATE1' },
        oidcStash: OIDC_STASH,
      });

      expect(cmp.error()).toBe(
        'The provider returned no device for this session.',
      );
    });

    it('surfaces a genuine provider error (matching state)', async () => {
      const completeOidcLogin = vi.fn();
      const { cmp, oidcClear } = await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        params: {
          error: 'access_denied',
          error_description: 'The user declined',
          state: 'STATE1',
        },
        oidcStash: OIDC_STASH,
      });

      expect(oidcClear).toHaveBeenCalledTimes(1);
      expect(completeOidcLogin).not.toHaveBeenCalled();
      expect(cmp.error()).toBe('The user declined');
    });

    it('reports an unverifiable callback when no login is pending (expired/empty stash)', async () => {
      const completeOidcLogin = vi.fn();
      const { cmp } = await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        params: { code: 'CODE', state: 'STATE1' },
        oidcStash: {}, // empty (expired or none) → peek returns state:null
      });

      expect(completeOidcLogin).not.toHaveBeenCalled();
      expect(cmp.error()).toMatch(/could not be verified/i);
    });

    it('still completes the genuine callback after a forged one lands first (reused component)', async () => {
      const completeOidcLogin = vi.fn(() => of(READY_OUTCOME));
      const { navigateByUrl, oidcClear } = await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        // The native deep link reuses this component: a forged callback (wrong state)
        // arrives first, then the genuine one (matching state) on the same param stream.
        paramsSequence: [
          { code: 'ATTACK', state: 'FORGED' },
          { code: 'REAL', state: 'STATE1' },
        ],
        oidcStash: OIDC_STASH,
      });

      // The forged one is ignored (stash not wiped); the genuine one completes exactly once.
      expect(completeOidcLogin).toHaveBeenCalledTimes(1);
      expect(completeOidcLogin).toHaveBeenCalledWith(
        'REAL',
        GRANT_CONTEXT,
        null,
      );
      expect(oidcClear).toHaveBeenCalledTimes(1); // consumed once, by the genuine callback
      expect(navigateByUrl).toHaveBeenCalledWith('/rooms', {
        replaceUrl: true,
      });
    });

    it('surfaces an error when the only callback cannot read the stash', async () => {
      // Web delivers exactly one emission. If the Preferences/localStorage read throws,
      // handle() rejects before it can set `error` itself — and the template's else
      // branch is a spinner whose only exit ("Back to sign in") lives in the error
      // branch. Swallowing this stranded the user with no way out but a force-quit.
      const completeOidcLogin = vi.fn();
      const { cmp } = await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        params: { code: 'CODE', state: 'STATE1' },
        oidcPeek: () => Promise.reject(new Error('storage unavailable')),
      });

      expect(completeOidcLogin).not.toHaveBeenCalled();
      expect(cmp.error()).toMatch(/could not be completed/i);
    });

    it('still completes the genuine callback after the first handler throws', async () => {
      // The callbacks are queued, not fired and forgotten, so that `claimed` is only ever
      // set after a state match. That queue is shared: if a failing handler is allowed to
      // reject the chain's tail, every LATER callback is short-circuited away silently —
      // which is exactly the lock-out the serialization was chosen to prevent, now
      // reachable by a forged deep link that merely makes the stash read fail.
      let peeks = 0;
      const completeOidcLogin = vi.fn(() => of(READY_OUTCOME));
      const { cmp, navigateByUrl } = await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        paramsSequence: [
          { code: 'ATTACK', state: 'FORGED' },
          { code: 'REAL', state: 'STATE1' },
        ],
        oidcPeek: () => {
          peeks += 1;
          return peeks === 1
            ? Promise.reject(new Error('storage unavailable'))
            : Promise.resolve({ ...EMPTY_OIDC, ...OIDC_STASH });
        },
      });

      expect(completeOidcLogin).toHaveBeenCalledTimes(1);
      expect(completeOidcLogin).toHaveBeenCalledWith(
        'REAL',
        GRANT_CONTEXT,
        null,
      );
      expect(navigateByUrl).toHaveBeenCalledWith('/rooms', {
        replaceUrl: true,
      });
      // The failed straggler's message must not survive alongside a sign-in that went
      // through — claiming clears it.
      expect(cmp.error()).toBeNull();
    });

    it('forwards the re-auth expectation so the grant can be bound to that account', async () => {
      // Without this the callback would complete a re-auth as whoever the provider
      // happened to have a session for, under the account's device id.
      const completeOidcLogin = vi.fn(() => of(READY_OUTCOME));
      await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        params: { code: 'CODE', state: 'STATE1' },
        oidcStash: { ...OIDC_STASH, expectedUserId: '@a:hs' },
      });

      expect(completeOidcLogin).toHaveBeenCalledWith(
        'CODE',
        GRANT_CONTEXT,
        '@a:hs',
      );
    });

    it('forwards the provider iss so the exchange can check it', async () => {
      // The exchange checks that the sign-in response comes from the provider it started
      // with (RFC 9207); dropping `iss` here would leave only the metadata checks.
      const completeOidcLogin = vi.fn(() => of(READY_OUTCOME));
      await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        params: { code: 'CODE', state: 'STATE1', iss: 'https://op.example' },
        oidcStash: OIDC_STASH,
      });

      expect(completeOidcLogin).toHaveBeenCalledWith(
        'CODE',
        { ...GRANT_CONTEXT, iss: 'https://op.example' },
        null,
      );
    });

    it('errors when the issuer is missing from the stash', async () => {
      // Without the issuer the sign-in started with, nothing can tell whether the
      // response comes from that provider, so refuse before sending the code.
      const completeOidcLogin = vi.fn();
      const { cmp } = await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        params: { code: 'CODE', state: 'STATE1' },
        oidcStash: { ...OIDC_STASH, issuer: null },
      });

      expect(completeOidcLogin).not.toHaveBeenCalled();
      expect(cmp.error()).toMatch(/missing/i);
    });

    it.each(['authorizationEndpoint', 'tokenEndpoint'] as const)(
      'errors when the checked %s is missing from the stash',
      async (field) => {
        const completeOidcLogin = vi.fn();
        const { cmp } = await renderPage({
          auth: { completeOidcLogin } as unknown as Partial<AuthService>,
          params: { code: 'CODE', state: 'STATE1' },
          oidcStash: { ...OIDC_STASH, [field]: null },
        });

        expect(completeOidcLogin).not.toHaveBeenCalled();
        expect(cmp.error()).toMatch(/missing/i);
      },
    );

    it('errors when the redirect is missing from the stash', async () => {
      const completeOidcLogin = vi.fn();
      const { cmp } = await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        params: { code: 'CODE', state: 'STATE1' },
        oidcStash: { ...OIDC_STASH, redirectUri: null },
      });

      expect(completeOidcLogin).not.toHaveBeenCalled();
      expect(cmp.error()).toMatch(/missing/i);
    });

    it('errors when the PKCE verifier is missing from the stash', async () => {
      // The stash is now the ONLY custodian of the code_verifier; without it the token
      // exchange can only fail at the provider, so refuse before sending the code.
      const completeOidcLogin = vi.fn();
      const { cmp } = await renderPage({
        auth: { completeOidcLogin } as unknown as Partial<AuthService>,
        params: { code: 'CODE', state: 'STATE1' },
        oidcStash: { ...OIDC_STASH, codeVerifier: null },
      });

      expect(completeOidcLogin).not.toHaveBeenCalled();
      expect(cmp.error()).toMatch(/missing/i);
    });

    it('forgets the cached client id on invalid_client, then surfaces the error', async () => {
      const forgetOidcClientId = vi.fn(() => of(undefined));
      const { cmp, oidcClear } = await renderPage({
        auth: {
          completeOidcLogin: vi.fn(() =>
            throwError(() => new Error('invalid_client: unknown client')),
          ),
          forgetOidcClientId,
        } as unknown as Partial<AuthService>,
        params: { code: 'CODE', state: 'STATE1' },
        oidcStash: OIDC_STASH,
      });

      // Keyed on the homeserver as well: another homeserver naming the same issuer keeps
      // its own registration.
      expect(forgetOidcClientId).toHaveBeenCalledWith(
        'https://hs.example',
        'https://op.example',
      );
      expect(cmp.error()).toMatch(/invalid_client/i);
      // The spent verifier is scrubbed even on failure: the stash was consumed up front.
      expect(oidcClear).toHaveBeenCalledTimes(1);
    });
  });
});
