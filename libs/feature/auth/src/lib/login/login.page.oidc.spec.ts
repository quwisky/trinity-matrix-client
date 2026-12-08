import { AuthService, SignInRedirectService } from '@trinity/data-access/auth';
import { fireEvent } from '@trinity/testing';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { renderLogin } from './login-page.spec-harness';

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

describe('LoginPage', () => {
  describe('OIDC (next-gen auth)', () => {
    /** Provider metadata with every endpoint on `origin`. */
    function providerAt(origin: string) {
      return {
        issuer: `${origin}/`,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        revocation_endpoint: `${origin}/revoke`,
        prompt_values_supported: ['create'],
      };
    }

    /** An OIDC-native login page: discovered homeserver + provider metadata. */
    async function renderOidcReady(
      redirect?: Partial<SignInRedirectService>,
      metadata: object = providerAt('https://account.hs.example'),
    ) {
      const rendered = await renderLogin(
        {} as unknown as Partial<AuthService>,
        redirect ? { redirect } : {},
      );
      rendered.cmp.baseUrl.set('https://hs.example');
      rendered.cmp.oidcMetadata.set(metadata as never);
      rendered.fixture.detectChanges();
      return rendered;
    }

    function byTestId(
      fixture: { nativeElement: unknown },
      id: string,
    ): HTMLElement | null {
      return (fixture.nativeElement as HTMLElement).querySelector(
        `[data-testid="${id}"]`,
      );
    }

    describe('with a provider on another site', () => {
      const OTHER_SITE = providerAt('https://auth.provider.test');
      const NOTICE =
        'You’ll sign in with auth.provider.test, which isn’t part of hs.example. ' +
        'Continue only if you expect hs.example to use this provider.';

      it('asks before redirecting', async () => {
        const { fixture, redirect } = await renderOidcReady(
          undefined,
          OTHER_SITE,
        );

        fireEvent.click(byTestId(fixture, 'oidc-continue')!);
        fixture.detectChanges();

        expect(redirect.startOidc).not.toHaveBeenCalled();
        const notice = byTestId(fixture, 'oidc-other-site');
        expect(notice?.textContent?.replace(/\s+/g, ' ').trim()).toBe(NOTICE);
        expect(byTestId(fixture, 'oidc-continue')).toBeNull();
      });

      it('redirects with the chosen action once the user continues', async () => {
        const { fixture, redirect } = await renderOidcReady(
          undefined,
          OTHER_SITE,
        );

        fireEvent.click(byTestId(fixture, 'oidc-register')!);
        fixture.detectChanges();
        fireEvent.click(byTestId(fixture, 'oidc-other-site-continue')!);
        fixture.detectChanges();

        expect(redirect.startOidc).toHaveBeenCalledTimes(1);
        expect(redirect.startOidc).toHaveBeenCalledWith(
          expect.objectContaining({ prompt: 'create' }),
        );
        expect(byTestId(fixture, 'oidc-other-site')).toBeNull();
      });

      it('stays on the page when the user cancels', async () => {
        const { fixture, redirect } = await renderOidcReady(
          undefined,
          OTHER_SITE,
        );

        fireEvent.click(byTestId(fixture, 'oidc-continue')!);
        fixture.detectChanges();
        fireEvent.click(byTestId(fixture, 'oidc-other-site-cancel')!);
        fixture.detectChanges();

        expect(redirect.startOidc).not.toHaveBeenCalled();
        expect(byTestId(fixture, 'oidc-other-site')).toBeNull();
        expect(byTestId(fixture, 'oidc-continue')).not.toBeNull();
      });
    });

    it.each([
      [
        'the sign-in page',
        {
          authorization_endpoint: 'https://login.provider.test/authorize',
        },
        'login.provider.test',
      ],
      [
        'the token endpoint',
        { token_endpoint: 'https://tokens.provider.test/token' },
        'tokens.provider.test',
      ],
      [
        'the revocation endpoint',
        { revocation_endpoint: 'https://revoke.provider.test/revoke' },
        'revoke.provider.test',
      ],
    ])(
      'asks when the issuer is part of the server but %s is not',
      async (_, endpoints, named) => {
        const { fixture, redirect } = await renderOidcReady(undefined, {
          ...providerAt('https://account.hs.example'),
          ...endpoints,
        });

        fireEvent.click(byTestId(fixture, 'oidc-continue')!);
        fixture.detectChanges();

        expect(redirect.startOidc).not.toHaveBeenCalled();
        expect(byTestId(fixture, 'oidc-other-site')?.textContent).toContain(
          `You’ll sign in with ${named}, which isn’t part of hs.example.`,
        );
      },
    );

    it('treats a provider under the server name entered as part of the server', async () => {
      const { cmp, fixture, redirect } = await renderLogin({
        discoverHomeserver: vi.fn(() => of('https://matrix-client.matrix.org')),
        getSupportedFlows: vi.fn(() => of([])),
        getDelegatedAuthConfig: vi.fn(() =>
          of(providerAt('https://account.matrix.org')),
        ),
      } as unknown as Partial<AuthService>);
      cmp.homeserverForm.homeserver().value.set('matrix.org');
      cmp.discover();
      fixture.detectChanges();

      fireEvent.click(byTestId(fixture, 'oidc-continue')!);
      fixture.detectChanges();

      expect(redirect.startOidc).toHaveBeenCalledTimes(1);
      expect(byTestId(fixture, 'oidc-other-site')).toBeNull();
    });

    it('asks for a provider on a sibling host of the server entered', async () => {
      const { cmp, fixture, redirect } = await renderLogin({
        discoverHomeserver: vi.fn(() => of('https://evil.ems.host')),
        getSupportedFlows: vi.fn(() => of([])),
        getDelegatedAuthConfig: vi.fn(() =>
          of(providerAt('https://auth.ems.host')),
        ),
      } as unknown as Partial<AuthService>);
      cmp.homeserverForm.homeserver().value.set('evil.ems.host');
      cmp.discover();
      fixture.detectChanges();

      fireEvent.click(byTestId(fixture, 'oidc-continue')!);
      fixture.detectChanges();

      expect(redirect.startOidc).not.toHaveBeenCalled();
      expect(byTestId(fixture, 'oidc-other-site')).not.toBeNull();
    });

    it('redirects at once to a provider on the homeserver’s own site', async () => {
      const { fixture, redirect } = await renderOidcReady();

      fireEvent.click(byTestId(fixture, 'oidc-continue')!);
      fixture.detectChanges();

      expect(redirect.startOidc).toHaveBeenCalledTimes(1);
      expect(byTestId(fixture, 'oidc-other-site')).toBeNull();
    });

    it('sweeps an abandoned stash on landing', async () => {
      const peek = vi.fn().mockResolvedValue({});

      await renderLogin({} as unknown as Partial<AuthService>, {
        oidcStore: { peek },
      });

      // This read IS the sweep — peek() bins a stash past its TTL, and the TTL is only
      // ever enforced on read. The callback page is the only other reader, so without
      // this an abandoned sign-in leaves a plaintext PKCE code_verifier on disk until
      // some later save() happens to overwrite it. Deleting the line breaks a promise
      // the CHANGELOG makes to users, and nothing else here would notice.
      expect(peek).toHaveBeenCalledTimes(1);
    });

    it('does not raise an unhandled rejection when the sweep cannot read storage', async () => {
      // Nothing on this page depends on the sweep's answer, so a storage read that
      // rejects must be swallowed at the call site. Asserting the rendered state cannot
      // see this — the page looks identical either way — so listen for the rejection
      // itself. Node reports one only after the turn ends with no handler attached,
      // hence the macrotask below.
      const rejections: unknown[] = [];
      const onRejection = (reason: unknown) => rejections.push(reason);
      process.on('unhandledRejection', onRejection);
      try {
        // A plain function, not vi.fn().mockRejectedValue: vitest attaches its own
        // handler to a mock's returned promise to record settledResults, which marks it
        // handled and would make this assertion pass no matter what the page does.
        const peek = (): Promise<never> =>
          Promise.reject(new Error('storage unavailable'));

        const { cmp } = await renderLogin(
          {} as unknown as Partial<AuthService>,
          { oidcStore: { peek } },
        );
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(rejections).toEqual([]);
        expect(cmp.error()).toBeNull();
      } finally {
        process.off('unhandledRejection', onRejection);
      }
    });

    it('hands the discovered provider to the redirect service, under the busy state', async () => {
      const handoff = new Subject<void>();
      const { cmp, redirect } = await renderOidcReady({
        startOidc: vi.fn(() => handoff),
      });

      cmp.startOidc('create');

      expect(redirect.startOidc).toHaveBeenCalledWith({
        baseUrl: 'https://hs.example',
        metadata: providerAt('https://account.hs.example'),
        mode: 'replace',
        prompt: 'create',
        expectedUserId: null,
      });
      expect(cmp.busy()).toBe(true);

      handoff.complete();
      expect(cmp.busy()).toBe(false);
    });

    describe('re-auth of an account on a server that delegates to another host', () => {
      const PINNED = {
        issuer: 'https://account.matrix.org/',
        clientId: 'c1',
        redirectUri: 'https://app/sso-callback',
        tokenEndpoint: 'https://account.matrix.org/token',
        revocationEndpoint: 'https://account.matrix.org/revoke',
      };

      async function reauth(oidc: object, metadata: object) {
        const rendered = await renderLogin(
          {
            getDelegatedAuthConfig: vi.fn(() => of(metadata as never)),
            getSupportedFlows: vi.fn(() => of([])),
          } as unknown as Partial<AuthService>,
          {
            reauth: '@bob:matrix.org',
            record: {
              baseUrl: 'https://matrix-client.matrix.org',
              userId: '@bob:matrix.org',
              deviceId: 'OLDDEV',
              oidc,
            },
          },
        );
        rendered.fixture.detectChanges();
        fireEvent.click(byTestId(rendered.fixture, 'oidc-continue')!);
        rendered.fixture.detectChanges();
        return rendered;
      }

      it('redirects at once to the provider the account signed in with', async () => {
        const { fixture, redirect } = await reauth(
          PINNED,
          providerAt('https://account.matrix.org'),
        );

        expect(redirect.startOidc).toHaveBeenCalledTimes(1);
        expect(byTestId(fixture, 'oidc-other-site')).toBeNull();
      });

      it.each([
        [
          'the provider changed',
          PINNED,
          {
            ...providerAt('https://account.matrix.org'),
            token_endpoint: 'https://tokens.example/token',
          },
        ],
        [
          'the account has no endpoints saved',
          {
            issuer: PINNED.issuer,
            clientId: 'c1',
            redirectUri: PINNED.redirectUri,
          },
          providerAt('https://account.matrix.org'),
        ],
      ])('asks when %s', async (_, oidc, metadata) => {
        const { fixture, redirect } = await reauth(oidc, metadata);

        expect(redirect.startOidc).not.toHaveBeenCalled();
        expect(byTestId(fixture, 'oidc-other-site')).not.toBeNull();
      });
    });

    it('re-auth reuses the stored device and expects the same account back', async () => {
      const { cmp, redirect } = await renderLogin(
        {
          getDelegatedAuthConfig: vi.fn(() =>
            of(providerAt('https://account.hs.example') as never),
          ),
          getSupportedFlows: vi.fn(() => of([])),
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

      cmp.startOidc();

      expect(redirect.startOidc).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'add',
          deviceId: 'OLDDEV',
          expectedUserId: '@bob:hs',
        }),
      );
    });

    it('shows a failed redirect as a page error and clears busy', async () => {
      const { cmp } = await renderOidcReady({
        startOidc: vi.fn(() => throwError(() => new Error('raw sdk failure'))),
      });

      cmp.startOidc();

      expect(cmp.error()).toBe("We couldn't sign you in. Try again.");
      expect(cmp.busy()).toBe(false);
    });

    it('does nothing without a discovered provider', async () => {
      const { cmp, redirect } = await renderLogin(
        {} as unknown as Partial<AuthService>,
      );
      cmp.baseUrl.set('https://hs.example');

      cmp.startOidc();

      expect(redirect.startOidc).not.toHaveBeenCalled();
    });
  });
});
