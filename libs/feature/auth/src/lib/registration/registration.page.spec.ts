import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import {
  AuthService,
  AUTHENTICATION_HOMESERVER_DISCOVERY,
  RegistrationService,
  type RegistrationStage,
} from '@trinity/data-access/auth';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { ExternalBrowserService } from '@trinity/platform-native';
import { fireEvent, render } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RegistrationPage } from './registration.page';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';

describe('RegistrationPage', () => {
  let stage: WritableSignal<RegistrationStage>;
  let busy: WritableSignal<boolean>;
  let error: WritableSignal<string | null>;

  beforeEach(() => {
    stage = signal<RegistrationStage>({ kind: 'idle' });
    busy = signal(false);
    error = signal<string | null>(null);
  });

  async function renderPage(
    options: {
      add?: boolean;
      homeserver?: string;
      liveAccount?: boolean;
    } = {},
  ) {
    const queryParamMap = {
      get: (key: string) =>
        key === 'homeserver' ? (options.homeserver ?? 'example.org') : null,
      has: (key: string) => key === 'add' && !!options.add,
    };
    const registration = {
      stage: stage.asReadonly(),
      busy: busy.asReadonly(),
      error: error.asReadonly(),
      getAvailability: vi.fn(() => of('open' as const)),
      begin: vi.fn(() => of(undefined)),
      provideEmail: vi.fn(),
      acceptTerms: vi.fn(() => of(undefined)),
      submitRegistrationToken: vi.fn(() => of(undefined)),
      resendEmail: vi.fn(() => of(undefined)),
      poll: vi.fn(() => of(undefined)),
      retryEstablishment: vi.fn(() => of(undefined)),
      cancel: vi.fn(),
    };
    const { fixture } = await render(RegistrationPage, {
      providers: [
        provideI18nTesting(['common', 'auth']),
        MockProvider(AuthService, {
          getSupportedFlows: vi.fn(() => of(['m.login.password'])),
          getDelegatedAuthConfig: vi.fn(() => of(null)),
        }),
        {
          provide: AUTHENTICATION_HOMESERVER_DISCOVERY,
          useValue: {
            discover: vi.fn(() =>
              of({ domain: 'example.org', baseUrl: 'https://hs.example' }),
            ),
          },
        },
        { provide: RegistrationService, useValue: registration },
        MockProvider(AccountRuntimeService, {
          hasActiveAccount: signal(options.liveAccount ?? false).asReadonly(),
        }),
        MockProvider(ExternalBrowserService, {
          open: vi.fn(() => of(true)),
        }),
        MockProvider(Router),
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap } } },
      ],
    });
    return {
      fixture,
      cmp: fixture.componentInstance,
      registration,
      router: TestBed.inject(Router),
      browser: TestBed.inject(ExternalBrowserService),
    };
  }

  it('rediscovers the selected homeserver and renders account credentials', async () => {
    const { fixture, cmp, registration } = await renderPage();
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;

    expect(cmp.baseUrl()).toBe('https://hs.example');
    expect(registration.getAvailability).toHaveBeenCalledWith(
      'https://hs.example',
    );
    expect(root.querySelector('h1')?.textContent).toContain(
      'Create a Trinity account',
    );
    expect(root.querySelector('#registration-username')).not.toBeNull();
    expect(root.querySelector('#registration-password')).toHaveAttribute(
      'autocomplete',
      'new-password',
    );
  });

  it('reveals the password from a toggle inside the password field', async () => {
    const { fixture } = await renderPage();
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const input = root.querySelector<HTMLInputElement>(
      '#registration-password',
    );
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
  });

  it('adds the new account when someone already signed in opens plain /register', async () => {
    const { cmp, registration } = await renderPage({ liveAccount: true });
    cmp.credentialsForm.username().value.set('alice');
    cmp.credentialsForm.password().value.set('secret');
    cmp.credentialsForm.confirmPassword().value.set('secret');

    cmp.createAccount();

    expect(registration.begin).toHaveBeenCalledWith(
      'https://hs.example',
      'alice',
      'secret',
      'example.org',
      'add',
    );
  });

  it('does not start registration when password confirmation differs', async () => {
    const { fixture, cmp, registration } = await renderPage();
    cmp.credentialsForm.username().value.set('alice');
    cmp.credentialsForm.password().value.set('first');
    cmp.credentialsForm.confirmPassword().value.set('second');

    cmp.createAccount();
    await fixture.whenStable();

    expect(registration.begin).not.toHaveBeenCalled();
    expect(cmp.credentialsForm.confirmPassword().errors()[0]?.message).toBe(
      'Passwords do not match.',
    );
  });

  it('renders and describes every invalid credential field after submission', async () => {
    const { fixture, cmp, registration } = await renderPage();

    cmp.createAccount();
    await fixture.whenStable();

    const root = fixture.nativeElement as HTMLElement;
    expect(registration.begin).not.toHaveBeenCalled();
    expect(
      root.querySelector('#registration-username-error')?.textContent,
    ).toContain('Choose a username.');
    expect(
      root.querySelector('#registration-password-error')?.textContent,
    ).toContain('Choose a password.');
    expect(
      root.querySelector('#registration-confirm-password-error')?.textContent,
    ).toContain('Confirm your password.');
    expect(root.querySelector('#registration-password')).toHaveAttribute(
      'aria-describedby',
      'registration-password-error',
    );
  });

  describe('focus', () => {
    it('starts in the first field once the homeserver is checked', async () => {
      const { fixture } = await renderPage();
      await fixture.whenStable();

      expect(document.activeElement?.id).toBe('registration-username');
    });

    it.each<[RegistrationStage, string]>([
      [
        { kind: 'email-address' },
        'This homeserver requires an email address to verify your registration.',
      ],
      [
        { kind: 'registration-token', authType: 'm.login.registration_token' },
        'This homeserver requires an invitation or registration token.',
      ],
    ])('moves to what the homeserver asks for next: %o', async (next, copy) => {
      const { fixture, cmp } = await renderPage();
      await fixture.whenStable();
      cmp.started.set(true);
      busy.set(true);
      await fixture.whenStable();

      stage.set(next);
      busy.set(false);
      await fixture.whenStable();

      expect(document.activeElement?.textContent?.trim()).toBe(copy);
    });

    it('returns to the step when the homeserver asks for the same one again', async () => {
      const { fixture, cmp } = await renderPage();
      cmp.started.set(true);
      stage.set({
        kind: 'registration-token',
        authType: 'm.login.registration_token',
      });
      await fixture.whenStable();
      (document.activeElement as HTMLElement).blur();

      busy.set(true);
      await fixture.whenStable();
      busy.set(false);
      await fixture.whenStable();

      expect(document.activeElement?.className).toContain(
        'registration-card__copy',
      );
    });

    it('moves to the first field with a mistake', async () => {
      const { fixture, cmp } = await renderPage();
      await fixture.whenStable();
      cmp.credentialsForm.username().value.set('alice');

      cmp.createAccount();
      await fixture.whenStable();
      expect(document.activeElement?.id).toBe('registration-password');

      cmp.started.set(true);
      stage.set({
        kind: 'registration-token',
        authType: 'm.login.registration_token',
      });
      await fixture.whenStable();
      cmp.submitToken();
      await fixture.whenStable();
      expect(document.activeElement?.id).toBe('registration-token');

      stage.set({ kind: 'email-address' });
      await fixture.whenStable();
      cmp.provideEmail();
      await fixture.whenStable();
      expect(document.activeElement?.id).toBe('registration-email');
    });
  });

  it('renders and describes invalid email and token stage fields', async () => {
    const { fixture, cmp, registration } = await renderPage();
    cmp.started.set(true);
    stage.set({ kind: 'email-address' });
    await fixture.whenStable();

    cmp.provideEmail();
    await fixture.whenStable();
    let root = fixture.nativeElement as HTMLElement;
    expect(registration.provideEmail).not.toHaveBeenCalled();
    expect(
      root.querySelector('#registration-email-error')?.textContent,
    ).toContain('Enter your email address.');
    expect(root.querySelector('#registration-email')).toHaveAttribute(
      'aria-describedby',
      'registration-email-error',
    );

    stage.set({
      kind: 'registration-token',
      authType: 'm.login.registration_token',
    });
    await fixture.whenStable();
    cmp.submitToken();
    await fixture.whenStable();
    root = fixture.nativeElement as HTMLElement;
    expect(registration.submitRegistrationToken).not.toHaveBeenCalled();
    expect(
      root.querySelector('#registration-token-error')?.textContent,
    ).toContain('Enter the registration token.');
    expect(root.querySelector('#registration-token')).toHaveAttribute(
      'aria-describedby',
      'registration-token-error',
    );
  });

  it('preserves add-account mode and enters encryption setup after success', async () => {
    const { fixture, cmp, registration, router } = await renderPage({
      add: true,
      homeserver: 'https://localhost:8448',
    });
    cmp.credentialsForm.username().value.set('alice');
    cmp.credentialsForm.password().value.set('secret');
    cmp.credentialsForm.confirmPassword().value.set('secret');

    cmp.createAccount();
    await fixture.whenStable();

    expect(registration.begin).toHaveBeenCalledWith(
      'https://hs.example',
      'alice',
      'secret',
      'localhost',
      'add',
    );
    expect(router.navigateByUrl).toHaveBeenCalledWith('/encryption/setup', {
      replaceUrl: true,
    });
  });

  it('registers on a server typed with its port, not on the port', async () => {
    const { fixture, cmp, registration } = await renderPage({
      homeserver: 'example.org:8448',
    });
    cmp.credentialsForm.username().value.set('alice');
    cmp.credentialsForm.password().value.set('secret');
    cmp.credentialsForm.confirmPassword().value.set('secret');

    cmp.createAccount();
    await fixture.whenStable();

    expect(registration.begin).toHaveBeenCalledWith(
      'https://hs.example',
      'alice',
      'secret',
      'example.org:8448',
      'replace',
    );
  });

  it('requires explicit terms consent before submitting the stage', async () => {
    const { fixture, cmp, registration } = await renderPage();
    cmp.started.set(true);
    stage.set({
      kind: 'terms',
      policies: [
        {
          id: 'privacy',
          name: 'Privacy policy',
          url: 'https://hs/privacy',
          version: '1',
        },
        {
          id: 'terms',
          name: 'Terms of service',
          url: 'https://hs/terms',
          version: '2',
        },
      ],
    });
    await fixture.whenStable();

    cmp.acceptTerms();
    expect(registration.acceptTerms).not.toHaveBeenCalled();

    cmp.togglePolicy(
      {
        id: 'privacy',
        name: 'Privacy policy',
        url: 'https://hs/privacy',
        version: '1',
      },
      true,
    );
    cmp.acceptTerms();
    expect(registration.acceptTerms).not.toHaveBeenCalled();

    cmp.togglePolicy(
      {
        id: 'terms',
        name: 'Terms of service',
        url: 'https://hs/terms',
        version: '2',
      },
      true,
    );
    cmp.acceptTerms();
    expect(registration.acceptTerms).toHaveBeenCalledOnce();
  });

  it('renders a homeserver rejection message for the active UIA stage', async () => {
    const { fixture, cmp } = await renderPage();
    cmp.started.set(true);
    stage.set({
      kind: 'registration-token',
      authType: 'm.login.registration_token',
      message: 'That registration token has expired.',
    });
    await fixture.whenStable();

    const alert = (fixture.nativeElement as HTMLElement).querySelector(
      '.registration-card__stage-error[role="alert"]',
    );
    expect(alert?.textContent).toContain(
      'That registration token has expired.',
    );
  });

  it('names the account that exists on the homeserver after the sentence', async () => {
    const { fixture, cmp } = await renderPage();
    cmp.started.set(true);
    stage.set({
      kind: 'session-error',
      userId: '@alice:example.org',
      retryable: true,
    });
    await fixture.whenStable();

    const copy = (fixture.nativeElement as HTMLElement).querySelector(
      '.registration-card__copy',
    );
    expect(copy?.querySelector('strong')?.textContent).toBe(
      '@alice:example.org',
    );
    expect(copy?.textContent).toMatch(
      /This Matrix account exists on the homeserver:\s+@alice:example\.org/,
    );
  });

  it('opens hosted fallback externally before enabling its completion poll', async () => {
    const { fixture, cmp, registration, browser } = await renderPage();
    cmp.started.set(true);
    stage.set({
      kind: 'fallback',
      authType: 'm.login.recaptcha',
      url: 'https://hs/_matrix/client/v3/auth/m.login.recaptcha/fallback/web',
    });
    await fixture.whenStable();

    const root = fixture.nativeElement as HTMLElement;
    const complete = Array.from(root.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('I completed this step'),
    );
    expect(complete?.disabled).toBe(true);

    cmp.openFallback(
      'https://hs/_matrix/client/v3/auth/m.login.recaptcha/fallback/web',
    );
    await fixture.whenStable();

    expect(browser.open).toHaveBeenCalled();
    expect(cmp.fallbackOpened()).toBe(true);
    cmp.poll();
    expect(registration.poll).toHaveBeenCalledOnce();

    stage.set({
      kind: 'fallback',
      authType: 'm.login.sso',
      url: 'https://hs/_matrix/client/v3/auth/m.login.sso/fallback/web',
    });
    await fixture.whenStable();
    expect(cmp.fallbackOpened()).toBe(false);
    const nextComplete = Array.from(root.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('I completed this step'),
    );
    expect(nextComplete?.disabled).toBe(true);
  });
});
