import { ApplicationRef, Component, Injector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  WORKSPACE_SYSTEM_STATUS,
  WorkspaceApplicationSurfaceService,
  type AttentionItem,
} from '@trinity/application/workspace';
import {
  TrnAlertService,
  TrnDialogRef,
  TrnSurfaceService,
} from '@trinity/components/overlay';
import { ACCOUNT_LIFECYCLE_PORT } from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { TrustService } from '@trinity/data-access/trust';
import { fireEvent, render, screen, within } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { NEVER, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AttentionActionsService } from './attention-actions.service';
import { AttentionListComponent } from './attention-list.component';

const attention = signal<readonly AttentionItem[]>([]);
const accountIds = signal<readonly string[]>(['@me:hs']);
const switching = signal<ReadonlySet<string>>(new Set());
const recheckSuspension = vi.fn();
const switchToClassic = vi.fn((userId: string) => {
  switching.set(new Set([userId]));
  return NEVER as Observable<void>;
});
const without = (drop: (item: AttentionItem) => boolean) =>
  attention.update((items) => items.filter((item) => !drop(item)));
const show = vi.fn();
const close = vi.fn();

/** Everything the list needs except its own dialog ref. */
const listProviders = () => [
  AttentionActionsService,
  MockProvider(WorkspaceApplicationSurfaceService),
  MockProvider(TrustService),
  MockProvider(Router),
  MockProvider(TrnAlertService),
  { provide: ACCOUNT_LIFECYCLE_PORT, useValue: {} },
  MockProvider(MatrixClientService, {
    accountIds,
    recheckSuspension,
    restarting: signal<ReadonlySet<string>>(new Set()).asReadonly(),
  }),
  {
    provide: WORKSPACE_SYSTEM_STATUS,
    useValue: {
      attention,
      switchingToClassic: switching,
      switchToClassic,
      restartApp: () => NEVER,
      show,
      dismissEncryption: () => without(({ kind }) => kind === 'encryption'),
      dismissSignInAgain: () => without(({ kind }) => kind === 'sign-in-again'),
      dismissLimited: () => without(({ kind }) => kind === 'limited'),
      dismissSlidingSyncLost: (accountId: string) =>
        without(
          (item) =>
            item.kind === 'sliding-sync-lost' && item.accountId === accountId,
        ),
    },
  },
];

function renderList() {
  return render(AttentionListComponent, {
    providers: [
      ...listProviders(),
      { provide: TrnDialogRef, useValue: { close } },
    ],
  });
}

const cardTitles = () =>
  screen
    .getAllByRole('heading', { level: 3 })
    .map((h) => h.textContent?.trim());

beforeEach(() => {
  attention.set([]);
  accountIds.set(['@me:hs']);
  switching.set(new Set());
  vi.clearAllMocks();
});

describe('AttentionListComponent', () => {
  it('renders one card per item in order', async () => {
    attention.set([
      { kind: 'encryption', prompt: 'needs-recovery', forecast: false },
      { kind: 'sign-in-again', accountId: '@me:hs' },
      { kind: 'sliding-sync-lost', accountId: '@me:hs' },
      { kind: 'limited', message: 'Protected storage is unavailable.' },
    ]);
    await renderList();

    expect(
      screen.getByRole('heading', { name: 'Needs attention' }),
    ).toBeTruthy();
    expect(cardTitles()).toEqual([
      'Unlock your encrypted messages',
      'Sign in again',
      'Faster sync stopped',
      'Some features are limited',
    ]);
    expect(
      screen.getByText(
        'This device needs your recovery key to read all your encrypted messages.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Use recovery key' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Verify with another device' }),
    ).toBeTruthy();
    expect(screen.getByText('Protected storage is unavailable.')).toBeTruthy();
  });

  it('explains a suspended account and lets it try again', async () => {
    attention.set([{ kind: 'account-suspended', accountId: '@me:hs' }]);
    await renderList();

    expect(cardTitles()).toEqual(['Your account is suspended']);
    expect(
      screen.getByText(/The server has suspended @me:hs\. You can still read/),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(recheckSuspension).toHaveBeenCalledWith('@me:hs');
  });

  it('names each lost account when more than one is signed in', async () => {
    accountIds.set(['@me:hs', '@other:hs']);
    attention.set([
      { kind: 'sliding-sync-lost', accountId: '@me:hs' },
      { kind: 'sliding-sync-lost', accountId: '@other:hs' },
    ]);
    await renderList();

    expect(
      screen.getByText("Faster sync isn't available for @me:hs any more."),
    ).toBeTruthy();
    expect(
      screen.getByText("Faster sync isn't available for @other:hs any more."),
    ).toBeTruthy();
  });

  it('switching one account shows Switching… on that card only', async () => {
    accountIds.set(['@me:hs', '@other:hs']);
    attention.set([
      { kind: 'sliding-sync-lost', accountId: '@me:hs' },
      { kind: 'sliding-sync-lost', accountId: '@other:hs' },
    ]);
    const { fixture } = await renderList();
    const [mine, other] = screen.getAllByRole('article');

    fireEvent.click(
      within(other).getByRole('button', { name: 'Switch to classic sync' }),
    );
    fixture.detectChanges();

    expect(switchToClassic).toHaveBeenCalledExactlyOnceWith('@other:hs');
    expect(
      within(other).getByRole('button', { name: 'Switching…' }),
    ).toBeTruthy();
    expect(
      within(mine).getByRole('button', { name: 'Switch to classic sync' }),
    ).toBeTruthy();
  });

  it("dismiss removes the card and focuses the next card's first action", async () => {
    attention.set([
      { kind: 'encryption', prompt: 'needs-setup', forecast: false },
      { kind: 'sign-in-again', accountId: '@me:hs' },
    ]);
    const { fixture } = await renderList();
    const dismiss = screen.getByRole('button', {
      name: 'Dismiss: Encryption isn’t set up',
    });
    dismiss.focus();

    fireEvent.click(dismiss);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(cardTitles()).toEqual(['Sign in again']);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Sign in again' }),
    );
    expect(close).not.toHaveBeenCalled();
  });

  it('closes the dialog when the last card is dismissed', async () => {
    attention.set([{ kind: 'sign-in-again', accountId: '@me:hs' }]);
    const { fixture } = await renderList();

    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss: Sign in again' }),
    );
    fixture.detectChanges();

    expect(close).toHaveBeenCalledOnce();
  });

  it('never renders a forecast encryption item', async () => {
    attention.set([
      { kind: 'encryption', prompt: 'needs-setup', forecast: true },
      { kind: 'sign-in-again', accountId: '@me:hs' },
    ]);
    await renderList();

    expect(cardTitles()).toEqual(['Sign in again']);
  });

  it('System status closes the list, then opens the full page', async () => {
    attention.set([{ kind: 'sign-in-again', accountId: '@me:hs' }]);
    await renderList();

    fireEvent.click(screen.getByRole('button', { name: 'System status' }));

    expect(close).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledOnce();
    expect(close.mock.invocationCallOrder[0]).toBeLessThan(
      show.mock.invocationCallOrder[0],
    );
  });

  it.each([
    ['Set up', 'runEncryption', 'setup'],
    ['Sign in again', 'signInAgain', undefined],
  ] as const)(
    '%s closes the list before it leaves for another surface',
    async (name, method, kind) => {
      attention.set([
        { kind: 'encryption', prompt: 'needs-setup', forecast: false },
        { kind: 'sign-in-again', accountId: '@me:hs' },
      ]);
      const { fixture } = await renderList();
      const action = vi
        .spyOn(
          fixture.debugElement.injector.get(AttentionActionsService),
          method,
        )
        .mockImplementation(() => undefined);

      fireEvent.click(screen.getByRole('button', { name }));

      expect(close).toHaveBeenCalledOnce();
      expect(action).toHaveBeenCalledOnce();
      if (kind) expect(action).toHaveBeenCalledWith(kind);
      expect(close.mock.invocationCallOrder[0]).toBeLessThan(
        action.mock.invocationCallOrder[0],
      );
    },
  );

  it('hides the footer System status button while a limited card is listed', async () => {
    attention.set([
      { kind: 'sign-in-again', accountId: '@me:hs' },
      { kind: 'limited', message: 'Protected storage is unavailable.' },
    ]);
    const { fixture } = await renderList();

    const [limited] = screen
      .getAllByRole('article')
      .filter((card) => within(card).queryByText('Some features are limited'));
    expect(screen.getAllByRole('button', { name: 'System status' })).toEqual([
      within(limited).getByRole('button', { name: 'System status' }),
    ]);

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Dismiss: Some features are limited',
      }),
    );
    fixture.detectChanges();
    expect(screen.getByTestId('attention-system-status')).toBeTruthy();
  });
});

@Component({
  template: `<button type="button">Trust surface</button>`,
})
class SurfaceOnTopComponent {}

describe('AttentionListComponent in a dialog', () => {
  let opener: HTMLButtonElement;

  beforeEach(() => {
    opener = document.createElement('button');
    opener.textContent = 'Shield';
    document.body.append(opener);
  });

  afterEach(() => {
    TestBed.inject(TrnSurfaceService).closeAll();
    opener.remove();
  });

  it('closes when its last item resolves without taking focus from a surface on top', async () => {
    attention.set([{ kind: 'sign-in-again', accountId: '@me:hs' }]);
    TestBed.configureTestingModule({ providers: listProviders() });
    const dialogs = TestBed.inject(TrnSurfaceService);
    const tick = () => TestBed.inject(ApplicationRef).tick();
    opener.focus();
    const list = dialogs.open(AttentionListComponent, {
      injector: TestBed.inject(Injector),
    });
    tick();
    dialogs.open(SurfaceOnTopComponent);
    tick();
    const onTop = screen.getByRole('button', { name: 'Trust surface' });
    onTop.focus();
    const closed = vi.fn();
    list.closed.subscribe(closed);

    attention.set([]);
    tick();
    await TestBed.inject(ApplicationRef).whenStable();

    expect(closed).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(onTop);
  });
});
