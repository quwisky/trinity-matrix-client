import { Component, signal, type Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { AuthService, type AccountServerApi } from '@trinity/data-access/auth';
import {
  ContactAddressesWorkflow,
  IdentityServerService,
} from '@trinity/data-access/contact-addresses';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  ACCOUNT_DELETION_LAUNCHER,
  ExternalBrowserService,
} from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen, waitFor } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { NEVER, Subject, of } from 'rxjs';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { AccountSectionComponent } from './account-section.component';
import { ChangePasswordSheetComponent } from './change-password-sheet/change-password-sheet.component';

const ALICE = '@alice:example.org';
const BOB = '@bob:example.org';
const PROVIDER_MANAGES =
  'Your password, email addresses and sessions are managed by your sign-in provider.';

/** The section inside a detail pane shaped like the settings layout's. */
@Component({
  imports: [AccountSectionComponent],
  template: `<section aria-label="Account">
    <h1 tabindex="-1">Account</h1>
    <trn-account-settings />
  </section>`,
})
class InSettingsLayoutComponent {}

describe('AccountSectionComponent', () => {
  beforeEach(() => vi.clearAllMocks());

  /** `null` leaves the server's answer pending. */
  async function renderSection(
    api: AccountServerApi | null = { kind: 'legacy' },
    surfaces: Provider[] = [],
  ) {
    const activeUserId = signal(ALICE);
    const result = await render(AccountSectionComponent, {
      providers: [...providers(api, activeUserId), ...surfaces],
    });
    return {
      ...result,
      cmp: result.fixture.componentInstance,
      auth: TestBed.inject(AuthService),
      toast: TestBed.inject(TrnToastService),
      externalBrowser: TestBed.inject(ExternalBrowserService),
      activeUserId,
    };
  }

  function providers(
    api: AccountServerApi | null,
    activeUserId: ReturnType<typeof signal<string>>,
  ) {
    return [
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
    ];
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

  it('shows no address groups for an account its provider manages', async () => {
    await renderSection({ kind: 'oauth', management: null, isMas: false });

    expect(screen.getByText(PROVIDER_MANAGES)).toBeInTheDocument();
    for (const name of ['Email addresses', 'Phone numbers']) {
      expect(screen.queryByRole('heading', { name })).toBeNull();
    }
    expect(
      TestBed.inject(ContactAddressesWorkflow).load,
    ).not.toHaveBeenCalled();
  });

  it('asks nothing about another account’s addresses before its server answers', async () => {
    const { activeUserId, auth, fixture } = await renderSection();
    vi.mocked(auth.accountManagementFor).mockReturnValue(NEVER);

    activeUserId.set(BOB);
    await fixture.whenStable();

    expect(
      TestBed.inject(ContactAddressesWorkflow).load,
    ).toHaveBeenCalledExactlyOnceWith(ALICE);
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

  it('shows only the sentence when the provider publishes no page', async () => {
    await renderSection({ kind: 'oauth', management: null, isMas: false });

    expect(screen.getByText(PROVIDER_MANAGES)).toBeInTheDocument();
    expect(screen.queryByTestId('change-password-open')).toBeNull();
    expect(screen.queryByTestId('manage-account')).toBeNull();
  });

  it('shows one row and no form on an OAuth server', async () => {
    const { externalBrowser } = await renderSection({
      kind: 'oauth',
      management: {
        url: 'https://op.example/account',
        actionsSupported: [],
      },
      isMas: false,
    });

    expect(screen.queryByTestId('change-password-open')).toBeNull();
    expect(screen.queryByTestId('current-password')).toBeNull();
    const row = screen.getByTestId('manage-account');
    expect(row).toHaveTextContent(
      /^Manage account\s*Opens op\.example in your browser$/,
    );
    expect(row).toAppearBefore(screen.getByText(PROVIDER_MANAGES));

    fireEvent.click(row);

    expect(externalBrowser.open).toHaveBeenCalledWith(
      'https://op.example/account',
    );
  });

  it.each(['not a url', 'urn:account'])(
    'leaves out the second line when the page has no readable host: %s',
    async (url) => {
      await renderSection({
        kind: 'oauth',
        management: { url, actionsSupported: [] },
        isMas: false,
      });

      expect(screen.getByTestId('manage-account')).toHaveTextContent(
        /^Manage account$/,
      );
    },
  );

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

    expect(screen.queryByTestId('change-password-open')).toBeNull();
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
    await screen.findByTestId('change-password-open');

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
    expect(screen.queryByTestId('change-password-open')).toBeNull();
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

    expect(screen.queryByTestId('change-password-open')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Delete account' }),
    ).toBeNull();
  });

  it('closes an address’s sheet when the account changes, and gives focus to the page', async () => {
    const activeUserId = signal(ALICE);
    const addresses = [{ medium: 'email', address: 'a@b.c' }];
    const { fixture } = await render(InSettingsLayoutComponent, {
      providers: [
        ...providers({ kind: 'legacy' }, activeUserId),
        MockProvider(ContactAddressesWorkflow, {
          load: () => of({ kind: 'loaded', addresses, canChange: true }),
        } as never),
        MockProvider(IdentityServerService, {
          choice: () => of({ kind: 'none' } as const),
        }),
      ],
    });
    fireEvent.click(await screen.findByTestId('contact-address'));
    await fixture.whenStable();
    expect(screen.getByRole('dialog')).toHaveAccessibleName('a@b.c');
    vi.mocked(TestBed.inject(AuthService).accountManagementFor).mockReturnValue(
      NEVER,
    );

    activeUserId.set(BOB);
    await fixture.whenStable();

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  describe('the password sheet', () => {
    const row = () => screen.getByTestId('change-password-open');
    const field = (id: string) => screen.getByTestId<HTMLInputElement>(id);

    it('opens the password sheet from its row', async () => {
      const open = vi.fn(() => ({ closed: new Subject(), close: vi.fn() }));
      await renderSection({ kind: 'legacy' }, [
        MockProvider(TrnSurfaceService, {
          open: open as unknown as TrnSurfaceService['open'],
        }),
      ]);

      fireEvent.click(row());

      expect(open).toHaveBeenCalledExactlyOnceWith(
        ChangePasswordSheetComponent,
        expect.objectContaining({
          autoFocus: '[data-autofocus]',
          dismissGuard: expect.any(Function),
          inputs: { accountId: ALICE },
        }),
      );
      const { dismissGuard } = (open as Mock).mock.calls[0][1];
      expect(dismissGuard({ canDismiss: () => false })).toBe(false);
      expect(dismissGuard({ canDismiss: () => true })).toBe(true);
      expect(dismissGuard(null)).toBe(true);
    });

    describe('in a real dialog', () => {
      afterEach(() => TestBed.inject(TrnSurfaceService).closeAll());

      const dialog = () => screen.queryByRole('dialog');

      async function openSheet() {
        const activeUserId = signal(ALICE);
        const { fixture } = await render(InSettingsLayoutComponent, {
          providers: providers({ kind: 'legacy' }, activeUserId),
        });
        fireEvent.click(row());
        await fixture.whenStable();
        return {
          fixture,
          activeUserId,
          auth: TestBed.inject(AuthService),
          toast: TestBed.inject(TrnToastService),
          async switchTo(accountId: string) {
            activeUserId.set(accountId);
            await fixture.whenStable();
          },
          pressEscape() {
            fireEvent.keyDown(document.activeElement ?? document.body, {
              key: 'Escape',
              keyCode: 27,
            });
            return fixture.whenStable();
          },
        };
      }

      /** Alice's change is sent and still unanswered. */
      async function sendChange() {
        const page = await openSheet();
        const change = new Subject<void>();
        vi.mocked(page.auth.changePassword).mockReturnValue(change);
        for (const [id, value] of [
          ['current-password', 'alice-pw'],
          ['new-password', 'new-secret-pw'],
          ['confirm-password', 'new-secret-pw'],
        ]) {
          fireEvent.input(field(id), { target: { value } });
        }
        fireEvent.click(screen.getByTestId('change-password'));
        await page.fixture.whenStable();
        return { ...page, change };
      }

      it('starts in the first field and gives focus back to its row', async () => {
        const { pressEscape } = await openSheet();
        expect(dialog()).toHaveAccessibleName('Change password');
        expect(field('current-password')).toHaveFocus();

        await pressEscape();

        expect(dialog()).toBeNull();
        expect(row()).toHaveFocus();
      });

      it('stays open while the change runs, then closes and says so', async () => {
        const { change, fixture, pressEscape, toast } = await sendChange();

        await pressEscape();
        expect(dialog()).not.toBeNull();

        change.next();
        change.complete();
        await fixture.whenStable();

        expect(dialog()).toBeNull();
        expect(row()).toHaveFocus();
        expect(toast.show).toHaveBeenCalledExactlyOnceWith(
          'Password changed for @alice:example.org.',
          expect.objectContaining({ variant: 'success' }),
        );
      });

      it('closes the sheet when the account changes and drops what was typed', async () => {
        const { fixture, switchTo } = await openSheet();
        fireEvent.input(field('current-password'), {
          target: { value: 'alice-pw' },
        });

        await switchTo(BOB);
        expect(dialog()).toBeNull();

        fireEvent.click(row());
        await fixture.whenStable();
        expect(field('current-password').value).toBe('');
      });

      it('moves focus to the page when the row is gone after an account change', async () => {
        const { auth, switchTo } = await openSheet();
        vi.mocked(auth.accountManagementFor).mockReturnValue(NEVER);

        await switchTo(BOB);

        await waitFor(() =>
          expect(screen.getByRole('heading', { level: 1 })).toHaveFocus(),
        );
      });

      it('closes the sheet when the account changes, also while it runs', async () => {
        const { switchTo } = await sendChange();

        await switchTo(BOB);

        expect(dialog()).toBeNull();
      });

      it('closes it when the page goes away', async () => {
        const { fixture } = await sendChange();

        fixture.destroy();

        expect(dialog()).toBeNull();
      });

      it.each([
        ['the other account is shown', [BOB]],
        ['the account is shown again', [BOB, ALICE]],
      ])(
        'names the account in a toast when the answer comes while %s',
        async (_when, switches) => {
          const { change, switchTo, toast } = await sendChange();
          for (const accountId of switches) await switchTo(accountId);

          change.next();
          change.complete();

          expect(toast.show).toHaveBeenCalledExactlyOnceWith(
            'Password changed for @alice:example.org.',
            expect.objectContaining({ variant: 'success' }),
          );
        },
      );

      it.each([
        ['the other account is shown', [BOB]],
        ['the account is shown again', [BOB, ALICE]],
      ])(
        'names the account in a toast when the refusal comes while %s',
        async (_when, switches) => {
          const { change, switchTo, toast } = await sendChange();
          for (const accountId of switches) await switchTo(accountId);

          change.error(new Error('Your current password is incorrect.'));

          expect(toast.show).toHaveBeenCalledExactlyOnceWith(
            'Password not changed for @alice:example.org: Your current password is incorrect.',
            expect.objectContaining({ variant: 'danger' }),
          );
        },
      );

      it('names the account in a toast when the refusal comes before the sheet could close', async () => {
        const { activeUserId, change, toast } = await sendChange();

        activeUserId.set(BOB);
        change.error(new Error('Your current password is incorrect.'));

        expect(toast.show).toHaveBeenCalledExactlyOnceWith(
          'Password not changed for @alice:example.org: Your current password is incorrect.',
          expect.objectContaining({ variant: 'danger' }),
        );
      });

      it('a new account’s sheet is not busy with the old request', async () => {
        const { change, fixture, pressEscape, switchTo } = await sendChange();
        await switchTo(BOB);
        fireEvent.click(row());
        await fixture.whenStable();
        fireEvent.input(field('current-password'), {
          target: { value: 'bob-pw' },
        });

        expect(screen.getByTestId('change-password')).not.toHaveAttribute(
          'aria-busy',
        );
        change.error(new Error('Your current password is incorrect.'));
        await fixture.whenStable();

        expect(screen.queryByTestId('account-error')).toBeNull();
        expect(field('current-password').value).toBe('bob-pw');
        await pressEscape();
        expect(dialog()).toBeNull();
      });

      it('keeps a new account’s sheet open when the old request succeeds', async () => {
        const { change, fixture, switchTo } = await sendChange();
        await switchTo(BOB);
        fireEvent.click(row());
        await fixture.whenStable();

        change.next();
        change.complete();
        await fixture.whenStable();

        expect(dialog()).not.toBeNull();
      });

      it.each(['success', 'refusal'])(
        'reports nothing after the page is gone: %s',
        async (answer) => {
          const { change, fixture, toast } = await sendChange();
          fixture.destroy();

          if (answer === 'success') change.next();
          else change.error(new Error('refused'));

          expect(toast.show).not.toHaveBeenCalled();
        },
      );
    });
  });
});
