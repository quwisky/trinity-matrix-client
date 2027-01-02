import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { NEVER, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  TrnSettingsParts,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { ACCOUNT_LIFECYCLE_PORT } from '@trinity/data-access/accounts';
import {
  ACCOUNT_DELETION_LAUNCHER,
  type AccountDeletionLauncher,
  type AccountDeletionOutcome,
  type AccountDeletionPlan,
} from '@trinity/platform-native';
import { fireEvent, render, screen } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { DeleteAccountDialogComponent } from './delete-account-dialog.component';
import { DeleteAccountGroupComponent } from './delete-account-group.component';

const MENTION_HISTORY_LOSS =
  "This also deletes this account's mention history on this device.";

const ALICE = '@alice:example.org';

async function setup(
  plan: AccountDeletionPlan,
  checked: AccountDeletionOutcome = { kind: 'kept', reason: 'still-active' },
  hasHistory = false,
) {
  const hasMentionHistory = vi.fn((_accountId?: string, _ifUnknown?: boolean) =>
    of(hasHistory),
  );
  const launcher: Partial<AccountDeletionLauncher> = {
    plan: vi.fn(() => of(plan)),
    openProvider: vi.fn(() => of(true)),
    checkDeletion: vi.fn(() => of(checked)),
  };
  const rendered = await render(DeleteAccountGroupComponent, {
    inputs: { accountId: ALICE },
    providers: [
      provideI18nTesting(['common', 'settings']),
      { provide: ACCOUNT_DELETION_LAUNCHER, useValue: launcher },
      { provide: ACCOUNT_LIFECYCLE_PORT, useValue: { hasMentionHistory } },
      MockProvider(TrnSurfaceService, { open: vi.fn() }),
      MockProvider(TrnToastService, { show: vi.fn() }),
      TrnSettingsParts,
    ],
  });
  return {
    ...rendered,
    launcher,
    hasMentionHistory,
    parts: TestBed.inject(TrnSettingsParts),
    surfaces: TestBed.inject(TrnSurfaceService),
  };
}

describe('DeleteAccountGroupComponent', () => {
  it('opens the deletion dialog for the account it shows', async () => {
    const test = await setup({ kind: 'in-app' });

    expect(test.launcher.plan).toHaveBeenCalledWith(ALICE);
    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));

    expect(test.surfaces.open).toHaveBeenCalledWith(
      DeleteAccountDialogComponent,
      expect.objectContaining({ inputs: { accountId: ALICE } }),
    );
  });

  it('is found by search and screen readers without a drawn title', async () => {
    const { parts } = await setup({ kind: 'in-app' });

    const heading = screen.getByRole('heading', {
      level: 2,
      name: 'Delete account',
    });
    expect(heading).toHaveClass('sr-only');
    expect(parts.parts().map(({ id, label }) => ({ id, label }))).toEqual([
      { id: 'delete-account', label: 'Delete account' },
    ]);
  });

  it('refuses to be dismissed while the dialog says so', async () => {
    const test = await setup({ kind: 'in-app' });
    fireEvent.click(screen.getByTestId('delete-account'));

    const options = vi.mocked(test.surfaces.open).mock.calls[0][1]!;
    expect(options.dismissGuard?.({ canDismiss: () => false } as never)).toBe(
      false,
    );
  });

  it('links to the provider page on an OAuth server, naming its host', async () => {
    const test = await setup({
      kind: 'provider',
      url: 'https://auth.example.org/account/',
    });

    expect(screen.queryByTestId('delete-account')).toBeNull();
    const row = screen.getByTestId('delete-account-provider');
    expect(row).toHaveAccessibleName(
      /^Delete account\s*Opens auth\.example\.org in your browser$/,
    );

    fireEvent.click(row);
    await test.fixture.whenStable();

    expect(test.launcher.openProvider).toHaveBeenCalledWith(
      ALICE,
      'https://auth.example.org/account/',
    );
    expect(
      screen.getByText(
        'After you delete your account there, come back to Trinity Chat. It removes the account from this device when it notices.',
      ),
    ).toBeTruthy();
  });

  it.each(['not a url', 'urn:account'])(
    'leaves out the second line when the page has no readable host: %s',
    async (url) => {
      await setup({ kind: 'provider', url });

      expect(screen.getByTestId('delete-account-provider')).toHaveTextContent(
        /^Delete account$/,
      );
    },
  );

  it("says that deleting at the provider can't be undone", async () => {
    await setup({ kind: 'provider', url: 'https://auth.example.org/account/' });

    expect(screen.getByTestId('delete-account-provider')).toAppearBefore(
      screen.getByText(
        'You delete your account at your sign-in provider. This can’t be undone.',
      ),
    );
  });

  it('says so when no browser could open the provider page', async () => {
    const test = await setup({
      kind: 'provider',
      url: 'https://auth.example.org/account/',
    });
    vi.mocked(test.launcher.openProvider!).mockReturnValue(of(false));

    fireEvent.click(screen.getByTestId('delete-account-provider'));
    await test.fixture.whenStable();

    expect(TestBed.inject(TrnToastService).show).toHaveBeenCalledWith(
      'Trinity Chat couldn’t open the page in your browser. Try again.',
      expect.objectContaining({ variant: 'danger' }),
    );
    expect(screen.queryByTestId('delete-account-check-now')).toBeNull();
  });

  it('at the provider, says the mention history goes too, with history or an unread count', async () => {
    const provider = {
      kind: 'provider',
      url: 'https://auth.example.org/account/',
    } as const;
    const test = await setup(provider, undefined, true);
    expect(
      screen.queryByText(MENTION_HISTORY_LOSS, { exact: false }),
    ).toBeNull();

    fireEvent.click(screen.getByTestId('delete-account-provider'));
    await test.fixture.whenStable();
    test.fixture.detectChanges();

    // True on an unread count: the removal that follows does delete it.
    expect(test.hasMentionHistory).toHaveBeenCalledExactlyOnceWith(ALICE, true);
    expect(
      screen.getByText(MENTION_HISTORY_LOSS, { exact: false }),
    ).toBeTruthy();
  });

  it('at the provider, leaves that out when the account has none', async () => {
    const test = await setup({
      kind: 'provider',
      url: 'https://auth.example.org/account/',
    });

    fireEvent.click(screen.getByTestId('delete-account-provider'));
    await test.fixture.whenStable();
    test.fixture.detectChanges();

    expect(
      screen.queryByText(MENTION_HISTORY_LOSS, { exact: false }),
    ).toBeNull();
  });

  it('reports an account that still exists after Check now', async () => {
    const test = await setup({
      kind: 'provider',
      url: 'https://auth.example.org/account/',
    });
    fireEvent.click(screen.getByTestId('delete-account-provider'));
    await test.fixture.whenStable();
    fireEvent.click(screen.getByTestId('delete-account-check-now'));
    await test.fixture.whenStable();

    expect(test.launcher.checkDeletion).toHaveBeenCalledWith(ALICE);
    expect(
      screen.getByTestId('delete-account-check-result').textContent,
    ).toContain(
      'Your account still exists. If you deleted it, wait a moment and check again.',
    );
  });

  it('says why Check now could not ask', async () => {
    const test = await setup(
      { kind: 'provider', url: 'https://auth.example.org/account/' },
      { kind: 'kept', reason: 'busy' },
    );
    fireEvent.click(screen.getByTestId('delete-account-provider'));
    await test.fixture.whenStable();
    fireEvent.click(screen.getByTestId('delete-account-check-now'));
    await test.fixture.whenStable();

    expect(
      screen.getByTestId('delete-account-check-result').textContent,
    ).toContain('Trinity Chat is busy signing out or switching accounts.');
  });

  it('keeps focus on Check now while it asks', async () => {
    const test = await setup({
      kind: 'provider',
      url: 'https://auth.example.org/account/',
    });
    vi.mocked(test.launcher.checkDeletion!).mockReturnValue(NEVER);
    fireEvent.click(screen.getByTestId('delete-account-provider'));
    await test.fixture.whenStable();
    const checkNow = screen.getByRole('button', { name: 'Check now' });

    checkNow.focus();
    fireEvent.click(checkNow);
    await test.fixture.whenStable();
    fireEvent.click(checkNow);

    // A natively disabled button would lose focus in a browser.
    expect(checkNow).not.toHaveAttribute('disabled');
    expect(checkNow).toHaveAttribute('aria-disabled', 'true');
    expect(checkNow).toHaveFocus();
    expect(test.launcher.checkDeletion).toHaveBeenCalledOnce();
  });

  it('says so when the provider publishes no page', async () => {
    await setup({ kind: 'provider', url: null });

    expect(screen.queryByRole('button')).toBeNull();
    expect(
      screen.getByTestId('delete-account-provider-missing').textContent,
    ).toContain(
      'example.org doesn’t offer a page for deleting accounts. Ask its administrator to delete it.',
    );
  });

  it('says the server could not be asked, and asks again', async () => {
    const test = await setup({ kind: 'unknown' });

    expect(screen.queryByTestId('delete-account')).toBeNull();
    expect(screen.queryByTestId('delete-account-provider')).toBeNull();
    expect(
      screen.getByTestId('delete-account-plan-unknown').textContent,
    ).toContain(
      'Trinity Chat couldn’t load how to delete this account from example.org.',
    );

    vi.mocked(test.launcher.plan!).mockReturnValue(of({ kind: 'in-app' }));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByTestId('delete-account');

    expect(test.launcher.plan).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status').textContent).toContain(
      'Delete account options loaded.',
    );
  });

  it('says so when asking again fails again', async () => {
    const test = await setup({ kind: 'unknown' });

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await test.fixture.whenStable();

    expect(screen.getByRole('status').textContent).toContain(
      'Still couldn’t load how to delete this account.',
    );
  });

  it('keeps the message and Try again in place while it asks again', async () => {
    const test = await setup({ kind: 'unknown' });
    const retry = screen.getByRole('button', { name: 'Try again' });

    vi.mocked(test.launcher.plan!).mockReturnValue(NEVER);
    fireEvent.click(retry);
    await test.fixture.whenStable();

    expect(screen.getByRole('button', { name: 'Try again' })).toBe(retry);
    expect(screen.getByRole('status').textContent).toContain('Trying again…');
  });
});
