import { TestBed } from '@angular/core/testing';
import { AuthService } from '@trinity/data-access/auth';
import { fireEvent, screen } from '@trinity/testing';
import { ConnectionError } from '@trinity/util/matrix';
import { NEVER, defer, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { READY_OUTCOME, renderLogin } from './login-page.spec-harness';

const MENTION_HISTORY_LOSS =
  "This also deletes this account's mention history on this device.";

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
  describe('a re-auth as a new device', () => {
    const NEW_DEVICE_COPY =
      "Sign in again to reconnect this account. This device will need to be verified again. Messages that aren't in key backup won't be readable on this device afterwards.";
    const RECORD = {
      baseUrl: 'https://hs.example',
      userId: '@bob:hs',
      deviceId: 'OLDDEV',
    };
    const subtitle = (
      fixture: Awaited<ReturnType<typeof renderLogin>>['fixture'],
    ): string => {
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement)
        .querySelector('.login-card__subtitle')!
        .textContent!.replace(/\s+/g, ' ')
        .trim();
    };
    const passwordAuth = (outcome: unknown) =>
      ({
        getSupportedFlows: vi.fn(() => of(['m.login.password'])),
        getDelegatedAuthConfig: vi.fn(() => of(null)),
        loginWithPassword: vi.fn(() => of(outcome)),
      }) as unknown as Partial<AuthService>;
    const NO_KEYS = { kind: 'new-device-required', accountId: '@bob:hs' };

    it('shows that the device will need verifying on a new-device re-auth only', async () => {
      const auth = passwordAuth(READY_OUTCOME);
      const newDevice = await renderLogin(auth, {
        reauth: '@bob:hs',
        newDevice: true,
        record: RECORD,
        mentionHistory: false,
      });
      expect(subtitle(newDevice.fixture)).toBe(NEW_DEVICE_COPY);
      TestBed.resetTestingModule();

      const sameDevice = await renderLogin(auth, {
        reauth: '@bob:hs',
        record: RECORD,
      });
      expect(subtitle(sameDevice.fixture)).toBe(
        'Sign in again to reconnect this account',
      );
      TestBed.resetTestingModule();

      // The parameter means nothing outside a re-auth.
      const plain = await renderLogin(auth, { newDevice: true });
      plain.cmp.baseUrl.set('https://hs.example');
      expect(subtitle(plain.fixture)).toBe('Sign in to your account');
    });

    describe('mention history', () => {
      const WITH_LOSS = `${NEW_DEVICE_COPY} ${MENTION_HISTORY_LOSS}`;

      it('device=new re-auth adds the sentence only with history', async () => {
        const auth = passwordAuth(READY_OUTCOME);
        const held = await renderLogin(auth, {
          reauth: '@bob:hs',
          newDevice: true,
          record: RECORD,
          mentionHistory: true,
        });
        expect(subtitle(held.fixture)).toBe(WITH_LOSS);
        expect(held.cmp.reauthDeletesMentionHistory()).toBe(true);
        TestBed.resetTestingModule();

        const none = await renderLogin(auth, {
          reauth: '@bob:hs',
          newDevice: true,
          record: RECORD,
          mentionHistory: false,
        });
        expect(subtitle(none.fixture)).toBe(NEW_DEVICE_COPY);
      });

      it('a re-auth whose keys cannot be unlocked adds it too', async () => {
        const { fixture, cmp } = await renderLogin(
          passwordAuth(READY_OUTCOME),
          {
            reauth: '@bob:hs',
            record: RECORD,
            reusableDevice: null,
            mentionHistory: true,
          },
        );

        expect(cmp.reauthDeletesMentionHistory()).toBe(true);
        expect(subtitle(fixture)).toBe(
          `Sign in again to reconnect this account. ${MENTION_HISTORY_LOSS}`,
        );
      });

      it('a re-auth that keeps its device does not', async () => {
        const { fixture, cmp } = await renderLogin(
          passwordAuth(READY_OUTCOME),
          {
            reauth: '@bob:hs',
            record: RECORD,
            mentionHistory: true,
          },
        );

        expect(cmp.reauthDeletesMentionHistory()).toBe(false);
        expect(subtitle(fixture)).toBe(
          'Sign in again to reconnect this account',
        );
      });

      it('the server deleting the device adds it, in what focus moves to', async () => {
        const { fixture, cmp } = await renderLogin(passwordAuth(NO_KEYS), {
          reauth: '@bob:hs',
          record: RECORD,
          mentionHistory: true,
        });
        expect(subtitle(fixture)).not.toContain(MENTION_HISTORY_LOSS);

        cmp.loginPassword();

        expect(subtitle(fixture)).toBe(WITH_LOSS);
      });

      it('an unread count shows the sentence on a re-auth that moves device', async () => {
        const { fixture } = await renderLogin(passwordAuth(READY_OUTCOME), {
          reauth: '@bob:hs',
          newDevice: true,
          record: RECORD,
        });

        expect(subtitle(fixture)).toBe(WITH_LOSS);
      });

      it('a device read that fails keeps the device, as an unreachable key does', async () => {
        const auth = passwordAuth(READY_OUTCOME);
        const { cmp } = await renderLogin(auth, {
          reauth: '@bob:hs',
          record: RECORD,
          reusableFails: true,
          mentionHistory: true,
        });

        expect(cmp.reauthDeletesMentionHistory()).toBe(false);
        // …and the page goes on to offer the sign-in rather than stranding.
        expect(cmp.passwordSupported()).toBe(true);
        expect(cmp.error()).toBeNull();
        cmp.loginPassword();
        expect(auth.loginWithPassword).toHaveBeenLastCalledWith(
          'https://hs.example',
          '@bob:hs',
          '',
          'OLDDEV',
          '@bob:hs',
          undefined,
        );
      });

      it('a plain sign-in has no sentence', async () => {
        const { fixture, cmp } = await renderLogin(
          passwordAuth(READY_OUTCOME),
          { newDevice: true, mentionHistory: true },
        );
        cmp.baseUrl.set('https://hs.example');

        expect(subtitle(fixture)).toBe('Sign in to your account');
      });
    });

    it('sends the person to the new-device sign-in after a password re-auth', async () => {
      const auth = passwordAuth(NO_KEYS);
      const { fixture, cmp, router } = await renderLogin(auth, {
        reauth: '@bob:hs',
        record: RECORD,
        mentionHistory: false,
      });
      const navigate = vi.spyOn(router, 'navigateByUrl');

      cmp.loginPassword();

      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        '/login?reauth=%40bob%3Ahs&device=new',
        { replaceUrl: true },
      );
      // The router keeps this page, so the page itself moves on to the new device.
      expect(subtitle(fixture)).toBe(NEW_DEVICE_COPY);
      await fixture.whenStable();
      expect(document.activeElement).toBe(
        (fixture.nativeElement as HTMLElement).querySelector(
          '.login-card__subtitle',
        ),
      );
      cmp.loginPassword();
      expect(auth.loginWithPassword).toHaveBeenLastCalledWith(
        'https://hs.example',
        '@bob:hs',
        '',
        undefined,
        '@bob:hs',
        undefined,
      );
    });

    it('opens the rooms after a sign-in that kept its device', async () => {
      const { cmp, router } = await renderLogin(passwordAuth(READY_OUTCOME), {
        reauth: '@bob:hs',
        record: RECORD,
      });
      const navigate = vi.spyOn(router, 'navigateByUrl');

      cmp.loginPassword();

      expect(navigate).toHaveBeenCalledExactlyOnceWith('/rooms', {
        replaceUrl: true,
      });
      expect(cmp.reauthAsNewDevice()).toBe(false);
    });
  });

  describe('a re-auth whose account is no longer stored', () => {
    const notStored = (liveAccount: boolean) =>
      renderLogin(
        {
          getSupportedFlows: vi.fn(() => of([])),
          getDelegatedAuthConfig: vi.fn(() => of(null)),
        } as unknown as Partial<AuthService>,
        { reauth: '@gone:hs', record: null, liveAccount },
      );

    it('falls back to the plain login with no live account', async () => {
      const { fixture, cmp, router } = await notStored(false);
      fixture.detectChanges();

      expect(router.navigateByUrl).toHaveBeenCalledExactlyOnceWith('/login', {
        replaceUrl: true,
      });
      expect(cmp.reauthUserId()).toBeNull();
      expect(cmp.error()).toBe('That account is no longer stored.');
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('#homeserver'),
      ).not.toBeNull();
      // Nothing of the missing account carries over into a sign-in on this page.
      expect(cmp.credentialsForm.username().value()).toBe('');
    });

    it('stays put with a live account, whose Cancel returns to it', async () => {
      const { fixture, cmp, router } = await notStored(true);
      fixture.detectChanges();

      expect(router.navigateByUrl).not.toHaveBeenCalled();
      expect(cmp.reauthUserId()).toBe('@gone:hs');
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="cancel-add"]',
        ),
      ).not.toBeNull();
    });
  });

  describe('a re-auth opened without a connection', () => {
    const RECORD = {
      baseUrl: 'https://hs.example',
      userId: '@bob:hs',
      deviceId: 'OLDDEV',
    };
    async function renderOffline() {
      let online = false;
      const answer = <T>(value: T) =>
        defer(() =>
          online ? of(value) : throwError(() => new ConnectionError('offline')),
        );
      const page = await renderLogin(
        {
          getSupportedFlows: vi.fn(() => answer(['m.login.password'])),
          getDelegatedAuthConfig: vi.fn(() => answer(null)),
        } as unknown as Partial<AuthService>,
        { reauth: '@bob:hs', record: RECORD },
      );
      page.fixture.detectChanges();
      return { ...page, connect: () => (online = true) };
    }
    const tryAgain = () =>
      screen.queryByRole<HTMLButtonElement>('button', { name: 'Try again' });

    it('says the homeserver could not be reached and tries again when asked', async () => {
      const { fixture, cmp, connect } = await renderOffline();
      expect(cmp.error()).toBe('Check your connection and try again.');

      connect();
      fireEvent.click(tryAgain()!);
      await vi.waitFor(() => expect(cmp.passwordSupported()).toBe(true));
      fixture.detectChanges();

      expect(cmp.error()).toBeNull();
      expect(tryAgain()).toBeNull();
    });

    it('moves focus to the step once a try that was asked for ends', async () => {
      const { fixture, connect } = await renderOffline();

      fireEvent.click(tryAgain()!);
      fixture.detectChanges();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(document.activeElement).toBe(tryAgain());
      });

      connect();
      fireEvent.click(tryAgain()!);
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(document.activeElement?.textContent?.trim()).toBe(
          'Sign in again to reconnect this account',
        );
      });
    });

    it('tries again by itself when the connection returns', async () => {
      const { cmp, connect } = await renderOffline();

      connect();
      window.dispatchEvent(new Event('online'));

      await vi.waitFor(() => expect(cmp.passwordSupported()).toBe(true));
      expect(cmp.error()).toBeNull();
    });

    it('moves focus to the step when the connection returns while the retry has it', async () => {
      const { fixture, connect } = await renderOffline();
      tryAgain()!.focus();

      connect();
      window.dispatchEvent(new Event('online'));

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(document.activeElement?.textContent?.trim()).toBe(
          'Sign in again to reconnect this account',
        );
      });
    });

    it('leaves focus elsewhere alone when the connection returns', async () => {
      const { fixture, cmp, connect } = await renderOffline();
      const elsewhere = document.body.appendChild(
        document.createElement('button'),
      );
      elsewhere.focus();

      connect();
      window.dispatchEvent(new Event('online'));
      await vi.waitFor(() => expect(cmp.passwordSupported()).toBe(true));
      fixture.detectChanges();
      await fixture.whenStable();

      expect(document.activeElement).toBe(elsewhere);
      elsewhere.remove();
    });

    it('offers no retry once the homeserver has answered', async () => {
      const { fixture, cmp } = await renderLogin(
        {
          getSupportedFlows: vi.fn(() => of([])),
          getDelegatedAuthConfig: vi.fn(() => of(null)),
        } as unknown as Partial<AuthService>,
        { reauth: '@bob:hs', record: RECORD },
      );
      fixture.detectChanges();

      expect(cmp.error()).toBe(
        "This homeserver doesn't offer a sign-in method Trinity Chat supports.",
      );
      expect(tryAgain()).toBeNull();
    });
  });

  describe('removing the account from its re-auth', () => {
    const OIDC_RECORD = {
      baseUrl: 'https://hs.example',
      userId: '@bob:hs',
      deviceId: 'OLDDEV',
      oidc: { issuer: 'https://hs.example/', clientId: 'client' },
    };
    const OIDC_AUTH = {
      getSupportedFlows: vi.fn(() => of([])),
      getDelegatedAuthConfig: vi.fn(() => of(null)),
    } as unknown as Partial<AuthService>;

    function removeButton(
      fixture: Awaited<ReturnType<typeof renderLogin>>['fixture'],
    ): HTMLButtonElement | null {
      fixture.detectChanges();
      return fixture.nativeElement.querySelector(
        '[data-testid="remove-reauth-account"]',
      );
    }

    it('names the account on an OAuth re-auth, which has no username field', async () => {
      const { fixture } = await renderLogin(OIDC_AUTH, {
        reauth: '@bob:hs',
        record: OIDC_RECORD,
      });
      fixture.detectChanges();

      expect(
        fixture.nativeElement
          .querySelector('[data-testid="reauth-account"]')
          ?.textContent?.trim(),
      ).toBe('@bob:hs');
    });

    it('leaves a password re-auth to its username field', async () => {
      const { fixture } = await renderLogin(
        {
          getSupportedFlows: vi.fn(() => of(['m.login.password'])),
          getDelegatedAuthConfig: vi.fn(() => of(null)),
        } as unknown as Partial<AuthService>,
        { reauth: '@bob:hs', record: { ...OIDC_RECORD, oidc: undefined } },
      );
      fixture.detectChanges();

      expect(
        fixture.nativeElement.querySelector('[data-testid="reauth-account"]'),
      ).toBeNull();
    });

    it('names the account on a single sign-on re-auth, which has no username field', async () => {
      const { fixture } = await renderLogin(
        {
          getSupportedFlows: vi.fn(() => of(['m.login.sso'])),
          getDelegatedAuthConfig: vi.fn(() => of(null)),
        } as unknown as Partial<AuthService>,
        { reauth: '@bob:hs', record: { ...OIDC_RECORD, oidc: undefined } },
      );
      fixture.detectChanges();

      expect(
        fixture.nativeElement
          .querySelector('[data-testid="reauth-account"]')
          ?.textContent?.trim(),
      ).toBe('@bob:hs');
    });

    it('offers Remove this account on an OAuth re-auth', async () => {
      const { fixture } = await renderLogin(OIDC_AUTH, {
        reauth: '@bob:hs',
        record: OIDC_RECORD,
      });

      expect(removeButton(fixture)?.textContent?.trim()).toBe(
        'Remove this account',
      );
    });

    it('stays reachable while an unreachable homeserver keeps the page busy', async () => {
      const { fixture, cmp } = await renderLogin(
        {
          getSupportedFlows: vi.fn(() => NEVER),
          getDelegatedAuthConfig: vi.fn(() => NEVER),
        } as unknown as Partial<AuthService>,
        { reauth: '@bob:hs', record: OIDC_RECORD },
      );

      expect(cmp.busy()).toBe(true);
      expect(removeButton(fixture)?.disabled).toBe(false);
    });

    it('offers it on a password re-auth, but not on a plain login', async () => {
      const auth = {
        getSupportedFlows: vi.fn(() => of(['m.login.password'])),
        getDelegatedAuthConfig: vi.fn(() => of(null)),
      } as unknown as Partial<AuthService>;
      const reauth = await renderLogin(auth, {
        reauth: '@bob:hs',
        record: { ...OIDC_RECORD, oidc: undefined },
      });
      expect(removeButton(reauth.fixture)).not.toBeNull();
      TestBed.resetTestingModule();

      const plain = await renderLogin(auth);
      expect(removeButton(plain.fixture)).toBeNull();
    });

    it('removes through the account removal flow', async () => {
      const { fixture, removal, restart } = await renderLogin(OIDC_AUTH, {
        reauth: '@bob:hs',
        record: OIDC_RECORD,
      });

      removeButton(fixture)?.click();

      expect(removal.remove).toHaveBeenCalledExactlyOnceWith('@bob:hs');
      expect(restart.restart).not.toHaveBeenCalled();
      // Kept: nothing is running, so it can be pressed again.
      expect(removeButton(fixture)?.disabled).toBe(false);
    });

    it('stays disabled while the removal runs on in the background', async () => {
      const { fixture, cmp } = await renderLogin(OIDC_AUTH, {
        reauth: '@bob:hs',
        record: OIDC_RECORD,
        removal: of({ kind: 'still-running' }),
      });

      removeButton(fixture)?.click();

      expect(removeButton(fixture)?.disabled).toBe(true);
      expect(cmp.error()).toBe(
        'Removal is still running. If this page doesn’t change, restart Trinity Chat.',
      );
    });

    it('can not start a second removal while one is running', async () => {
      const { fixture } = await renderLogin(OIDC_AUTH, {
        reauth: '@bob:hs',
        record: OIDC_RECORD,
        removal: NEVER,
      });

      removeButton(fixture)?.click();

      expect(removeButton(fixture)?.disabled).toBe(true);
    });

    it('starts afresh once removed with no live account: this page is kept across /login URLs', async () => {
      const { fixture, restart, router } = await renderLogin(OIDC_AUTH, {
        reauth: '@bob:hs',
        record: OIDC_RECORD,
        removal: of({ kind: 'removed', remainingAccountIds: [] }),
      });

      removeButton(fixture)?.click();

      expect(restart.restart).toHaveBeenCalledOnce();
      expect(router.navigateByUrl).not.toHaveBeenCalled();
    });

    it('returns to the app once removed with another account live', async () => {
      const { fixture, restart, router } = await renderLogin(OIDC_AUTH, {
        reauth: '@bob:hs',
        record: OIDC_RECORD,
        liveAccount: true,
        removal: of({ kind: 'removed', remainingAccountIds: ['@me:hs'] }),
      });

      removeButton(fixture)?.click();

      expect(router.navigateByUrl).toHaveBeenCalledExactlyOnceWith('/rooms', {
        replaceUrl: true,
      });
      expect(restart.restart).not.toHaveBeenCalled();
    });

    it("shows the login page's error when the removal outcome is failed", async () => {
      const { fixture, cmp, restart } = await renderLogin(OIDC_AUTH, {
        reauth: '@bob:hs',
        record: OIDC_RECORD,
        removal: of({ kind: 'failed' }),
      });

      removeButton(fixture)?.click();
      fixture.detectChanges();

      expect(cmp.error()).toBe('Unable to remove this account right now.');
      expect(
        fixture.nativeElement.querySelector('[role="alert"]')?.textContent,
      ).toContain('Unable to remove this account right now.');
      expect(removeButton(fixture)?.disabled).toBe(false);
      expect(restart.restart).not.toHaveBeenCalled();
    });
  });
});
