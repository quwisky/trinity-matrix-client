import { signal } from '@angular/core';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { TrnDialogRef } from '@trinity/components/overlay';
import { AppLockService } from '@trinity/data-access/app-lock';
import { AccountMenuSheetComponent } from './account-menu-sheet.component';
import { type AccountSummary } from '../sidebar-user-panel/sidebar-user-panel.component';

const ACCOUNTS: AccountSummary[] = [
  { userId: '@alice:hs', displayName: 'Alice', avatarMxc: null, unread: 0 },
  { userId: '@bob:hs', displayName: 'Bob', avatarMxc: null, unread: 3 },
];

describe('AccountMenuSheetComponent', () => {
  let close: Mock;

  beforeEach(() => {
    close = vi.fn();
  });

  function renderSheet({
    lockOn = false,
    accounts = ACCOUNTS,
    restoring = signal(false),
  } = {}) {
    return render(AccountMenuSheetComponent, {
      inputs: {
        accounts: signal(accounts),
        activeUserId: signal('@alice:hs'),
        reauthAccounts: signal<readonly string[]>(['@carl:hs']),
        accountsRestoring: restoring,
      },
      providers: [
        MockProvider(AppLockService, {
          enabled: signal(lockOn).asReadonly(),
          appName: 'Trinity',
        }),
        { provide: TrnDialogRef, useValue: { close, presentation: 'sheet' } },
      ],
    });
  }

  const byTestId = (id: string) =>
    document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
  const accountRow = (userId: string) =>
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="account-row"]',
      ),
    ].find((row) => row.textContent?.includes(userId))!;

  it('lists Lock first only while App lock is on', async () => {
    await renderSheet({ lockOn: true });
    const first = screen.getAllByRole('button')[0];
    expect(first.getAttribute('data-testid')).toBe('lock-trinity');
    expect(first.textContent).toContain('Lock Trinity');
  });

  it('offers no Lock while App lock is off', async () => {
    await renderSheet();
    expect(byTestId('lock-trinity')).toBeNull();
  });

  it('marks the active account and closes with a switch to another', async () => {
    await renderSheet();
    expect(accountRow('@alice:hs').getAttribute('aria-current')).toBe('true');
    expect(accountRow('@bob:hs').getAttribute('aria-current')).toBeNull();

    accountRow('@bob:hs').click();

    expect(close).toHaveBeenCalledWith({ kind: 'switch', userId: '@bob:hs' });
  });

  it('closes with reauth, pick-accounts, add and logout', async () => {
    await renderSheet();
    byTestId('reauth-row')!.click();
    byTestId('show-accounts')!.click();
    byTestId('add-account')!.click();
    byTestId('logout')!.click();

    expect(close.mock.calls.map(([choice]) => choice)).toEqual([
      { kind: 'reauth', userId: '@carl:hs' },
      { kind: 'pick-accounts' },
      { kind: 'add' },
      { kind: 'logout' },
    ]);
  });

  it('draws a signed-out account from its Matrix ID, not "Signed out"', async () => {
    await renderSheet();
    const row = byTestId('reauth-row')!;
    expect(row.querySelector('trn-avatar')?.textContent?.trim()).toBe('C');
    expect(row.textContent).toContain('Signed out');
    expect(row.textContent).toContain('@carl:hs');
  });

  it('hides Accounts in view with a single account', async () => {
    await renderSheet({ accounts: ACCOUNTS.slice(0, 1) });
    expect(byTestId('show-accounts')).toBeNull();
  });

  it('enables rows once restoring finishes, without reopening', async () => {
    const restoring = signal(true);
    const { fixture } = await renderSheet({ restoring });

    byTestId('add-account')!.click();
    expect(close).not.toHaveBeenCalled();

    restoring.set(false);
    fixture.detectChanges();
    byTestId('add-account')!.click();

    expect(close).toHaveBeenCalledWith({ kind: 'add' });
  });
});
