import { signal } from '@angular/core';
import { WORKSPACE_SYSTEM_STATUS } from '@trinity/application/workspace';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { AppRestartService } from '@trinity/platform-native';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { NEVER } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SlidingSyncLostBannerComponent } from './sliding-sync-lost-banner.component';

const slot = signal<
  'status' | 'encryption' | 'sign-in-again' | 'sliding-sync-lost' | null
>('sliding-sync-lost');
const lostAccount = signal<string | null>('@me:hs');
const accountIds = signal<readonly string[]>(['@me:hs']);
const switching = signal<ReadonlySet<string>>(new Set());
const switchToClassic = vi.fn((userId: string) => {
  switching.set(new Set([userId]));
  return NEVER;
});
const dismissSlidingSyncLost = vi.fn();
const reload = vi.fn();

function renderBanner() {
  return render(SlidingSyncLostBannerComponent, {
    providers: [
      MockProvider(MatrixClientService, {
        accountIds,
        restarting: signal<ReadonlySet<string>>(new Set()).asReadonly(),
      }),
      MockProvider(AppRestartService, { reload }),
      {
        provide: WORKSPACE_SYSTEM_STATUS,
        useValue: {
          bannerSlot: slot,
          bannerSlotReserved: signal(false),
          slidingSyncLostAccount: lostAccount,
          switchingToClassic: switching,
          switchToClassic,
          dismissSlidingSyncLost,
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

  it('restarts Trinity', async () => {
    await renderBanner();
    fireEvent.click(screen.getByRole('button', { name: 'Restart Trinity' }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('dismisses the notice for its account', async () => {
    lostAccount.set('@other:hs');
    await renderBanner();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(dismissSlidingSyncLost).toHaveBeenCalledExactlyOnceWith('@other:hs');
  });
});
