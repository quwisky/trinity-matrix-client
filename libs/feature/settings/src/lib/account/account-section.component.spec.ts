import { TestBed } from '@angular/core/testing';
import { NEVER, Subject, of, throwError } from 'rxjs';
import { fireEvent, render, screen } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { MockProvider } from 'ng-mocks';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { AuthService, type AccountServerApi } from '@trinity/data-access/auth';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { TrnToastService } from '@trinity/components/overlay';
import {
  ACCOUNT_DELETION_LAUNCHER,
  ExternalBrowserService,
} from '@trinity/platform-native';
import { ContactAddressesWorkflow } from '@trinity/data-access/contact-addresses';
import { AccountSectionComponent } from './account-section.component';

/**
 * Fill the three password boxes through the form's own fields — the same writable
 * signals the inputs bind to, so a test drives the component the way a user would
 * rather than through an accessor that exists only for tests.
 */
function fill(
  cmp: AccountSectionComponent,
  values: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
  },
): void {
  cmp.form.currentPassword().value.set(values.currentPassword);
  cmp.form.newPassword().value.set(values.newPassword);
  cmp.form.confirmPassword().value.set(values.confirmPassword);
}

describe('AccountSectionComponent', () => {
  beforeEach(() => vi.clearAllMocks());

  /** `null` leaves the server's answer pending. */
  async function renderSection(
    api: AccountServerApi | null = { kind: 'legacy' },
  ) {
    const activeUserId = signal('@alice:example.org');
    const result = await render(AccountSectionComponent, {
      providers: [
        provideI18nTesting(['common', 'settings']),
        // Read on construction, so it must be stubbed before render.
        MockProvider(AuthService, {
          accountManagementFor: vi.fn(() => (api ? of(api) : NEVER)),
        }),
        MockProvider(MatrixClientService, {
          activeUserId: activeUserId.asReadonly(),
        }),
        MockProvider(TrnToastService),
        MockProvider(ExternalBrowserService, { open: vi.fn(() => of(true)) }),
        {
          provide: ContactAddressesWorkflow,
          useValue: {
            load: vi.fn(() =>
              of({ kind: 'loaded', addresses: [], canChange: true }),
            ),
          },
        },
        {
          provide: ACCOUNT_DELETION_LAUNCHER,
          useValue: { plan: vi.fn(() => of({ kind: 'in-app' })) },
        },
      ],
    });
    const auth = TestBed.inject(AuthService);
    const toast = TestBed.inject(TrnToastService);
    const externalBrowser = TestBed.inject(ExternalBrowserService);
    // changePassword is a cold Observable the component feeds to runWithBusy.
    vi.mocked(auth.changePassword).mockReturnValue(of(undefined));
    return {
      ...result,
      cmp: result.fixture.componentInstance,
      auth,
      toast,
      externalBrowser,
      activeUserId,
    };
  }

  it('asks about the server of the account it shows', async () => {
    const { auth } = await renderSection();

    expect(auth.accountManagementFor).toHaveBeenCalledWith(
      '@alice:example.org',
    );
  });

  it('shows the Email addresses group for legacy accounts', async () => {
    await renderSection();
    expect(
      screen.getByRole('heading', { name: 'Email addresses' }),
    ).toBeTruthy();
  });

  it('shows no Email addresses group before the server answers', async () => {
    await renderSection(null);
    expect(
      screen.queryByRole('heading', { name: 'Email addresses' }),
    ).toBeNull();
  });

  it('shows the provider line in the Email addresses group on oauth', async () => {
    await renderSection({ kind: 'oauth', management: null, isMas: false });
    expect(
      screen.getByText(
        'Your email addresses are managed by your identity provider.',
      ),
    ).toBeTruthy();
  });

  it('ends with the Delete account group for the account it shows', async () => {
    await renderSection();

    expect(
      screen.getByRole('heading', { name: 'Delete account' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Close @alice:example.org for good. This can’t be undone.',
      ),
    ).toBeTruthy();
  });

  it('hides the password form on an OAuth server that publishes no account page', async () => {
    await renderSection({ kind: 'oauth', management: null, isMas: false });

    expect(screen.queryByTestId('change-password')).toBeNull();
    expect(screen.queryByTestId('manage-account')).toBeNull();
  });

  it('shows a provider link (no password form) for an account on an OAuth server', async () => {
    const { cmp, externalBrowser } = await renderSection({
      kind: 'oauth',
      management: {
        url: 'https://op.example/account',
        actionsSupported: [],
      },
      isMas: false,
    });

    expect(cmp.accountManagement()?.url).toBe('https://op.example/account');
    // The in-app password form is replaced by the "Manage account" link.
    expect(screen.queryByTestId('change-password')).toBeNull();
    expect(screen.getByTestId('manage-account')).toBeTruthy();

    cmp.openAccountManagement();
    expect(externalBrowser.open).toHaveBeenCalledWith(
      'https://op.example/account',
    );
  });

  it('says so when no browser could open the account page', async () => {
    const { cmp, externalBrowser, toast } = await renderSection({
      kind: 'oauth',
      management: { url: 'https://op.example/account', actionsSupported: [] },
      isMas: false,
    });
    vi.mocked(externalBrowser.open).mockReturnValue(of(false));

    cmp.openAccountManagement();

    expect(toast.show).toHaveBeenCalledWith(
      'Trinity Chat couldn’t open the page in your browser. Try again.',
      expect.objectContaining({ variant: 'danger' }),
    );
  });

  it('offers no account controls until the server can be asked, then tries again', async () => {
    const { auth } = await renderSection({ kind: 'unknown' });

    expect(screen.queryByTestId('change-password')).toBeNull();
    expect(screen.queryByTestId('manage-account')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Delete account' }),
    ).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Email addresses' }),
    ).toBeNull();
    expect(screen.getByTestId('account-options-unknown').textContent).toContain(
      'Trinity Chat couldn’t load the account options from example.org.',
    );

    vi.mocked(auth.accountManagementFor).mockReturnValue(
      of({ kind: 'legacy' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByTestId('change-password');

    expect(auth.accountManagementFor).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('account-options-unknown')).toBeNull();
    expect(screen.getByTestId('account-options-status').textContent).toContain(
      'Account options loaded.',
    );
  });

  it('keeps the message and Try again in place while it asks again', async () => {
    const { auth, fixture } = await renderSection({ kind: 'unknown' });
    const retry = screen.getByRole('button', { name: 'Try again' });

    vi.mocked(auth.accountManagementFor).mockReturnValue(NEVER);
    fireEvent.click(retry);
    await fixture.whenStable();

    expect(screen.getByRole('button', { name: 'Try again' })).toBe(retry);
    expect(screen.queryByTestId('change-password')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Trying again…');
  });

  it('says so when asking again fails again', async () => {
    const { fixture } = await renderSection({ kind: 'unknown' });

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await fixture.whenStable();

    expect(screen.getByRole('status').textContent).toContain(
      'Still couldn’t load the account options.',
    );
  });

  it('shows no account controls and no Delete account until the server answers', async () => {
    await renderSection(null);

    expect(screen.queryByTestId('change-password')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Delete account' }),
    ).toBeNull();
  });

  it('reveals each password field from a toggle inside that field', async () => {
    const { fixture } = await renderSection();
    const field = (id: string) => screen.getByTestId(id) as HTMLInputElement;
    const toggles = screen.getAllByRole('button', { name: 'Show password' });
    expect(toggles).toHaveLength(3);
    const [currentToggle] = toggles;

    expect(field('current-password').parentElement?.localName).toBe(
      'trn-password-input',
    );
    expect(
      field('current-password').parentElement?.contains(currentToggle),
    ).toBe(true);
    expect(field('current-password').type).toBe('password');
    expect(field('new-password').type).toBe('password');
    expect(field('confirm-password').type).toBe('password');

    fireEvent.click(currentToggle);
    fixture.detectChanges();

    expect(field('current-password').type).toBe('text');
    expect(field('new-password').type).toBe('password');
    expect(field('confirm-password').type).toBe('password');
    expect(currentToggle.getAttribute('aria-label')).toBe('Hide password');
    expect(currentToggle.getAttribute('aria-pressed')).toBe('true');
  });

  it('changes the password, clears the form, and toasts on success', async () => {
    const { cmp, auth, toast } = await renderSection();
    fill(cmp, {
      currentPassword: 'old-pw',
      newPassword: 'new-secret-pw',
      confirmPassword: 'new-secret-pw',
    });

    // Typing into a field and leaving it is what marks it touched in the browser;
    // value.set() alone never does, so without this the assertion below cannot fail.
    cmp.form().markAsTouched();

    cmp.submit();

    expect(auth.changePassword).toHaveBeenCalledWith('old-pw', 'new-secret-pw');
    expect(cmp.form.newPassword().value()).toBe(''); // reset()
    // Cleared AND untouched. Emptying the values alone leaves three now-invalid
    // required fields marked touched, which is a primed error state — the reason
    // this asserts the flag and not just the value.
    expect(cmp.form.newPassword().touched()).toBe(false);
    expect(cmp.form.currentPassword().touched()).toBe(false);
    expect(cmp.error()).toBeNull();
    expect(toast.show).toHaveBeenCalledWith(
      'Password changed for @alice:example.org.',
      expect.objectContaining({ variant: 'success' }),
    );
  });

  /** Alice's change is sent and still unanswered when Bob becomes the shown account. */
  async function switchWhileChanging() {
    const section = await renderSection();
    const change = new Subject<void>();
    vi.mocked(section.auth.changePassword).mockReturnValue(change);
    fill(section.cmp, {
      currentPassword: 'alice-pw',
      newPassword: 'new-secret-pw',
      confirmPassword: 'new-secret-pw',
    });
    section.cmp.submit();

    section.activeUserId.set('@bob:example.org');
    TestBed.tick();
    fill(section.cmp, {
      currentPassword: 'bob-pw',
      newPassword: 'bob-new-secret-pw',
      confirmPassword: 'bob-new-secret-pw',
    });
    return { ...section, change };
  }

  it('names the account whose password changed and keeps what was typed for the account now shown', async () => {
    const { cmp, toast, change } = await switchWhileChanging();

    change.next();
    change.complete();

    expect(cmp.form.currentPassword().value()).toBe('bob-pw');
    expect(cmp.form.newPassword().value()).toBe('bob-new-secret-pw');
    expect(toast.show).toHaveBeenCalledWith(
      'Password changed for @alice:example.org.',
      expect.objectContaining({ variant: 'success' }),
    );
  });

  it('reports a failed change for another account in a toast, not under the form now shown', async () => {
    const { cmp, toast, change } = await switchWhileChanging();

    change.error(new Error('Your current password is incorrect.'));

    expect(cmp.error()).toBeNull();
    expect(toast.show).toHaveBeenCalledWith(
      'Password not changed for @alice:example.org: Your current password is incorrect.',
      expect.objectContaining({ variant: 'danger' }),
    );
    expect(cmp.form.currentPassword().value()).toBe('bob-pw');
  });

  it('tells a password manager which account the form is for', async () => {
    const { activeUserId, fixture } = await renderSection();
    const username = () =>
      fixture.nativeElement.querySelector(
        'input[autocomplete="username"]',
      ) as HTMLInputElement;

    expect(username().value).toBe('@alice:example.org');
    expect(username().readOnly).toBe(true);

    activeUserId.set('@bob:example.org');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(username().value).toBe('@bob:example.org');
  });

  it('forgets a password typed for one account when another becomes active', async () => {
    const { cmp, auth, activeUserId } = await renderSection();
    fill(cmp, {
      currentPassword: 'alice-pw',
      newPassword: 'new-secret-pw',
      confirmPassword: 'new-secret-pw',
    });
    cmp.form().markAsTouched();

    // A notification click switches account under the open Settings dialog.
    activeUserId.set('@bob:example.org');
    cmp.submit();

    expect(auth.changePassword).not.toHaveBeenCalled();
    expect(cmp.form.currentPassword().value()).toBe('');

    TestBed.tick();
    expect(cmp.form.currentPassword().touched()).toBe(false);
    expect(cmp.error()).toBeNull();
  });

  it('refuses a mismatched confirmation without calling the service', async () => {
    const { cmp, auth } = await renderSection();
    fill(cmp, {
      currentPassword: 'old-pw',
      newPassword: 'new-secret-pw',
      confirmPassword: 'different-pw',
    });

    cmp.submit();

    expect(cmp.error()).toContain('don’t match');
    expect(auth.changePassword).not.toHaveBeenCalled();
  });

  it('refuses reusing the current password', async () => {
    const { cmp, auth } = await renderSection();
    fill(cmp, {
      currentPassword: 'same-secret-pw',
      newPassword: 'same-secret-pw',
      confirmPassword: 'same-secret-pw',
    });

    cmp.submit();

    expect(cmp.error()).toContain('different');
    expect(auth.changePassword).not.toHaveBeenCalled();
  });

  it('blocks a too-short new password (form invalid)', async () => {
    const { cmp, auth } = await renderSection();
    fill(cmp, {
      currentPassword: 'old-pw',
      newPassword: 'short',
      confirmPassword: 'short',
    });

    cmp.submit();

    expect(cmp.error()).toContain('at least');
    expect(auth.changePassword).not.toHaveBeenCalled();
  });

  it('shows the service error inline and keeps the form intact', async () => {
    const { cmp, auth, toast } = await renderSection();
    vi.mocked(auth.changePassword).mockReturnValue(
      throwError(() => new Error('Your current password is incorrect.')),
    );
    fill(cmp, {
      currentPassword: 'wrong-pw',
      newPassword: 'new-secret-pw',
      confirmPassword: 'new-secret-pw',
    });

    cmp.submit();

    expect(cmp.error()).toBe('Your current password is incorrect.');
    expect(cmp.form.newPassword().value()).toBe('new-secret-pw'); // not reset
    expect(toast.show).not.toHaveBeenCalled();
  });
});
