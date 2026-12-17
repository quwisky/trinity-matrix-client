import { signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  WORKSPACE_SYSTEM_STATUS,
  type BannerSlotKind,
} from '@trinity/application/workspace';
import { TrnAlertService } from '@trinity/components/overlay';
import { ACCOUNT_LIFECYCLE_PORT } from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { of } from 'rxjs';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AttentionActionsService } from '../attention/attention-actions.service';
import { SignInAgainBannerComponent } from './sign-in-again-banner.component';

const slot = signal<BannerSlotKind | null>('sign-in-again');
const dismissSignInAgain = vi.fn();
const navigate = vi.fn(() => Promise.resolve(true));
const confirm$ = vi.fn(() => of(true));

function renderBanner() {
  return render(SignInAgainBannerComponent, {
    providers: [
      {
        provide: ACCOUNT_LIFECYCLE_PORT,
        useValue: { hasMentionHistory: () => of(false) },
      },
      AttentionActionsService,
      MockProvider(MatrixClientService, {
        activeUserId: signal('@me:hs').asReadonly(),
      }),
      MockProvider(Router, { navigate }),
      MockProvider(TrnAlertService, { confirm$ }),
      {
        provide: WORKSPACE_SYSTEM_STATUS,
        useValue: {
          hasProblems: signal(false),
          show: vi.fn(),
          bannerSlot: slot,
          bannerSlotReserved: signal(false),
          bannerPrompt: signal(null),
          dismissSignInAgain,
        },
      },
    ],
  });
}

beforeEach(() => {
  slot.set('sign-in-again');
  dismissSignInAgain.mockClear();
  navigate.mockClear();
  confirm$.mockReset().mockReturnValue(of(true));
});

describe('SignInAgainBannerComponent', () => {
  it('shows only while it holds the global banner slot', async () => {
    const { fixture, container } = await renderBanner();
    expect(container.querySelector('trn-banner')).not.toBeNull();
    expect(
      container.querySelector('.sr-only[role="status"]')?.textContent,
    ).toContain('Sign in again');

    slot.set('encryption');
    fixture.detectChanges();
    expect(container.querySelector('trn-banner')).toBeNull();
    expect(
      container.querySelector('.sr-only[role="status"]')?.textContent?.trim(),
    ).toBe('');
  });

  it('hands the sign-in to the shared actions', async () => {
    await renderBanner();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/login'], {
      queryParams: { reauth: '@me:hs', device: 'new' },
    });
  });

  it('can be dismissed', async () => {
    await renderBanner();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(dismissSignInAgain).toHaveBeenCalledOnce();
  });
});
