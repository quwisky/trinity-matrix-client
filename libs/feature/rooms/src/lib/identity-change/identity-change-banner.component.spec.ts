import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnDialogRef, TrnSurfaceService } from '@trinity/components/overlay';
import { AvatarComponent } from '@trinity/components/generic-content';
import { ConversationRuntime } from '@trinity/data-access/timeline';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockComponent, MockProvider } from 'ng-mocks';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { IdentityChangeActionsService } from './identity-change-actions.service';
import { IdentityChangeBannerComponent } from './identity-change-banner.component';
import { IdentityChangeReviewComponent } from './identity-change-review.component';
import {
  RoomIdentityChangesService,
  type IdentityChange,
} from './room-identity-changes.service';

const KEY = { accountId: '@me:hs', roomId: '!r:hs' };

const change = (
  name: string,
  trust: IdentityChange['trust'],
): IdentityChange => ({
  accountId: KEY.accountId,
  userId: `@${name.toLowerCase()}:hs`,
  name,
  initial: name[0] ?? '?',
  avatarMxc: null,
  trust,
});

describe('identity change banner and review', () => {
  const changes = signal<readonly IdentityChange[]>([]);
  const ownChanged = signal(false);
  let open: Mock;
  let acknowledge: Mock;
  let withdraw: Mock;
  let close: Mock;

  beforeEach(() => {
    changes.set([]);
    ownChanged.set(false);
    open = vi.fn();
    acknowledge = vi.fn();
    withdraw = vi.fn();
    close = vi.fn();
  });

  const providers = () => [
    MockProvider(ConversationRuntime, {
      focused: signal({ key: KEY } as never),
    }),
    MockProvider(RoomIdentityChangesService, {
      changes: () => changes(),
      ownChanged: () => ownChanged(),
    }),
    MockProvider(IdentityChangeActionsService, {
      pending: () => null,
      acknowledge,
      withdraw,
      verifyAgain: vi.fn(),
    }),
    MockProvider(TrnSurfaceService, { open }),
    { provide: TrnDialogRef, useValue: { close } },
  ];

  const verifyDevice = vi.fn();
  const banner = () =>
    render(IdentityChangeBannerComponent, {
      providers: providers(),
      on: { verifyDevice },
    });

  it('shows nothing while nobody changed identity', async () => {
    await banner();

    expect(screen.queryByTestId('identity-change-banner')).toBeNull();
  });

  it('names one person whose identity changed, with Acknowledge', async () => {
    changes.set([change('Bob', 'identity-changed')]);
    await banner();

    expect(screen.getByTestId('identity-change-banner').textContent).toContain(
      "Bob's identity changed.",
    );
    fireEvent.click(screen.getByRole('button', { name: /^Acknowledge/ }));
    expect(acknowledge).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: '@me:hs',
        userId: '@bob:hs',
        name: 'Bob',
      }),
    );
  });

  it('offers Verify again and Withdraw for a verified identity that changed', async () => {
    changes.set([change('Bob', 'verified-identity-changed')]);
    await banner();

    expect(screen.getByTestId('identity-change-banner').textContent).toContain(
      "Bob's verified identity changed. Messages here won't send until you verify them again or withdraw the verification.",
    );
    expect(screen.getByRole('button', { name: /^Verify again/ })).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: /^Withdraw verification/ }),
    );
    expect(withdraw).toHaveBeenCalledOnce();
  });

  it('says a verification ended after the own reset, not that the person changed', async () => {
    changes.set([change('Bob', 'needs-reverification')]);
    const { fixture } = await banner();
    const text = () => screen.getByTestId('identity-change-banner').textContent;

    expect(text()).toContain(
      "Bob needs to be verified again, because your own identity was reset. Messages here won't send until you verify them again or withdraw the verification.",
    );
    expect(screen.getByRole('button', { name: /^Verify again/ })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /^Withdraw verification/ }),
    ).toBeTruthy();

    changes.set([
      change('Bob', 'needs-reverification'),
      change('Carol', 'needs-reverification'),
    ]);
    fixture.detectChanges();
    expect(text()).toContain(
      "2 people in this room need to be verified again, because your own identity was reset. Messages here won't send until you review them.",
    );
  });

  it('counts only the people who changed identity, though messages stop for all', async () => {
    changes.set([
      change('Bob', 'needs-reverification'),
      change('Carol', 'identity-changed'),
    ]);
    await banner();

    expect(screen.getByTestId('identity-change-banner').textContent).toContain(
      "1 person in this room changed identity. Messages here won't send until you review them.",
    );
  });

  it('sums up several people and opens the Review list for this room', async () => {
    changes.set([
      change('Bob', 'identity-changed'),
      change('Carol', 'verified-identity-changed'),
    ]);
    await banner();

    expect(screen.getByTestId('identity-change-banner').textContent).toContain(
      "2 people in this room changed identity. Messages here won't send until you review them.",
    );
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(open).toHaveBeenCalledWith(
      IdentityChangeReviewComponent,
      expect.objectContaining({ inputs: { roomKey: KEY } }),
    );
  });

  it('does not say messages are stopped when nobody of them was verified', async () => {
    changes.set([
      change('Bob', 'identity-changed'),
      change('Carol', 'identity-changed'),
    ]);
    await banner();
    expect(
      screen.getByTestId('identity-change-banner').textContent,
    ).not.toContain("won't send");
  });

  it("puts the person's own changed identity first, with a way to verify this device", async () => {
    ownChanged.set(true);
    changes.set([change('Bob', 'verified-identity-changed')]);
    await banner();

    expect(screen.getByTestId('identity-change-banner').textContent).toContain(
      "Your own encryption identity changed. Messages in encrypted rooms won't send until you verify this device.",
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open Security' }));
    expect(verifyDevice).toHaveBeenCalledOnce();
  });

  it('lists each person in Review and closes once everyone is handled', async () => {
    changes.set([
      change('Bob', 'identity-changed'),
      change('Carol', 'verified-identity-changed'),
    ]);
    const { fixture } = await render(IdentityChangeReviewComponent, {
      providers: providers(),
      inputs: { roomKey: KEY },
      imports: [MockComponent(AvatarComponent)],
    });

    expect(screen.getByTestId('identity-review-@bob:hs').textContent).toContain(
      'Identity changed',
    );
    expect(
      screen.getByTestId('identity-review-@carol:hs').textContent,
    ).toContain('Verified identity changed');
    expect(close).not.toHaveBeenCalled();

    changes.set([]);
    fixture.detectChanges();
    await TestBed.inject(ApplicationRef).whenStable();
    expect(close).toHaveBeenCalled();
  });
});
