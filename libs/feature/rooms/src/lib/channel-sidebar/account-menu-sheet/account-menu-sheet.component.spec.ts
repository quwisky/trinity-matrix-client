import { computed, signal } from '@angular/core';
import { firstValueFrom, of } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { WorkspaceBackService } from '@trinity/application/workspace';
import { SelectedRoomLibraryService } from '@trinity/data-access/room-library';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { TrnDialogRef, TrnSurfaceService } from '@trinity/components/overlay';
import { AppLockService } from '@trinity/data-access/app-lock';
import { AccountMenuSheetComponent } from './account-menu-sheet.component';
import { type AccountSummary } from '../sidebar-user-panel/sidebar-user-panel.component';

const ACCOUNTS: AccountSummary[] = [
  { userId: '@alice:hs', displayName: 'Alice', avatarMxc: null, unread: 0 },
  { userId: '@bob:hs', displayName: 'Bob', avatarMxc: null, unread: 3 },
];

describe('AccountMenuSheetComponent', () => {
  let close: Mock;
  let topmost = true;

  beforeEach(() => {
    close = vi.fn();
    topmost = true;
  });

  function renderSheet({
    lockOn = false,
    accounts = signal(ACCOUNTS),
    restoring = signal(false),
  } = {}) {
    return render(AccountMenuSheetComponent, {
      inputs: {
        accounts,
        activeUserId: signal('@alice:hs'),
        reauthAccounts: signal<readonly string[]>(['@carl:hs']),
        accountsRestoring: restoring,
      },
      providers: [
        MockProvider(AppLockService, {
          enabled: signal(lockOn).asReadonly(),
          appName: 'Trinity Chat',
        }),
        { provide: TrnDialogRef, useValue: { close, presentation: 'sheet' } },
        MockProvider(TrnSurfaceService, { isTopmost: () => topmost }),
        MockProvider(SelectedRoomLibraryService, {
          view: computed(() => ({ accountIds: new Set(['@alice:hs']) })),
          toggleAccount: vi.fn(() => of({ kind: 'completed' as const })),
        } as never),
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
    expect(first.textContent).toContain('Lock Trinity Chat');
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

  it('closes with reauth, add and logout', async () => {
    await renderSheet();
    byTestId('reauth-row')!.click();
    byTestId('add-account')!.click();
    byTestId('logout')!.click();

    expect(close.mock.calls.map(([choice]) => choice)).toEqual([
      { kind: 'reauth', userId: '@carl:hs' },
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

  it('opens Accounts in view in place, focused on the first account it can change', async () => {
    const { fixture } = await renderSheet();
    byTestId('show-accounts')!.click();
    await fixture.whenStable();

    expect(close).not.toHaveBeenCalled();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Accounts in view' }),
    ).toBeTruthy();
    expect(byTestId('account-picker')).not.toBeNull();
    expect(byTestId('add-account')).toBeNull();
    expect(document.activeElement).toBe(byTestId('show-account-@bob:hs'));
  });

  it('goes Back to the menu, focused on Accounts in view', async () => {
    const { fixture } = await renderSheet();
    byTestId('show-accounts')!.click();
    await fixture.whenStable();

    screen.getByRole('button', { name: 'Back to accounts' }).click();
    await fixture.whenStable();

    expect(
      screen.getByRole('heading', { level: 2, name: 'Accounts' }),
    ).toBeTruthy();
    expect(byTestId('account-picker')).toBeNull();
    expect(document.activeElement).toBe(byTestId('show-accounts'));
    expect(close).not.toHaveBeenCalled();
  });

  it('closes from Done on Accounts in view without a choice', async () => {
    const { fixture } = await renderSheet();
    byTestId('show-accounts')!.click();
    await fixture.whenStable();

    screen.getByRole('button', { name: 'Done' }).click();

    expect(close).toHaveBeenCalledTimes(1);
    expect(close.mock.calls[0][0]).toBeUndefined();
  });

  it('takes Escape on Accounts in view as Back, not as closing the sheet', async () => {
    const { fixture } = await renderSheet();
    byTestId('show-accounts')!.click();
    await fixture.whenStable();

    const escape = fireEvent.keyDown(byTestId('show-account-@bob:hs')!, {
      key: 'Escape',
    });
    await fixture.whenStable();

    expect(escape).toBe(false);
    expect(byTestId('account-picker')).toBeNull();
    expect(document.activeElement).toBe(byTestId('show-accounts'));
  });

  it('leaves Escape on the menu to the dialog, which closes the sheet', async () => {
    await renderSheet();
    expect(fireEvent.keyDown(byTestId('add-account')!, { key: 'Escape' })).toBe(
      true,
    );
  });

  it('returns to the menu, keeping focus inside, when Accounts in view runs out of choices', async () => {
    const accounts = signal(ACCOUNTS);
    const { fixture } = await renderSheet({ accounts });
    byTestId('show-accounts')!.click();
    await fixture.whenStable();

    accounts.set(ACCOUNTS.slice(0, 1));
    await fixture.whenStable();

    expect(byTestId('account-picker')).toBeNull();
    expect(
      document
        .querySelector('[data-testid="account-menu-sheet"]')!
        .contains(document.activeElement),
    ).toBe(true);
  });

  // Android Back and browser Back reach the sheet through Workspace, as they do settings.
  it('claims Back only on Accounts in view, and steps back to the menu on it', async () => {
    const { fixture } = await renderSheet();
    const back = TestBed.inject(WorkspaceBackService);
    expect(back.hasActive()).toBe(false);

    byTestId('show-accounts')!.click();
    await fixture.whenStable();
    expect(back.activeSurface()).toEqual({
      layer: 'application',
      surface: { kind: 'account-menu' },
    });
    expect(back.activeOwnsTopmostOverlay()).toBe(true);

    expect(await firstValueFrom(back.back())).toMatchObject({
      kind: 'dismissed',
    });
    await fixture.whenStable();

    expect(byTestId('account-picker')).toBeNull();
    expect(document.activeElement).toBe(byTestId('show-accounts'));
    expect(back.hasActive()).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });

  it('stops claiming Back once the sheet is gone', async () => {
    const { fixture } = await renderSheet();
    byTestId('show-accounts')!.click();
    await fixture.whenStable();

    fixture.destroy();

    expect(TestBed.inject(WorkspaceBackService).hasActive()).toBe(false);
  });

  it('leaves focus alone when it steps back under another dialog', async () => {
    const accounts = signal(ACCOUNTS);
    const { fixture } = await renderSheet({ accounts });
    byTestId('show-accounts')!.click();
    await fixture.whenStable();
    const outside = document.body.appendChild(document.createElement('button'));
    outside.focus();
    topmost = false;

    accounts.set(ACCOUNTS.slice(0, 1));
    await fixture.whenStable();

    expect(byTestId('account-picker')).toBeNull();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('hides Accounts in view with a single account', async () => {
    await renderSheet({ accounts: signal(ACCOUNTS.slice(0, 1)) });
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
