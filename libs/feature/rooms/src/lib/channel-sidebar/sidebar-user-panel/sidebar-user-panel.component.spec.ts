import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AppLockService } from '@trinity/data-access/app-lock';
import { MockProvider } from 'ng-mocks';
import { TitleBarState } from '@trinity/application/workspace';
import { TrnButton } from '@trinity/components/controls';
import { By } from '@angular/platform-browser';
import { TrnTooltip } from '@trinity/components/generic-content';
import { fireEvent, render, screen } from '@trinity/testing';
import { SidebarUserPanelComponent } from './sidebar-user-panel.component';

// The footer trigger, the desktop account dropdown, and the phone sheet it opens instead.
const platform = vi.hoisted(() => ({ mobile: false }));
vi.mock('@trinity/platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trinity/platform-native')>()),
  isMobileOs: () => platform.mobile,
}));

const USER = { userId: '@alice:hs', displayName: 'Alice', avatarMxc: null };

describe('SidebarUserPanelComponent', () => {
  // App lock is off unless a test turns it on.
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        MockProvider(AppLockService, {
          enabled: signal(false).asReadonly(),
          appName: 'Trinity',
          lockNow: vi.fn(),
        }),
      ],
    });
  });

  async function openMenuWithLock(enabled: boolean, appName = 'Trinity') {
    const lockNow = vi.fn();
    const rendered = await render(SidebarUserPanelComponent, {
      inputs: { user: USER, accounts: ACCOUNTS, activeUserId: '@alice:hs' },
      providers: [
        MockProvider(AppLockService, {
          enabled: signal(enabled).asReadonly(),
          appName,
          lockNow,
        }),
      ],
    });
    rendered.container.querySelector<HTMLElement>('.userbar__trigger')!.click();
    rendered.fixture.detectChanges();
    return { ...rendered, lockNow };
  }

  it('puts Lock Trinity first in the account menu while App lock is on', async () => {
    const { fixture, lockNow } = await openMenuWithLock(true);

    const items = screen.getAllByRole('menuitem');
    expect(items[0]).toBe(
      screen.getByRole('menuitem', { name: 'Lock Trinity' }),
    );
    expect(items[0].getAttribute('data-testid')).toBe('lock-trinity');
    items[0].click();
    fixture.detectChanges();

    expect(lockNow).toHaveBeenCalledOnce();
  });

  it('names the running app in the Lock item', async () => {
    await openMenuWithLock(true, 'Trinity Next');

    expect(
      screen.getByRole('menuitem', { name: 'Lock Trinity Next' }),
    ).toBeTruthy();
  });

  it('offers no Lock item while App lock is off', async () => {
    await openMenuWithLock(false);

    expect(screen.getAllByRole('menuitem').length).toBeGreaterThan(0);
    expect(document.querySelector('[data-testid="lock-trinity"]')).toBeNull();
  });

  it('shows the signed-in user name and handle in the trigger', async () => {
    const { container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER },
    });

    expect(container.querySelector('.userbar__name')?.textContent).toContain(
      'Alice',
    );
    expect(container.querySelector('.userbar__handle')?.textContent).toContain(
      '@alice:hs',
    );
  });

  it('emits openSettings when the settings button is clicked', async () => {
    const { fixture, container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER },
    });

    let opened = false;
    fixture.componentInstance.openSettings.subscribe(() => (opened = true));
    container.querySelector<HTMLElement>('.userbar__settings')!.click();

    expect(opened).toBe(true);
  });

  it('keeps System status beside Settings and emits its open action', async () => {
    const { fixture, container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER },
    });

    let opened = false;
    fixture.componentInstance.openSystemStatus.subscribe(() => (opened = true));
    const status = container.querySelector<HTMLElement>(
      '[data-testid="open-system-status"]',
    );
    expect(status?.getAttribute('aria-label')).toBe('System status');
    status!.click();

    expect(opened).toBe(true);
  });

  it('marks the System status entry when capability problems exist', async () => {
    const { container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER, hasSystemStatusProblems: true },
    });

    expect(
      container.querySelector('[data-testid="open-system-status"]'),
    ).toHaveClass('userbar__system-status--problem');
  });

  it('uses the themeable tooltip contract instead of a native title', async () => {
    const { fixture, container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER },
    });
    const button = container.querySelector<HTMLElement>(
      '[data-testid="open-settings"]',
    );

    expect(button?.hasAttribute('title')).toBe(false);
    expect(
      fixture.debugElement
        .queryAll(By.directive(TrnTooltip))
        .map((element) => element.nativeElement),
    ).toContain(button);
  });

  const ACCOUNTS = [
    { userId: '@alice:hs', displayName: 'Alice', avatarMxc: null, unread: 0 },
    { userId: '@bob:hs', displayName: 'Bob', avatarMxc: null, unread: 0 },
    { userId: '@carol:hs', displayName: 'Carol', avatarMxc: null, unread: 0 },
  ];

  describe('while other accounts restore in the background', () => {
    async function openRestoring() {
      const rendered = await render(SidebarUserPanelComponent, {
        inputs: {
          user: USER,
          accounts: [
            ACCOUNTS[0],
            ACCOUNTS[1],
            { ...ACCOUNTS[2], restoring: true },
          ],
          activeUserId: '@alice:hs',
          accountsRestoring: true,
        },
      });
      const switched = vi.fn();
      rendered.fixture.componentInstance.switchAccount.subscribe(switched);
      rendered.container
        .querySelector<HTMLElement>('.userbar__trigger')!
        .click();
      rendered.fixture.detectChanges();
      const row = (userId: string) =>
        [
          ...document.querySelectorAll<HTMLElement>(
            '[data-testid="account-row"]',
          ),
        ].find((candidate) => candidate.textContent?.includes(userId))!;
      return { ...rendered, switched, row };
    }

    it('shows a restoring account as disabled with its reason, and does not switch to it', async () => {
      const { switched, row } = await openRestoring();

      const carol = row('@carol:hs');
      expect(carol.getAttribute('aria-disabled')).toBe('true');
      expect(carol.getAttribute('aria-description')).toBe('Loading…');
      const reason = carol.querySelector(
        '[data-testid="account-row-restoring"]',
      );
      expect(reason?.textContent).toContain('Loading…');
      // aria-description already carries it; the visible line is not read a second time.
      expect(reason?.getAttribute('aria-hidden')).toBe('true');
      carol.click();
      expect(switched).not.toHaveBeenCalled();

      // A settled account and the active one are unaffected.
      for (const userId of ['@alice:hs', '@bob:hs']) {
        expect(row(userId).getAttribute('aria-disabled')).toBeNull();
        expect(
          row(userId).querySelector('[data-testid="account-row-restoring"]'),
        ).toBeNull();
      }
      row('@bob:hs').click();
      expect(switched).toHaveBeenCalledWith('@bob:hs');
    });

    it('re-enables the account once its restore settles', async () => {
      const { fixture, switched, row } = await openRestoring();

      fixture.componentRef.setInput('accounts', ACCOUNTS);
      fixture.componentRef.setInput('accountsRestoring', false);
      fixture.detectChanges();

      const carol = row('@carol:hs');
      expect(carol.getAttribute('aria-disabled')).toBeNull();
      expect(
        carol.querySelector('[data-testid="account-row-restoring"]'),
      ).toBeNull();
      for (const testId of ['add-account', 'logout']) {
        expect(
          document
            .querySelector(`[data-testid="${testId}"]`)!
            .getAttribute('aria-disabled'),
        ).toBeNull();
      }
      carol.click();
      expect(switched).toHaveBeenCalledWith('@carol:hs');
    });

    it('holds back a restoring account in "Accounts in view" too', async () => {
      const { fixture } = await openRestoring();
      const toggled = vi.fn();
      fixture.componentInstance.toggleAccountShown.subscribe(toggled);
      document
        .querySelector<HTMLElement>('[data-testid="show-accounts"]')!
        .click();
      fixture.detectChanges();

      const carol = document.querySelector<HTMLElement>(
        '[data-testid="show-account-@carol:hs"]',
      )!;
      expect(carol.getAttribute('aria-disabled')).toBe('true');
      expect(carol.getAttribute('aria-description')).toBe('Loading…');
      expect(
        carol.querySelector('[data-testid="account-pick-restoring"]')
          ?.textContent,
      ).toContain('Loading…');
      carol.click();
      expect(toggled).not.toHaveBeenCalled();
      expect(
        document
          .querySelector('[data-testid="show-account-@bob:hs"]')
          ?.getAttribute('aria-disabled'),
      ).toBeNull();
    });

    it('holds back adding and removing an account with the same reason', async () => {
      const { fixture } = await openRestoring();
      const removed = vi.fn();
      const added = vi.fn();
      fixture.componentInstance.logout.subscribe(removed);
      fixture.componentInstance.addAccount.subscribe(added);

      for (const testId of ['add-account', 'logout']) {
        const item = document.querySelector<HTMLElement>(
          `[data-testid="${testId}"]`,
        )!;
        expect(item.getAttribute('aria-disabled')).toBe('true');
        expect(item.getAttribute('aria-description')).toBe('Loading…');
        item.click();
      }
      expect(removed).not.toHaveBeenCalled();
      expect(added).not.toHaveBeenCalled();
    });
  });

  it('renders readable initials in account and signed-out rows', async () => {
    const { fixture, container } = await render(SidebarUserPanelComponent, {
      inputs: {
        user: USER,
        accounts: ACCOUNTS,
        activeUserId: '@alice:hs',
        reauthAccounts: ['@dave:hs'],
      },
    });

    container.querySelector<HTMLElement>('.userbar__trigger')!.click();
    fixture.detectChanges();

    const accountRow = document.querySelector<HTMLElement>(
      '[data-testid="account-row"]',
    );
    const reauthRow = document.querySelector<HTMLElement>(
      '[data-testid="reauth-row"]',
    );
    expect(accountRow?.querySelector('trn-avatar')?.textContent).toContain('A');
    expect(reauthRow?.querySelector('trn-avatar')?.textContent).toContain('D');
  });

  it('marks an account whose device here is unverified, and only that one', async () => {
    const { fixture, container } = await render(SidebarUserPanelComponent, {
      inputs: {
        user: USER,
        accounts: [
          { ...ACCOUNTS[0], trust: 'verified' as const },
          { ...ACCOUNTS[1], trust: 'unverified' as const },
          { ...ACCOUNTS[2], trust: 'not-set-up' as const },
        ],
        activeUserId: '@alice:hs',
      },
    });

    container.querySelector<HTMLElement>('.userbar__trigger')!.click();
    fixture.detectChanges();

    const marks = document.querySelectorAll<HTMLElement>(
      '[data-testid="account-row-unverified"]',
    );
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent?.trim()).toBe('Unverified');
    const row = marks[0].closest<HTMLElement>('[data-testid="account-row"]');
    expect(row?.textContent).toContain('@bob:hs');
    // The visible text is the row's name; nothing generic overrides it.
    expect(row?.getAttribute('aria-label')).toBeNull();
    // Its own line in the id column, so it never squeezes the name or the handle.
    expect(marks[0].parentElement?.classList).toContain('account-row__id');
    const trust = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="account-row"]'),
    ].map((each) => each.getAttribute('data-trust'));
    expect(trust).toEqual(['verified', 'unverified', 'not-set-up']);
  });

  it('shows ? for an account whose display name is only a sigil', async () => {
    const { fixture, container } = await render(SidebarUserPanelComponent, {
      inputs: {
        user: USER,
        accounts: [{ ...ACCOUNTS[0], displayName: '@' }, ACCOUNTS[1]],
        activeUserId: '@alice:hs',
      },
    });

    container.querySelector<HTMLElement>('.userbar__trigger')!.click();
    fixture.detectChanges();

    const accountRow = document.querySelector<HTMLElement>(
      '[data-testid="account-row"]',
    );
    expect(accountRow?.querySelector('trn-avatar')?.textContent).toContain('?');
  });

  it('shows name and handle and no accounts chip with a single account', async () => {
    const { container } = await render(SidebarUserPanelComponent, {
      inputs: {
        user: USER,
        accounts: [ACCOUNTS[0]],
        activeUserId: '@alice:hs',
      },
    });

    expect(
      container.querySelector('[data-testid="account-stack-count"]'),
    ).toBeNull();
    expect(container.querySelector('.userbar__name')?.textContent).toContain(
      'Alice',
    );
    expect(container.querySelector('.userbar__handle')?.textContent).toContain(
      '@alice:hs',
    );
  });

  it.each([
    [3, '+2'],
    [5, '+4'],
  ])(
    'reads the other accounts on the chip with %i signed in',
    async (count, text) => {
      const accounts = Array.from({ length: count }, (_, i) => ({
        userId: `@u${i}:hs`,
        displayName: `U${i}`,
        avatarMxc: null,
        unread: 0,
      }));
      const { container } = await render(SidebarUserPanelComponent, {
        inputs: { user: USER, accounts, activeUserId: '@u0:hs' },
      });

      const chip = container.querySelector<HTMLElement>(
        '[data-testid="account-stack-count"]',
      )!;
      expect(chip.textContent?.trim()).toBe(text);
      // Information only: the count is read with the account menu's own name, which opens
      // from the name, so the badge itself is no control and stays out of the tree.
      expect(chip.closest('button')).toBeNull();
      expect(chip.getAttribute('aria-hidden')).toBe('true');
      expect(
        container
          .querySelector('[data-testid="user-menu-trigger"]')
          ?.getAttribute('aria-label'),
      ).toBe(`Alice, ${count - 1} more accounts`);
    },
  );

  it('draws no presence dot until presence is known, and uses the button recipe', async () => {
    const { fixture, container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER },
    });

    expect(container.querySelector('trn-avatar .presence-dot')).toBeNull();
    // The dropdown trigger overwrites data-slot, so assert the recipe directive itself.
    expect(
      fixture.debugElement
        .queryAll(By.directive(TrnButton))
        .map((element) => element.nativeElement),
    ).toContain(container.querySelector('[data-testid="user-menu-trigger"]'));
  });

  it.each(['online', 'unavailable', 'offline'] as const)(
    'draws the %s presence of the signed-in user on the avatar',
    async (presence) => {
      const { container } = await render(SidebarUserPanelComponent, {
        inputs: { user: USER, presence },
      });

      expect(
        container
          .querySelector('trn-avatar .presence-dot')
          ?.getAttribute('data-presence'),
      ).toBe(presence);
    },
  );

  it('names a single other account in the singular', async () => {
    const { container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER, accounts: ACCOUNTS.slice(0, 2) },
    });

    expect(
      container
        .querySelector('[data-testid="user-menu-trigger"]')
        ?.getAttribute('aria-label'),
    ).toBe('Alice, 1 more account');
  });

  it('keeps settings and system status without the title row', async () => {
    const { container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER },
    });

    expect(
      container.querySelector('[data-testid="open-system-status"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="open-settings"]'),
    ).not.toBeNull();
  });

  it('the shield stays visible with the title bar active', async () => {
    const { container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER, hasSystemStatusProblems: true },
    });
    TestBed.inject(TitleBarState).setActive(true);
    TestBed.tick();

    expect(
      container.querySelector('[data-testid="open-system-status"]'),
    ).not.toBeNull();
  });

  it('shows the count on the shield', async () => {
    const { container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER, attentionCount: 3 },
    });

    const shield = container.querySelector<HTMLElement>(
      '[data-testid="open-system-status"]',
    );
    expect(shield?.querySelector('[trnBadge]')?.textContent?.trim()).toBe('3');
    expect(shield?.getAttribute('aria-label')).toBe('3 items need attention');
  });

  it('names a single item in the singular', async () => {
    const { container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER, attentionCount: 1 },
    });

    expect(
      container
        .querySelector('[data-testid="open-system-status"]')
        ?.getAttribute('aria-label'),
    ).toBe('1 item needs attention');
  });

  it('names the shield the same way in its tooltip as for assistive technology', async () => {
    const { container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER, attentionCount: 2 },
    });
    const shield = container.querySelector<HTMLElement>(
      '[data-testid="open-system-status"]',
    )!;

    vi.useFakeTimers();
    try {
      fireEvent.pointerEnter(shield, { pointerType: 'mouse' });
      await vi.advanceTimersByTimeAsync(300);
    } finally {
      vi.useRealTimers();
    }

    expect(screen.getByRole('tooltip').textContent?.trim()).toBe(
      '2 items need attention',
    );
  });

  it('pulses the count once when it rises, not when it falls', async () => {
    const { fixture, container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER, attentionCount: 1 },
    });
    const badge = () =>
      container.querySelector<HTMLElement>('[data-testid="attention-count"]')!;
    const setCount = (count: number) => {
      fixture.componentRef.setInput('attentionCount', count);
      fixture.detectChanges();
    };
    expect(badge()).not.toHaveClass('userbar__count--pulse');

    setCount(2);
    expect(badge()).toHaveClass('userbar__count--pulse');

    badge().dispatchEvent(new Event('animationend'));
    fixture.detectChanges();
    expect(badge()).not.toHaveClass('userbar__count--pulse');

    setCount(1);
    expect(badge()).not.toHaveClass('userbar__count--pulse');
  });

  it('opens the list from the shield when items exist, System status otherwise', async () => {
    const { fixture, container } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER, attentionCount: 2 },
    });
    const attention = vi.fn();
    const systemStatus = vi.fn();
    fixture.componentInstance.openAttention.subscribe(attention);
    fixture.componentInstance.openSystemStatus.subscribe(systemStatus);
    const shield = () =>
      container.querySelector<HTMLElement>(
        '[data-testid="open-system-status"]',
      )!;

    shield().click();
    expect([
      attention.mock.calls.length,
      systemStatus.mock.calls.length,
    ]).toEqual([1, 0]);

    fixture.componentRef.setInput('attentionCount', 0);
    fixture.detectChanges();
    shield().click();
    expect([
      attention.mock.calls.length,
      systemStatus.mock.calls.length,
    ]).toEqual([1, 1]);
    expect(shield().querySelector('[trnBadge]')).toBeNull();
  });

  it.each([
    ['online', 'Alice, online'],
    ['unavailable', 'Alice, away'],
    ['offline', 'Alice, offline'],
    [null, 'Alice'],
  ] as const)(
    'names the user menu trigger with presence %s',
    async (presence, name) => {
      const { container } = await render(SidebarUserPanelComponent, {
        inputs: { user: USER, presence },
      });

      expect(
        container
          .querySelector('[data-testid="user-menu-trigger"]')
          ?.getAttribute('aria-label'),
      ).toBe(name);
    },
  );

  describe('stylesheet', () => {
    const scss = readFileSync(
      join(__dirname, 'sidebar-user-panel.component.scss'),
      'utf8',
    );

    it('floats the raised card and ellipsises the name', () => {
      expect(scss).toMatch(/:host \{[^}]*position: absolute/);
      for (const token of [
        'var(--trinity-surface-floating-card)',
        'var(--trinity-shape-overlay-radius)',
        'var(--trinity-shadow-floating)',
      ]) {
        expect(scss).toContain(token);
      }
      expect(scss).toMatch(/\.userbar__name,[^{]*\{\s*@include ellipsis/);
    });
  });

  it('offers the picker only when more than one account is signed in', async () => {
    const { fixture } = await render(SidebarUserPanelComponent, {
      inputs: { user: USER, accounts: [ACCOUNTS[0]] },
    });
    expect(fixture.componentInstance.canPickAccounts()).toBe(false);

    fixture.componentRef.setInput('accounts', ACCOUNTS);
    expect(fixture.componentInstance.canPickAccounts()).toBe(true);
  });

  // The menu lives in a CDK overlay, so assert off `document` after opening it.
  it('ticks the shown accounts and locks the active one', async () => {
    const { fixture, container } = await render(SidebarUserPanelComponent, {
      inputs: {
        user: USER,
        accounts: ACCOUNTS,
        activeUserId: '@alice:hs',
        shownAccountIds: new Set(['@alice:hs', '@bob:hs']),
      },
    });
    container.querySelector<HTMLElement>('.userbar__trigger')!.click();
    fixture.detectChanges();
    document
      .querySelector<HTMLElement>('[data-testid="show-accounts"]')!
      .click();
    fixture.detectChanges();

    const row = (userId: string) =>
      document.querySelector<HTMLElement>(
        `[data-testid="show-account-${userId}"]`,
      )!;
    expect(document.querySelector('.account-pick-menu')?.textContent).toContain(
      'Accounts in view',
    );
    expect(row('@alice:hs').textContent).toContain('Always included');
    expect(row('@alice:hs').querySelector('trn-avatar')?.textContent).toContain(
      'A',
    );
    expect(row('@alice:hs').getAttribute('aria-checked')).toBe('true');
    expect(row('@bob:hs').getAttribute('aria-checked')).toBe('true');
    expect(row('@carol:hs').getAttribute('aria-checked')).toBe('false');
    // The active account can't be unticked — disabled, so CDK never fires it.
    expect(row('@alice:hs').getAttribute('data-disabled')).toBe('');
    expect(row('@bob:hs').getAttribute('data-disabled')).toBeNull();

    const toggled: string[] = [];
    fixture.componentInstance.toggleAccountShown.subscribe((id) =>
      toggled.push(id),
    );
    row('@carol:hs').click();
    expect(toggled).toEqual(['@carol:hs']);
    fixture.componentRef.setInput(
      'shownAccountIds',
      new Set(['@alice:hs', '@carol:hs']),
    );
    fixture.detectChanges();
    expect(row('@carol:hs').getAttribute('aria-checked')).toBe('true');
    expect(row('@bob:hs').getAttribute('aria-checked')).toBe('false');
  });

  // Phones, tablets and anything below md get the account menu as a bottom sheet, like
  // the rail's "+N" list; a menu would hang off a bar across the bottom of the screen.
  describe('on a phone', () => {
    beforeEach(() => {
      platform.mobile = true;
    });
    afterEach(() => {
      platform.mobile = false;
    });

    async function renderPanel(lockOn = false) {
      const lockNow = vi.fn();
      const rendered = await render(SidebarUserPanelComponent, {
        inputs: { user: USER, accounts: ACCOUNTS, activeUserId: '@alice:hs' },
        providers: [
          MockProvider(AppLockService, {
            enabled: signal(lockOn).asReadonly(),
            appName: 'Trinity',
            lockNow,
          }),
        ],
      });
      const trigger =
        rendered.container.querySelector<HTMLElement>('.userbar__trigger')!;
      return { ...rendered, trigger, lockNow };
    }

    async function choose(
      fixture: { whenStable(): Promise<unknown> },
      trigger: HTMLElement,
      testId: string,
    ) {
      trigger.click();
      await fixture.whenStable();
      const rows = document.querySelectorAll<HTMLElement>(
        `[data-testid="account-menu-sheet"] [data-testid="${testId}"]`,
      );
      rows[rows.length - 1].click();
      await fixture.whenStable();
    }

    it('opens the account menu as a bottom sheet', async () => {
      const { fixture, trigger } = await renderPanel();
      expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');

      trigger.click();
      await fixture.whenStable();

      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      const sheet = screen.getByRole('dialog', { name: 'Accounts' });
      expect(sheet.querySelector('trn-sheet-frame')).toBeTruthy();
      expect(document.querySelector('[role="menu"]')).toBeNull();
    });

    it('opens nothing from the +N chip', async () => {
      const { fixture, container } = await renderPanel();
      container
        .querySelector<HTMLElement>('[data-testid="account-stack-count"]')!
        .click();
      await fixture.whenStable();

      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('maps each choice to the panel output', async () => {
      const { fixture, trigger, lockNow } = await renderPanel(true);
      const panel = fixture.componentInstance;
      const seen: string[] = [];
      panel.switchAccount.subscribe((id) => seen.push(`switch ${id}`));
      panel.logout.subscribe((id) => seen.push(`logout ${id}`));
      panel.addAccount.subscribe(() => seen.push('add'));
      panel.reauthAccount.subscribe((id) => seen.push(`reauth ${id}`));

      await choose(fixture, trigger, 'add-account');
      await choose(fixture, trigger, 'logout');
      await choose(fixture, trigger, 'lock-trinity');
      fixture.componentRef.setInput('reauthAccounts', ['@carl:hs']);
      await choose(fixture, trigger, 'reauth-row');
      trigger.click();
      await fixture.whenStable();
      [...document.querySelectorAll<HTMLElement>('[data-testid="account-row"]')]
        .find((row) => row.textContent?.includes('@bob:hs'))!
        .click();
      await fixture.whenStable();

      expect(seen).toEqual([
        'add',
        'logout @alice:hs',
        'reauth @carl:hs',
        'switch @bob:hs',
      ]);
      expect(lockNow).toHaveBeenCalledTimes(1);
    });

    it('opens one sheet on a double tap', async () => {
      const { fixture, trigger } = await renderPanel();
      trigger.click();
      trigger.click();
      await fixture.whenStable();

      expect(
        document.querySelectorAll('[data-testid="account-menu-sheet"]'),
      ).toHaveLength(1);
    });

    it('emits nothing and refocuses the trigger on Escape', async () => {
      const { fixture, trigger } = await renderPanel();
      const seen: unknown[] = [];
      fixture.componentInstance.addAccount.subscribe(() => seen.push(1));
      fixture.componentInstance.switchAccount.subscribe(() => seen.push(1));
      trigger.focus();
      trigger.click();
      await fixture.whenStable();

      fireEvent.keyDown(
        document.querySelector('[data-testid="add-account"]')!,
        { key: 'Escape', keyCode: 27 },
      );
      await fixture.whenStable();

      expect(
        document.querySelector('[data-testid="account-menu-sheet"]'),
      ).toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(seen).toEqual([]);
      expect(document.activeElement).toBe(trigger);
    });

    it('closes the sheet when the panel is destroyed', async () => {
      const { fixture, trigger } = await renderPanel();
      trigger.click();
      await fixture.whenStable();

      fixture.destroy();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(
        document.querySelector('[data-testid="account-menu-sheet"]'),
      ).toBeNull();
    });
  });

  it('opens the Accounts in view submenu from the desktop menu', async () => {
    const rendered = await render(SidebarUserPanelComponent, {
      inputs: {
        user: USER,
        accounts: ACCOUNTS,
        activeUserId: '@alice:hs',
        shownAccountIds: new Set(['@alice:hs']),
      },
    });
    rendered.container.querySelector<HTMLElement>('.userbar__trigger')!.click();
    rendered.fixture.detectChanges();
    document
      .querySelector<HTMLElement>('[data-testid="show-accounts"]')!
      .click();
    rendered.fixture.detectChanges();

    expect(
      document.querySelector('[data-testid="show-account-@bob:hs"]'),
    ).not.toBeNull();
  });
});
