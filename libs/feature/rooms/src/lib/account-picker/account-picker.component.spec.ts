import { computed, signal } from '@angular/core';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { SelectedRoomLibraryService } from '@trinity/data-access/room-library';
import { AccountPickerComponent } from './account-picker.component';
import { type AccountSummary } from '../channel-sidebar/sidebar-user-panel/sidebar-user-panel.component';
import { of } from 'rxjs';

const ACCOUNTS: AccountSummary[] = [
  { userId: '@alice:hs', displayName: 'Alice', avatarMxc: null, unread: 0 },
  { userId: '@bob:hs', displayName: 'Bob', avatarMxc: null, unread: 0 },
  { userId: '@carol:hs', displayName: 'Carol', avatarMxc: null, unread: 0 },
];

describe('AccountPickerComponent', () => {
  it('puts the check after the label, trailing the row', async () => {
    const { container } = await renderPicker();

    const alice = row(container, '@alice:hs');
    const label = alice.querySelector('trn-account-pick-label')!;
    const check = alice.querySelector('trn-icon[name="check"]')!;
    expect(
      label.compareDocumentPosition(check) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(alice.querySelector('.account-pick__indicator')).toBeNull();
  });

  it('is only the rows, in inset cards, with no dialog shell or Done of its own', async () => {
    const { container } = await renderPicker();
    expect(container.querySelector('trn-dialog-shell')).toBeNull();
    expect(
      container.querySelector('[data-testid="account-picker-done"]'),
    ).toBeNull();

    const group = container.querySelector('[trnInsetGroup]');
    expect(group).not.toBeNull();
    const bob = row(container, '@bob:hs');
    expect(group?.contains(bob)).toBe(true);
    expect(bob.hasAttribute('trninsetrow')).toBe(true);
    expect(bob.getAttribute('role')).toBe('checkbox');
    expect(bob.getAttribute('aria-checked')).toBe('true');
    expect(container.querySelectorAll('trn-inset-divider')).toHaveLength(2);
  });

  let selected: ReturnType<typeof signal<ReadonlySet<string>>>;
  let toggle: Mock;

  beforeEach(() => {
    selected = signal<ReadonlySet<string>>(new Set(['@alice:hs', '@bob:hs']));
    toggle = vi.fn(() => of({ kind: 'completed' as const }));
  });

  function renderPicker(
    activeUserId: string | null = '@alice:hs',
    accounts: AccountSummary[] = ACCOUNTS,
  ) {
    return render(AccountPickerComponent, {
      inputs: { accounts, activeUserId },
      providers: [
        MockProvider(SelectedRoomLibraryService, {
          view: computed(() => ({
            accountIds: selected(),
            mode:
              selected().size > 1 ? ('mixed' as const) : ('active' as const),
            rooms: [],
            spaces: [],
            spaceChildRoomIdsByAccount: new Map(),
            invitations: [],
          })),
          toggleAccount: toggle,
        }),
      ],
    });
  }

  const row = (container: Element, userId: string) =>
    container.querySelector<HTMLButtonElement>(
      `[data-testid="show-account-${userId}"]`,
    )!;

  // These two attributes are the contract multi-account.spec.mts asserts against the SUBMENU,
  // where trnDropdownMenuCheckbox supplies them for free. The dialog has to reproduce them or
  // the mobile path silently diverges from the desktop one.
  it('marks each row checked or unchecked, and locks the active account', async () => {
    const { container } = await renderPicker();

    expect(row(container, '@alice:hs').getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(row(container, '@bob:hs').getAttribute('aria-checked')).toBe('true');
    expect(row(container, '@carol:hs').getAttribute('aria-checked')).toBe(
      'false',
    );

    expect(row(container, '@alice:hs').hasAttribute('data-disabled')).toBe(
      true,
    );
    expect(
      row(container, '@alice:hs').getAttribute('data-trn-selection-locked'),
    ).toBe('');
    expect(row(container, '@bob:hs').getAttribute('data-disabled')).toBeNull();
    expect(
      row(container, '@bob:hs').getAttribute('data-trn-selection-locked'),
    ).toBeNull();
  });

  it('renders the account identity, initial, and locked state together', async () => {
    const { container } = await renderPicker();

    expect(
      row(container, '@alice:hs').querySelector('trn-avatar')?.textContent,
    ).toContain('A');
    expect(row(container, '@alice:hs').textContent).toContain(
      'Always included',
    );
  });

  it('names an unverified account in its option, and only that one', async () => {
    const { container } = await renderPicker('@alice:hs', [
      { ...ACCOUNTS[0], trust: 'verified' },
      { ...ACCOUNTS[1], trust: 'unverified' },
      { ...ACCOUNTS[2], trust: 'not-set-up' },
    ]);

    expect(
      container.querySelectorAll('[data-testid="account-pick-unverified"]'),
    ).toHaveLength(1);
    expect(
      screen.getByRole('checkbox', { name: /Bob.*Unverified/ }),
    ).toBeTruthy();
    expect(row(container, '@carol:hs').textContent).not.toContain('Unverified');
    expect(row(container, '@bob:hs').getAttribute('data-trust')).toBe(
      'unverified',
    );
    expect(row(container, '@carol:hs').getAttribute('data-trust')).toBe(
      'not-set-up',
    );
  });

  it('toggles an account without closing — this is a multi-select', async () => {
    const { container } = await renderPicker();

    row(container, '@carol:hs').click();
    row(container, '@bob:hs').click();

    expect(toggle.mock.calls.map(([id]) => id)).toEqual([
      '@carol:hs',
      '@bob:hs',
    ]);
  });

  // The service refuses to drop the active account, so a row that looked tickable but did
  // nothing would drift out of sync with the state behind it.
  it('holds back an account still restoring in the background, with its reason', async () => {
    const { container } = await renderPicker('@alice:hs', [
      ACCOUNTS[0],
      ACCOUNTS[1],
      { ...ACCOUNTS[2], restoring: true },
    ]);

    const carol = row(container, '@carol:hs');
    expect(carol.getAttribute('aria-disabled')).toBe('true');
    expect(carol.getAttribute('aria-description')).toBe('Loading…');
    expect(
      carol.querySelector('[data-testid="account-pick-restoring"]')
        ?.textContent,
    ).toContain('Loading…');
    carol.click();
    expect(toggle).not.toHaveBeenCalled();
    expect(row(container, '@bob:hs').getAttribute('aria-disabled')).toBeNull();
  });

  it('never toggles the active account', async () => {
    const { container } = await renderPicker();

    row(container, '@alice:hs').click();

    expect(toggle).not.toHaveBeenCalled();
    expect(row(container, '@alice:hs').disabled).toBe(true);
  });

  it('re-renders a row when the selection changes underneath it', async () => {
    const { container, fixture } = await renderPicker();
    expect(row(container, '@carol:hs').getAttribute('aria-checked')).toBe(
      'false',
    );

    selected.set(new Set(['@alice:hs', '@bob:hs', '@carol:hs']));
    fixture.detectChanges();

    expect(row(container, '@carol:hs').getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  // The account sheet focuses `[data-autofocus]` on opening this page; skip the disabled
  // active account and land on the first account the user can change.
  it('marks the first enabled account for autofocus', async () => {
    const { container } = await renderPicker();

    expect(
      container.querySelector('[data-autofocus]')?.getAttribute('data-testid'),
    ).toBe('show-account-@bob:hs');
  });
});
