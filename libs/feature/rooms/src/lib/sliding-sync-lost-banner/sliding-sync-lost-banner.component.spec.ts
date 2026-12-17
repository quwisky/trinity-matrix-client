import { signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  WORKSPACE_SYSTEM_STATUS,
  WorkspaceApplicationSurfaceService,
  type BannerSlotKind,
} from '@trinity/application/workspace';
import { TrnAlertService } from '@trinity/components/overlay';
import { ACCOUNT_LIFECYCLE_PORT } from '@trinity/data-access/accounts';
import { TrustService } from '@trinity/data-access/trust';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { NEVER, type Observable } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AttentionActionsService } from '../attention/attention-actions.service';
import { SlidingSyncLostBannerComponent } from './sliding-sync-lost-banner.component';

const slot = signal<BannerSlotKind | null>('sliding-sync-lost');
const lostAccount = signal<string | null>('@me:hs');
const accountIds = signal<readonly string[]>(['@me:hs']);
const switching = signal<ReadonlySet<string>>(new Set());
const switchToClassic = vi.fn((userId: string) => {
  switching.set(new Set([userId]));
  return NEVER;
});
const dismissSlidingSyncLost = vi.fn();
const restartApp = vi.fn((): Observable<void> => NEVER);

function renderBanner() {
  return render(SlidingSyncLostBannerComponent, {
    providers: [
      AttentionActionsService,
      MockProvider(WorkspaceApplicationSurfaceService),
      MockProvider(TrustService),
      MockProvider(Router),
      MockProvider(TrnAlertService),
      { provide: ACCOUNT_LIFECYCLE_PORT, useValue: {} },
      MockProvider(MatrixClientService, {
        accountIds,
        restarting: signal<ReadonlySet<string>>(new Set()).asReadonly(),
      }),
      {
        provide: WORKSPACE_SYSTEM_STATUS,
        useValue: {
          bannerSlot: slot,
          bannerSlotReserved: signal(false),
          slidingSyncLostAccount: lostAccount,
          switchingToClassic: switching,
          switchToClassic,
          dismissSlidingSyncLost,
          restartApp,
        },
      },
    ],
  });
}

beforeEach(() => {
  slot.set('sliding-sync-lost');
  lostAccount.set('@me:hs');
  accountIds.set(['@me:hs']);
  switching.set(new Set());
  vi.clearAllMocks();
});

describe('SlidingSyncLostBannerComponent', () => {
  it('renders the message while it holds the global banner slot', async () => {
    const { fixture, container } = await renderBanner();
    const message = "Faster sync isn't available on this server any more.";
    expect(container.querySelector('trn-banner')?.textContent).toContain(
      message,
    );
    expect(
      container.querySelector('.sr-only[role="status"]')?.textContent,
    ).toContain(message);

    slot.set('status');
    fixture.detectChanges();
    expect(container.querySelector('trn-banner')).toBeNull();
    expect(
      container.querySelector('.sr-only[role="status"]')?.textContent?.trim(),
    ).toBe('');
  });

  it('names the account when two accounts are signed in', async () => {
    accountIds.set(['@me:hs', '@other:hs']);
    lostAccount.set('@other:hs');
    const { container } = await renderBanner();
    expect(container.querySelector('trn-banner')?.textContent).toContain(
      "Faster sync isn't available for @other:hs any more.",
    );
  });

  it('switches the account to classic sync and shows it is busy', async () => {
    const { fixture } = await renderBanner();
    fireEvent.click(
      screen.getByRole('button', { name: 'Switch to classic sync' }),
    );
    fixture.detectChanges();

    expect(switchToClassic).toHaveBeenCalledExactlyOnceWith('@me:hs');
    const busy = screen.getByRole('button', { name: 'Switching…' });
    expect(busy.getAttribute('aria-busy')).toBe('true');
  });

  it('restarts Trinity and shows it is busy meanwhile', async () => {
    const { fixture } = await renderBanner();
    fireEvent.click(screen.getByRole('button', { name: 'Restart Trinity' }));
    fixture.detectChanges();

    expect(restartApp).toHaveBeenCalledOnce();
    const busy = screen.getByRole('button', { name: 'Restarting…' });
    expect(busy.getAttribute('aria-busy')).toBe('true');
  });

  it('dismisses the notice for its account', async () => {
    lostAccount.set('@other:hs');
    await renderBanner();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(dismissSlidingSyncLost).toHaveBeenCalledExactlyOnceWith('@other:hs');
  });
});
